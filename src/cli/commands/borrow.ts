import type { CAC } from 'cac';
import { borrowBook, listAllShelf } from '../../api/client';
import { extractBookId } from '../../utils/book-id';
import { logger, promptText, withSpinner } from '../../ui';
import { runCommand } from '../run-command';
import { ensureLogin } from './auth';

export interface BorrowResult {
  bookId: string;
  title: string;
  status: 'already-borrowed' | 'borrowed';
}

export async function borrowCommand(bookId?: string, title?: string): Promise<BorrowResult> {
  await ensureLogin();
  const id = bookId || extractBookId(await promptText('Book ID or URL'));
  let resolvedTitle = title || id;

  const shelf = await withSpinner('Checking shelf...', () => listAllShelf());
  const existing = shelf.find((entry) => entry.book_id === id || entry.id === id);
  if (existing) {
    resolvedTitle = title || existing.book_title || resolvedTitle;
    logger.info('Already borrowed.');
    return { bookId: id, title: resolvedTitle, status: 'already-borrowed' };
  }

  const detail = await withSpinner(`Borrowing ${resolvedTitle}...`, () => borrowBook(id));
  resolvedTitle = title || detail.book_title || resolvedTitle;
  logger.success(`Borrowed: ${resolvedTitle}`);
  return { bookId: id, title: resolvedTitle, status: 'borrowed' };
}

export function register(cli: CAC): void {
  cli
    .command('borrow [input]', 'Borrow a book by ID or URL')
    .example('ipusnas borrow <book-id>')
    .action(async (input?: string) => {
      await runCommand('Borrow', () => borrowCommand(input ? extractBookId(input) : undefined));
    });
}
