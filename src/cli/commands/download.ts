import type { CAC } from 'cac';
import { attestDevice } from '../../api/auth';
import { getSecureBorrowKey, listAllShelf } from '../../api/client';
import type { ShelfItem } from '../../api/types';
import {
  downloadAndDecryptBook,
  downloadDirectBook,
  findExistingBookPath,
  writeBookMetadata,
  type BookOutputInfo,
} from '../../core/book-file';
import { decryptDrmPassword } from '../../core/crypto';
import { getSession } from '../../core/session';
import type { DownloadOptions } from '../../core/types';
import { extractBookId } from '../../utils/book-id';
import { type BookProgress, logger, promptText, withSpinner } from '../../ui';
import { runCommand } from '../run-command';
import { ensureLogin } from './auth';

const log = logger.scope('download');

export interface DownloadResult {
  bookId: string;
  title: string;
  status: 'downloaded' | 'already-downloaded' | 'not-borrowed';
  path?: string;
}

interface DownloadShelfOptions extends DownloadOptions {
  progress?: BookProgress;
}

/** Download a specific shelf entry, reusing the by-ID path in `shelf`. */
export async function downloadShelfBook(
  shelfBook: ShelfItem,
  options: DownloadShelfOptions = {},
): Promise<DownloadResult> {
  const resolvedBookId = shelfBook.book_id || shelfBook.id;
  const borrowId = shelfBook.id;
  const resolvedTitle = shelfBook.book_title || resolvedBookId;

  const outputInfo: BookOutputInfo = {
    title: resolvedTitle,
    extension: shelfBook.file_ext,
    sourceUrl: shelfBook.url_file || '',
    author: shelfBook.book_author,
    bookId: resolvedBookId,
    borrowId: shelfBook.id,
    drm: shelfBook.using_drm !== false,
  };

  log.debug(`shelf item: borrow_id=${borrowId} book_id=${resolvedBookId}`);

  // Check the destination before spending an API call on the DRM key.
  if (!options.force) {
    const existing = findExistingBookPath(outputInfo);
    if (existing) {
      writeBookMetadata(outputInfo);
      const message = `Already downloaded: ${existing}`;
      if (options.progress) options.progress.succeed(message);
      else logger.info(message);
      return { bookId: resolvedBookId, title: resolvedTitle, status: 'already-downloaded', path: existing };
    }
  }

  // Non-DRM titles expose a direct file URL; there is no DRM key to request.
  if (shelfBook.using_drm === false) {
    if (!shelfBook.url_file) {
      throw new Error('This book is non-DRM but the shelf entry has no download URL.');
    }
    log.debug(`non-DRM book: ${shelfBook.file_ext || 'pdf'}`);
    const artifact = await downloadDirectBook(
      { ...outputInfo, sourceUrl: shelfBook.url_file, drm: false },
      { force: options.force, progress: options.progress },
    );
    return {
      bookId: resolvedBookId,
      title: resolvedTitle,
      status: artifact.reused ? 'already-downloaded' : 'downloaded',
      path: artifact.path,
    };
  }

  options.progress?.update(`Attesting device for ${resolvedTitle}...`);
  const deviceToken = await attestDevice();
  const getKey = () => getSecureBorrowKey(resolvedBookId, deviceToken, borrowId, shelfBook.epustaka_id || '');
  const accessData = options.progress
    ? await getKey()
    : await withSpinner('Getting DRM key...', getKey, 'DRM key received');

  const attestToken = getSession()?.attestationToken || '';
  const { urlFile, zipPassword, pdfPassword } = decryptDrmPassword(accessData, attestToken);
  const artifact = await downloadAndDecryptBook(
    urlFile,
    zipPassword,
    pdfPassword,
    {
      ...outputInfo,
      sourceUrl: urlFile,
      drm: true,
    },
    { force: options.force, progress: options.progress },
  );
  return {
    bookId: resolvedBookId,
    title: resolvedTitle,
    status: artifact.reused ? 'already-downloaded' : 'downloaded',
    path: artifact.path,
  };
}

export async function downloadCommand(
  bookId?: string,
  options: DownloadOptions = {},
): Promise<DownloadResult> {
  await ensureLogin();
  const id = bookId || extractBookId(await promptText('Book ID or URL'));

  // Failures here propagate to runCommand, which logs once and exits with
  // 'Failed.' — nothing is swallowed so a failed download never prints 'Done.'.
  const shelf = await withSpinner('Checking shelf...', () => listAllShelf());
  const shelfBook = shelf.find((entry) => entry.book_id === id || entry.id === id);
  if (!shelfBook) {
    logger.info('Book not borrowed yet — use Borrow first.');
    process.exitCode = 1;
    return { bookId: id, title: id, status: 'not-borrowed' };
  }

  return downloadShelfBook(shelfBook, options);
}

export function register(cli: CAC): void {
  cli
    .command('download [input]', 'Download and decrypt a borrowed book')
    .option('-f, --force', 'Re-download and overwrite the book if it already exists')
    .example('ipusnas download <book-id>')
    .example('ipusnas download <book-id> --force')
    .action(async (input: string | undefined, options: DownloadOptions = {}) => {
      await runCommand('Download', () => downloadCommand(input ? extractBookId(input) : undefined, options));
    });
}
