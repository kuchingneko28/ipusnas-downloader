import type { CAC } from 'cac';
import { attestDevice } from '../../api/auth';
import { getSecureBorrowKey, listAllShelf } from '../../api/client';
import {
  downloadAndDecryptBook,
  downloadDirectBook,
  findExistingBookPath,
  writeBookMetadata,
  type BookOutputInfo,
} from '../../core/book-file';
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
  const shelf = await withSpinner('Checking shelf...', () => listAllShelf());
  const shelfBook = shelf.find((entry) => entry.book_id === id || entry.id === id);
  if (!shelfBook) {
    logger.info('Book not borrowed yet — use Borrow first.');
    process.exitCode = 1;
    return { bookId: id, title: resolvedTitle, status: 'not-borrowed' };
  }

  const resolvedBookId = shelfBook.book_id || id;
  const borrowId = shelfBook.id || id;
  if (shelfBook.book_title) resolvedTitle = shelfBook.book_title;
  log.debug(`shelf item: borrow_id=${borrowId} book_id=${resolvedBookId}`);

  const outputInfo: BookOutputInfo = {
    title: resolvedTitle,
    extension: shelfBook.file_ext,
    sourceUrl: shelfBook.url_file || '',
    author: shelfBook.book_author,
    bookId: resolvedBookId,
    borrowId: shelfBook.id,
    drm: shelfBook.using_drm !== false,
  };

  // Check the destination before spending an API call on the DRM key.
  const existing = findExistingBookPath(outputInfo);
  if (existing) {
    logger.info(`Already downloaded: ${existing}`);
    writeBookMetadata(outputInfo);
    return { bookId: resolvedBookId, title: resolvedTitle, status: 'already-downloaded', path: existing };
  }

  // Non-DRM titles expose a direct file URL; there is no DRM key to request.
  if (shelfBook.using_drm === false) {
    if (!shelfBook.url_file) {
      throw new Error('This book is non-DRM but the shelf entry has no download URL.');
    }
    log.debug(`non-DRM book: ${shelfBook.file_ext || 'pdf'}`);
    const artifact = await downloadDirectBook({ ...outputInfo, sourceUrl: shelfBook.url_file, drm: false });
    if (!artifact.reused) logger.success(`Saved: ${artifact.path}`);
    return {
      bookId: resolvedBookId,
      title: resolvedTitle,
      status: artifact.reused ? 'already-downloaded' : 'downloaded',
      path: artifact.path,
    };
  }

  const deviceToken = await attestDevice();
  const accessData = await withSpinner(
    'Getting DRM key...',
    () => getSecureBorrowKey(resolvedBookId, deviceToken, borrowId, shelfBook.epustaka_id || ''),
    'DRM key received',
  );

  const attestToken = getSession()?.attestationToken || '';
  const { urlFile, zipPassword, pdfPassword } = decryptDrmPassword(accessData, attestToken);
  const artifact = await downloadAndDecryptBook(urlFile, zipPassword, pdfPassword, {
    ...outputInfo,
    sourceUrl: urlFile,
    drm: true,
  });
  if (!artifact.reused) logger.success(`Saved: ${artifact.path}`);
  return {
    bookId: resolvedBookId,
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
