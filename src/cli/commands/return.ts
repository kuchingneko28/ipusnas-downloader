import type { CAC } from 'cac';
import { returnBook, listShelf } from '../../api/client';
import { extractBookId } from '../../utils/book-id';
import { logger, promptText, withSpinner } from '../../ui';
import { runCommand } from './run';

export interface ReturnResult {
  target: string;
  title: string;
  status: 'not-borrowed' | 'returned';
  borrowId?: string;
}

export async function returnCommand(borrowId?: string, title?: string): Promise<ReturnResult> {
  const target = borrowId || (await promptText('Borrow ID, Book ID, or Title'));
  const resolvedTitle = title || target;

  const shelf = await withSpinner('Checking shelf...', () => listShelf());
  const shelfEntry = shelf.find(
    (entry) => entry.id === target || entry.book_id === target || entry.book_title === target,
  );
  if (!shelfEntry) {
    logger.info('Not borrowed.');
    return { target, title: resolvedTitle, status: 'not-borrowed' };
  }

  await withSpinner(`Returning ${resolvedTitle}...`, () => returnBook(shelfEntry.id));
  logger.success(`Returned: ${resolvedTitle}`);
  return { target, title: resolvedTitle, borrowId: shelfEntry.id, status: 'returned' };
}

export function register(cli: CAC): void {
  cli
    .command('return [input]', 'Return a borrowed book by ID or URL')
    .example('ipusnas return <book-id>')
    .action(async (input?: string) => {
      await runCommand('Return', true, () => returnCommand(input ? extractBookId(input) : undefined));
    });
}
