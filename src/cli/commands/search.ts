import type { CAC } from 'cac';
import { listShelf, searchBooks } from '../../api/client';
import type { Book } from '../../api/types';
import {
  isInteractive,
  isJson,
  logger,
  printBookList,
  promptSelect,
  promptText,
  withSpinner,
} from '../../ui';
import { runCommand } from './run';
import { borrowCommand } from './borrow';

const PAGE = 25;
const log = logger.scope('search');

type SelectValue = Book | '__next' | '__prev' | null;
type ActionValue = 'borrow' | 'back' | null;

export interface SearchBook extends Book {
  borrowed: boolean;
}

export interface SearchResult {
  query: string;
  books: SearchBook[];
  offset: number;
  hasMore: boolean;
}

async function searchCommand(query?: string): Promise<SearchResult | undefined> {
  const activeQuery = query || (await promptText('Search query'));
  if (!activeQuery) return undefined;

  let offset = 0;
  let results: Book[] = [];
  let hasMore = false;
  const borrowedIds = new Set<string>();
  let shelfLoaded = false;

  async function loadBorrowed(): Promise<void> {
    if (shelfLoaded) return;
    shelfLoaded = true;
    try {
      const shelf = await listShelf();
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

  async function loadPage(): Promise<void> {
    const load = () => searchBooks(activeQuery, PAGE, offset);
    results = isInteractive() ? await withSpinner(`Searching "${activeQuery}"...`, load) : await load();
    hasMore = results.length === PAGE;
  }

  await Promise.all([loadPage(), loadBorrowed()]);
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
    const pageLabel = `Results (page ${offset / PAGE + 1})`;
    const options: { value: SelectValue; label: string }[] = [
      ...results.map((book) => {
        const borrowed = borrowedIds.has(book.id) ? ' [borrowed]' : '';
        return {
          value: book as SelectValue,
          label: `${book.book_title} — ${book.author_name || 'Unknown author'}${borrowed}`,
        };
      }),
    ];
    if (hasMore) options.push({ value: '__next' as SelectValue, label: 'Next Page →' });
    if (offset > 0) options.push({ value: '__prev' as SelectValue, label: '← Previous' });
    options.push({ value: null as SelectValue, label: 'Back' });

    const picked: SelectValue = await promptSelect(pageLabel, options);
    if (!picked || picked === '__next' || picked === '__prev') {
      if (picked === '__next' && hasMore) {
        offset += PAGE;
        await loadPage();
        if (!results.length) {
          // Last page drifted — restore the page we were on instead of ending the command.
          offset -= PAGE;
          await loadPage();
        }
      }
      if (picked === '__prev' && offset > 0) {
        offset -= PAGE;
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
    .example('ipusnas search "prabowo"')
    .action(async (query?: string) => {
      await runCommand('Search', true, () => searchCommand(query));
    });
}
