import type { CAC } from 'cac';
import { attestDevice } from '../../api/auth';
import { getSecureBorrowKey, listShelf } from '../../api/client';
import { downloadAndDecryptBook, downloadDirectBook } from '../../core/book-file';
import { decryptDrmPassword } from '../../core/crypto';
import { getSession } from '../../core/config';
import { extractBookId } from '../../utils/book-id';
import { logger, promptText, withSpinner } from '../../ui';
import { runCommand } from './run';

const log = logger.scope('download');

export interface DownloadResult {
  bookId: string;
  title: string;
  status: 'downloaded' | 'already-downloaded' | 'not-borrowed';
  path?: string;
}

export async function downloadCommand(bookId?: string, title?: string): Promise<DownloadResult> {
  const id = bookId || extractBookId(await promptText('Book ID or URL'));
  let resolvedTitle = title || id;

  // Failures here propagate to runCommand, which logs once and exits with
  // 'Failed.' — nothing is swallowed so a failed download never prints 'Done.'.
  const deviceToken = await attestDevice();
  const shelf = await withSpinner('Checking shelf...', () => listShelf());
  const shelfBook = shelf.find((entry) => entry.book_id === id || entry.id === id);
  if (!shelfBook) {
    logger.info('Book not borrowed yet — use Borrow first.');
    return { bookId: id, title: resolvedTitle, status: 'not-borrowed' };
  }
  const borrowId = shelfBook.id || id;
  if (shelfBook.book_title) resolvedTitle = shelfBook.book_title;
  log.debug(`shelf item: id=${shelfBook.id} borrow_id=${borrowId}`);

  // Non-DRM titles expose a direct file URL; there is no DRM key to request.
  if (shelfBook.using_drm === false && shelfBook.url_file) {
    log.debug(`non-DRM book: ${shelfBook.file_ext || 'pdf'}`);
    const artifact = await downloadDirectBook(
      shelfBook.url_file,
      resolvedTitle,
      shelfBook.file_ext || 'pdf',
    );
    if (!artifact.reused) logger.success(`Saved: ${artifact.path}`);
    return {
      bookId: id,
      title: resolvedTitle,
      status: artifact.reused ? 'already-downloaded' : 'downloaded',
      path: artifact.path,
    };
  }

  const accessData = await withSpinner(
    'Getting DRM key...',
    () => getSecureBorrowKey(id, deviceToken, borrowId, shelfBook.epustaka_id || ''),
    'DRM key received',
  );

  const attestToken = getSession()?.attestationToken || '';
  const { urlFile, zipPassword, pdfPassword } = decryptDrmPassword(accessData, attestToken);
  const artifact = await downloadAndDecryptBook(urlFile, zipPassword, pdfPassword, resolvedTitle);
  if (!artifact.reused) logger.success(`Saved: ${artifact.path}`);
  return {
    bookId: id,
    title: resolvedTitle,
    status: artifact.reused ? 'already-downloaded' : 'downloaded',
    path: artifact.path,
  };
}

export function register(cli: CAC): void {
  cli
    .command('download [input]', 'Download and decrypt a borrowed book')
    .example('ipusnas download <book-id>')
    .action(async (input?: string) => {
      await runCommand('Download', true, () => downloadCommand(input ? extractBookId(input) : undefined));
    });
}
