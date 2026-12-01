import type { CAC } from 'cac';
import type { ShelfItem } from '../../api/types';
import { listShelf } from '../../api/client';
import {
  isInteractive,
  isJson,
  logger,
  printShelfList,
  promptSelect,
  withSpinner,
} from '../../ui';
import { runCommand } from './run';
import { downloadCommand } from './download';
import { returnCommand } from './return';

type ActionValue = 'download' | 'return' | 'back' | null;
const log = logger.scope('shelf');

export interface ShelfResult {
  books: ShelfItem[];
}

async function shelfCommand(): Promise<ShelfResult | undefined> {
  const books = isInteractive()
    ? await withSpinner('Loading shelf...', () => listShelf())
    : await listShelf();
  log.debug(`${books.length} books`);
  if (!books.length) {
    logger.warn('Shelf is empty.');
    return { books: [] };
  }

  if (isJson()) {
    return { books };
  }
  if (!isInteractive()) {
    printShelfList(books);
    return undefined;
  }

  const picked: ShelfItem | null = await promptSelect(`Shelf (${books.length} books):`, [
    ...books.map((book) => {
      const returns = (book.borrow_end_date || '').slice(0, 10);
      return {
        value: book,
        label: `${book.book_title || book.book_id} — ${book.book_author || 'Unknown author'}${returns ? ` (returns ${returns})` : ''}`,
      };
    }),
    { value: null, label: '← Back' },
  ]);

  if (!picked) return undefined;

  const action: ActionValue = await promptSelect('Action:', [
    { value: 'download' as ActionValue, label: 'Download' },
    { value: 'return' as ActionValue, label: 'Return' },
    { value: 'back' as ActionValue, label: '← Back' },
  ]);

  if (action === 'download') await downloadCommand(picked.book_id, picked.book_title);
  else if (action === 'return') await returnCommand(picked.id, picked.book_title);
  return undefined;
}

export function register(cli: CAC): void {
  cli
    .command('shelf', 'View borrowed books and choose an action')
    .example('ipusnas shelf')
    .action(async () => {
      await runCommand('Shelf', true, shelfCommand);
    });
}
