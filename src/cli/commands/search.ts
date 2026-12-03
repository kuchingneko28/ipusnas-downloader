import type { CAC } from 'cac';
import { listAllShelf, searchBooks } from '../../api/client';
import type { Book } from '../../api/types';
import type { SearchOptions } from '../../core/types';
import {
  isInteractive,
  isJson,
  logger,
  printBookList,
  promptSelect,
  promptText,
  withSpinner,
} from '../../ui';
import { runCommand } from '../run-command';
import { ensureLogin } from './auth';
import { borrowCommand } from './borrow';

const PAGE = 25;
const log = logger.scope('search');

type SelectValue = Book | '__next' | '__prev' | null;
type ActionValue = 'borrow' | 'back' | null;

interface SearchBook extends Book {
  borrowed: boolean;
}

interface SearchResult {
  query: string;
  books: SearchBook[];
  offset: number;
  hasMore: boolean;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function nonNegativeInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

async function searchCommand(query?: string, options: SearchOptions = {}): Promise<SearchResult | undefined> {
  await ensureLogin();
  const activeQuery = query || (await promptText('Search query'));
  if (!activeQuery) return undefined;

  const pageSize = positiveInt(options.limit, PAGE);
  let offset = nonNegativeInt(options.offset, 0);
  let results: Book[] = [];
  let hasMore = false;
  const borrowedIds = new Set<string>();
  let shelfLoaded = false;

  async function loadBorrowed(): Promise<void> {
    if (shelfLoaded) return;
    shelfLoaded = true;
    try {
      const shelf = await listAllShelf();
      for (const item of shelf) {
        borrowedIds.add(item.book_id);
        borrowedIds.add(item.id);
      }
      log.debug(`shelf: ${shelf.length} borrowed`);
    } catch (error: unknown) {
      // Marking borrowed books is a nicety; never fail search because of it.
      log.debug(`shelf lookup failed: ${(error as Error).message}`);
    }
  }

  async function fetchPage(cursor: number): Promise<Book[]> {
    return searchBooks(activeQuery, pageSize, cursor);
  }

  async function loadPage(): Promise<void> {
    results = isInteractive()
      ? await withSpinner(`Searching "${activeQuery}"...`, () => fetchPage(offset))
      : await fetchPage(offset);
    hasMore = results.length === pageSize;
  }

  async function loadAll(): Promise<void> {
    const all: Book[] = [];
    for (let cursor = offset; cursor <= 10_000; cursor += pageSize) {
      const page = await fetchPage(cursor);
      all.push(...page);
      if (page.length < pageSize) break;
    }
    results = all;
    hasMore = false;
  }

  const allMode = Boolean(options.all) && (isJson() || !isInteractive());
  if (options.all && !allMode) log.debug('--all is ignored in interactive mode');
  await Promise.all([allMode ? loadAll() : loadPage(), loadBorrowed()]);
  log.debug(`"${activeQuery}": ${results.length} results`);
  if (!results.length) {
    logger.warn('No books found.');
    return { query: activeQuery, books: [], offset, hasMore: false };
  }

  const markBorrowed = (books: Book[]): SearchBook[] =>
    books.map((book) => ({ ...book, borrowed: borrowedIds.has(book.id) }));

  // Non-interactive runs print the page and exit instead of failing at a prompt.
  if (isJson()) {
    return { query: activeQuery, books: markBorrowed(results), offset, hasMore };
  }
  if (!isInteractive()) {
    printBookList(markBorrowed(results));
    return undefined;
  }

  while (true) {
    const pageLabel = `Results (page ${Math.floor(offset / pageSize) + 1}) — ${results.length}${hasMore ? '+' : ''} books`;
    const options: { value: SelectValue; label: string }[] = [];
    if (hasMore) options.push({ value: '__next' as SelectValue, label: 'Next Page →' });
    if (offset > 0) options.push({ value: '__prev' as SelectValue, label: '← Previous' });
    options.push(
      ...results.map((book) => {
        const borrowed = borrowedIds.has(book.id) ? ' [borrowed]' : '';
        return {
          value: book as SelectValue,
          label: `${book.book_title} — ${book.author_name || 'Unknown author'}${borrowed}`,
        };
      }),
    );
    options.push({ value: null as SelectValue, label: 'Back' });

    const picked: SelectValue = await promptSelect(pageLabel, options);
    if (!picked || picked === '__next' || picked === '__prev') {
      if (picked === '__next' && hasMore) {
        offset += pageSize;
        await loadPage();
        if (!results.length) {
          // Last page drifted — restore the page we were on instead of ending the command.
          offset -= pageSize;
          await loadPage();
        }
      }
      if (picked === '__prev' && offset > 0) {
        offset = Math.max(0, offset - pageSize);
        await loadPage();
      }
      if (!picked) break;
      continue;
    }

    const action: ActionValue = await promptSelect('Action:', [
      { value: 'borrow' as ActionValue, label: 'Borrow' },
      { value: 'back' as ActionValue, label: '← Back' },
    ]);

    if (action === 'back') continue;
    if (action === 'borrow') {
      const result = await borrowCommand(picked.id, picked.book_title);
      if (result.status === 'borrowed' || result.status === 'already-borrowed') {
        borrowedIds.add(picked.id);
        borrowedIds.add(result.bookId);
      }
    }
    break;
  }

  return undefined;
}

export function register(cli: CAC): void {
  cli
    .command('search [query]', 'Search the catalog and choose an action')
    .option('--limit <n>', 'Results per page / max results', { default: String(PAGE) })
    .option('--offset <n>', 'Starting result offset', { default: '0' })
    .option('--all', 'Fetch all pages (non-interactive or --json)')
    .example('ipusnas search "prabowo"')
    .example('ipusnas search "prabowo" --all --json')
    .action(async (query: string | undefined, options: SearchOptions = {}) => {
      await runCommand('Search', () => searchCommand(query, options));
    });
}
