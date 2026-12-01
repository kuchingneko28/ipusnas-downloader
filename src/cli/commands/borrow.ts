import type { CAC } from 'cac';
import { borrowBook, listShelf } from '../../api/client';
import { extractBookId } from '../../utils/book-id';
import { logger, promptText, withSpinner } from '../../ui';
import { runCommand } from './run';

export interface BorrowResult {
  bookId: string;
  title: string;
  status: 'already-borrowed' | 'borrowed';
}

export async function borrowCommand(bookId?: string, title?: string): Promise<BorrowResult> {
  const id = bookId || extractBookId(await promptText('Book ID or URL'));
  const resolvedTitle = title || id;

  const shelf = await withSpinner('Checking shelf...', () => listShelf());
  if (shelf.some((entry) => entry.book_id === id || entry.id === id)) {
    logger.info('Already borrowed.');
    return { bookId: id, title: resolvedTitle, status: 'already-borrowed' };
  }

  await withSpinner(`Borrowing ${resolvedTitle}...`, () => borrowBook(id));
  logger.success(`Borrowed: ${resolvedTitle}`);
  return { bookId: id, title: resolvedTitle, status: 'borrowed' };
}

export function register(cli: CAC): void {
  cli
    .command('borrow [input]', 'Borrow a book by ID or URL')
    .example('ipusnas borrow <book-id>')
    .action(async (input?: string) => {
      await runCommand('Borrow', true, () => borrowCommand(input ? extractBookId(input) : undefined));
    });
}
