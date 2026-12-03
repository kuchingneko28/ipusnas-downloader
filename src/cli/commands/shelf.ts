import type { CAC } from 'cac';
import pMap from 'p-map';
import type { ShelfItem } from '../../api/types';
import { listAllShelf } from '../../api/client';
import type { ContentType, ShelfOptions } from '../../core/types';
import {
  AppError,
  createProgressReporter,
  isInteractive,
  isJson,
  logger,
  printShelfList,
  promptConfirm,
  promptMultiselect,
  promptSelect,
  withSpinner,
} from '../../ui';
import { runCommand } from '../run-command';
import { ensureLogin } from './auth';
import { downloadShelfBook, type DownloadResult } from './download';
import { returnCommand } from './return';

const log = logger.scope('shelf');

interface ShelfResult {
  books: ShelfItem[];
}

interface ShelfRunResult {
  status: 'finished' | 'cancelled';
  total: number;
  succeeded: number;
  failed: number;
}

const ALL = '__all__';

function isContentType(value: string | undefined): value is ContentType {
  return value === 'pdf' || value === 'epub';
}

/** Filter the shelf by file extension when `--type` is given. */
function filterShelf(books: ShelfItem[], type: string | undefined): ShelfItem[] {
  if (!isContentType(type)) return books;
  return books.filter((book) => (book.file_ext || 'pdf').toLowerCase() === type);
}

/** CLI `--concurrent`, falling back to `IPUSNAS_CONCURRENCY`, then 1. */
function resolveConcurrency(value: number | undefined): number {
  const env = Number(process.env.IPUSNAS_CONCURRENCY);
  const requested = value ?? (Number.isFinite(env) && env > 0 ? env : 1);
  return Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 1;
}

/** Interactive multi-select; `ALL` selects every book in the filtered shelf. */
async function pickBooks(books: ShelfItem[]): Promise<ShelfItem[]> {
  const options: { value: string; label: string }[] = [];
  if (books.length > 1) {
    options.push({ value: ALL, label: `[ALL] Download all ${books.length} items` });
  }
  for (const book of books) {
    const returns = (book.borrow_end_date || '').slice(0, 10);
    const type = (book.file_ext || 'pdf').toUpperCase();
    const author = book.book_author ? ` — ${book.book_author}` : '';
    const due = returns ? ` (returns ${returns})` : '';
    options.push({
      value: book.id,
      label: `[${type}] ${book.book_title || book.book_id}${author}${due}`,
    });
  }

  const selected = await promptMultiselect('Select books to download', options, {
    required: true,
    maxItems: 12,
  });
  if (selected.includes(ALL)) return books;
  const ids = new Set(selected);
  return books.filter((book) => ids.has(book.id));
}

async function downloadMany(books: ShelfItem[], options: ShelfOptions): Promise<ShelfRunResult> {
  const concurrency = resolveConcurrency(options.concurrent);
  const progress = createProgressReporter(concurrency, books.length);

  try {
    const results = await pMap(
      books,
      async (book): Promise<DownloadResult | null> => {
        const handle = progress.start(`Preparing ${book.book_title || book.book_id}...`);
        try {
          return await downloadShelfBook(book, { force: options.force, progress: handle });
        } catch (error: unknown) {
          handle.fail(`Failed: ${book.book_title || book.book_id} — ${(error as Error).message}`);
          return null;
        }
      },
      { concurrency },
    );

    const succeeded = results.filter((result): result is DownloadResult => result !== null).length;
    const failed = results.length - succeeded;
    if (failed > 0) process.exitCode = 1;

    if (!isJson()) {
      logger.info(`Processed ${results.length} item(s): ${succeeded} succeeded, ${failed} failed.`);
    }
    return { status: 'finished', total: results.length, succeeded, failed };
  } finally {
    progress.stop();
  }
}

async function shelfCommand(options: ShelfOptions = {}): Promise<ShelfResult | ShelfRunResult | undefined> {
  await ensureLogin();
  const books = isInteractive()
    ? await withSpinner('Loading shelf...', () => listAllShelf())
    : await listAllShelf();
  const filtered = filterShelf(books, options.type);
  log.debug(`${filtered.length}/${books.length} books`);

  if (!filtered.length) {
    logger.warn(books.length ? `No ${options.type} books on the shelf.` : 'Shelf is empty.');
    return { books: [] };
  }

  if (isJson()) {
    return { books: filtered };
  }
  if (options.list || !isInteractive()) {
    printShelfList(filtered);
    return undefined;
  }

  if (options.return) {
    const picked = await promptSelect(
      'Return which book?',
      filtered.map((book) => {
        const returns = (book.borrow_end_date || '').slice(0, 10);
        return {
          value: book.id,
          label: `${book.book_title || book.book_id}${returns ? ` (returns ${returns})` : ''}`,
        };
      }),
    );
    const book = filtered.find((entry) => entry.id === picked);
    if (!book) throw new AppError('Could not resolve the selected borrow.');
    await returnCommand(book.id, book.book_title);
    return undefined;
  }

  const selected = await pickBooks(filtered);
  if (selected.length === 0) return undefined;

  if (selected.length > 1) {
    const confirmed = await promptConfirm(`Download ${selected.length} item(s)?`);
    if (!confirmed) return { status: 'cancelled', total: selected.length, succeeded: 0, failed: 0 };
  }

  return downloadMany(selected, options);
}

export function register(cli: CAC): void {
  cli
    .command('shelf', 'Browse your library and pick books to download')
    .option('-t, --type <type>', 'Library filter: pdf or epub')
    .option('-c, --concurrent <number>', 'Concurrent downloads (default: 1)')
    .option('-l, --list', 'List your library without downloading')
    .option('-f, --force', 'Re-download and overwrite books that already exist')
    .option('-r, --return', 'Pick a borrowed book to return instead of downloading')
    .example('ipusnas shelf')
    .example('ipusnas shelf --list')
    .example('ipusnas shelf --return')
    .example('ipusnas shelf --json')
    .action(async (options: ShelfOptions = {}) => {
      if (options.concurrent) options.concurrent = Number.parseInt(String(options.concurrent), 10);
      await runCommand('Shelf', () => shelfCommand(options));
    });
}
