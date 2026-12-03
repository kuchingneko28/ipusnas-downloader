import type { CAC } from 'cac';
import { returnBook, listAllShelf } from '../../api/client';
import { tryExtractBookId } from '../../utils/book-id';
import { logger, promptText, withSpinner } from '../../ui';
import { runCommand } from '../run-command';
import { ensureLogin } from './auth';

export interface ReturnResult {
  target: string;
  title: string;
  status: 'not-borrowed' | 'returned';
  borrowId?: string;
}

export async function returnCommand(borrowId?: string, title?: string): Promise<ReturnResult> {
  await ensureLogin();
  const rawTarget = borrowId || (await promptText('Borrow ID, Book ID, or Title'));
  const target = rawTarget.trim();
  const resolvedTitle = title || target;
  const bookOrBorrowId = tryExtractBookId(target);
  const normalizedTitle = target.toLowerCase();

  const shelf = await withSpinner('Checking shelf...', () => listAllShelf());
  const shelfEntry = shelf.find(
    (entry) =>
      (bookOrBorrowId !== null && (entry.id === bookOrBorrowId || entry.book_id === bookOrBorrowId)) ||
      (entry.book_title || '').trim().toLowerCase() === normalizedTitle,
  );
  if (!shelfEntry) {
    logger.info('Not borrowed.');
    process.exitCode = 1;
    return { target, title: resolvedTitle, status: 'not-borrowed' };
  }

  const displayTitle = title || shelfEntry.book_title || target;
  await withSpinner(`Returning ${displayTitle}...`, () => returnBook(shelfEntry.id));
  logger.success(`Returned: ${displayTitle}`);
  return { target, title: displayTitle, borrowId: shelfEntry.id, status: 'returned' };
}

export function register(cli: CAC): void {
  cli
    .command('return [input]', 'Return a borrowed book by ID, URL, or title')
    .example('ipusnas return <book-id>')
    .example('ipusnas return "Show and Tell"')
    .action(async (input?: string) => {
      await runCommand('Return', () => returnCommand(input));
    });
}
