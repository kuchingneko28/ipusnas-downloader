/**
 * iPusnas book artifacts — download, unpack, and decrypt an MDRM archive.
 */

import AdmZip from 'adm-zip';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createProgressReporter, formatBytes, formatRate, logger, type BookProgress } from '../ui';
import {
  TMP_DIR,
  ensureTmpDir,
  getDownloadsDir,
  sanitizeFilename,
  useFolderLayout,
  useMetadataSidecar,
} from '../utils/paths';
import { decryptPdf } from '../utils/qpdf';
import { httpFetch } from '../api/http';

const log = logger.scope('download');

export interface BookArtifact {
  path: string;
  reused: boolean;
}

export interface BookOutputInfo {
  title: string;
  extension?: string;
  sourceUrl: string;
  author?: string;
  bookId?: string;
  borrowId?: string;
  drm?: boolean;
}

export interface DownloadRunOptions {
  /** Re-download even when a file for this book already exists. */
  force?: boolean;
  /** Shared progress handle when several downloads run at once. */
  progress?: BookProgress;
}

/** Use a shared progress handle, or build a single-book reporter for this run. */
function useProgress(
  info: BookOutputInfo,
  options: DownloadRunOptions,
): { progress: BookProgress; stop: () => void; owns: boolean } {
  if (options.progress) return { progress: options.progress, stop: () => {}, owns: false };
  const reporter = createProgressReporter(1, 1);
  return {
    progress: reporter.start(`Downloading ${info.title}...`),
    stop: () => reporter.stop(),
    owns: true,
  };
}

/**
 * Resolve an archive entry path and verify it stays inside extractDir.
 *
 * The archive comes from a remote CDN we don't control. adm-zip sanitizes its
 * own extraction, but the raw entry names are used again here to re-read the
 * extracted files — a crafted entry name like `../secret` would otherwise
 * escape the extraction directory.
 */
function resolveEntryPath(extractDir: string, entryName: string): string {
  const resolved = path.resolve(extractDir, entryName);
  if (resolved !== extractDir && !resolved.startsWith(extractDir + path.sep)) {
    throw new Error(`Archive entry escapes the extraction directory: ${entryName}`);
  }
  return resolved;
}

function normalizeExtension(extension: string | undefined): string {
  return (extension || 'pdf').replace(/^\./, '').toLowerCase() || 'pdf';
}

function baseName(info: BookOutputInfo): string {
  const safeTitle = sanitizeFilename(info.title);
  if (safeTitle) return safeTitle;
  return info.bookId ? `book-${info.bookId.slice(0, 8)}` : 'book';
}

/** The sanitizer used by earlier releases, for finding old download folders. */
function legacyBaseName(title: string): string {
  return title.replace(/[^a-z0-9]/gi, '_').replace(/_{2,}/g, '_');
}

function outputDirectory(base: string): string {
  const root = getDownloadsDir();
  return useFolderLayout() ? path.join(root, base) : root;
}

function finalBookPath(base: string, extension: string): string {
  return path.join(outputDirectory(base), `${base}.${extension}`);
}

function metadataPath(base: string): string {
  return path.join(outputDirectory(base), `${base}.info.json`);
}

/** Replace a finished file, tolerating Windows' stricter rename semantics. */
function replaceFile(tmpPath: string, finalPath: string): void {
  // POSIX rename replaces atomically; Windows needs the target removed first.
  if (process.platform === 'win32') fs.rmSync(finalPath, { force: true });
  fs.renameSync(tmpPath, finalPath);
}

function readMetadataBookId(filePath: string): string | undefined {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as { bookId?: unknown };
    return typeof data.bookId === 'string' ? data.bookId : undefined;
  } catch {
    return undefined;
  }
}

/** Avoid overwriting a different book that happens to share a title. */
function resolveBaseName(info: BookOutputInfo): string {
  const base = baseName(info);
  if (!useMetadataSidecar() || !info.bookId) return base;

  const existingId = readMetadataBookId(metadataPath(base));
  if (existingId && existingId !== info.bookId) {
    return `${base} [${info.bookId.slice(0, 8)}]`;
  }
  return base;
}

function candidatePaths(root: string, base: string, extension: string): string[] {
  return useFolderLayout()
    ? [path.join(root, base, `${base}.${extension}`), path.join(root, base, `${base}_decrypted.${extension}`)]
    : [path.join(root, `${base}.${extension}`), path.join(root, base, `${base}_decrypted.${extension}`)];
}

function findExistingBook(info: BookOutputInfo, extensions: string[]): { path: string; base: string } | null {
  const base = resolveBaseName(info);
  const root = getDownloadsDir();

  for (const extension of extensions) {
    for (const candidate of candidatePaths(root, base, extension)) {
      if (fs.existsSync(candidate)) return { path: candidate, base };
    }
  }

  // Old releases stored downloads under a title sanitized with `[^a-z0-9]`.
  const legacyBase = legacyBaseName(info.title);
  if (legacyBase && legacyBase !== base) {
    for (const extension of extensions) {
      const legacyPaths = [
        path.join(root, legacyBase, `${legacyBase}_decrypted.${extension}`),
        path.join(root, legacyBase, `${legacyBase}.${extension}`),
      ];
      for (const candidate of legacyPaths) {
        if (fs.existsSync(candidate)) return { path: candidate, base };
      }
    }
  }

  return null;
}

/** Check for an existing download without touching the network. */
export function findExistingBookPath(info: BookOutputInfo): string | null {
  const extensions = info.extension ? [normalizeExtension(info.extension)] : ['pdf', 'epub'];
  return findExistingBook(info, extensions)?.path ?? null;
}

/** Refresh the metadata sidecar for an existing download, if enabled. */
export function writeBookMetadata(info: BookOutputInfo): void {
  const existing = findExistingBookPath(info);
  if (existing) writeMetadata(info, existing, resolveBaseName(info));
}

function writeMetadata(info: BookOutputInfo, finalPath: string, base: string): void {
  if (!useMetadataSidecar()) return;

  const metadata = {
    title: info.title,
    author: info.author,
    bookId: info.bookId,
    borrowId: info.borrowId,
    sourceUrl: info.sourceUrl,
    extension: info.extension || path.extname(finalPath).slice(1),
    drm: info.drm,
    file: path.basename(finalPath),
    savedAt: new Date().toISOString(),
  };

  try {
    fs.writeFileSync(metadataPath(base), JSON.stringify(metadata, null, 2), 'utf-8');
  } catch (error) {
    logger.warn(`Could not write metadata for ${info.title}: ${(error as Error).message}`);
  }
}

async function downloadToFile(
  urlFile: string,
  destination: string,
  onProgress: (detail: string) => void,
): Promise<number> {
  const response = await httpFetch(urlFile, {}, { timeoutMs: 10 * 60_000 });
  if (!response.ok) throw new Error(response.statusText);
  if (!response.body) throw new Error('Download response has no body');

  const total = Number(response.headers.get('content-length') || 0);
  const writer = Bun.file(destination).writer();
  const reader = response.body.getReader();
  const startedAt = Date.now();
  let downloaded = 0;
  let lastUpdate = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      downloaded += value.length;
      writer.write(value);

      const now = Date.now();
      if (now - lastUpdate < 200) continue;
      lastUpdate = now;
      const elapsed = Math.max((now - startedAt) / 1000, 0.001);
      const rate = formatRate(downloaded / elapsed);
      const percent = total ? ` (${Math.floor((downloaded / total) * 100)}%)` : '';
      const size = total ? `${formatBytes(downloaded)} / ${formatBytes(total)}` : formatBytes(downloaded);
      onProgress(`${size}${percent} · ${rate}`);
    }
    await writer.end();
  } catch (error) {
    try {
      await writer.end();
    } catch {
      /* sink already closed */
    }
    throw error;
  }

  const size = fs.statSync(destination).size;
  if (size === 0) throw new Error('Downloaded file is empty');
  return size;
}

/**
 * Download a non-DRM book straight to its final file. No archive extraction or
 * PDF decryption is involved.
 */
export async function downloadDirectBook(
  info: BookOutputInfo,
  options: DownloadRunOptions = {},
): Promise<BookArtifact> {
  if (!info.sourceUrl) throw new Error('No download URL.');

  const extension = normalizeExtension(info.extension);
  const existing = options.force ? null : findExistingBook({ ...info, extension }, [extension]);
  if (existing) {
    logger.info(`Already downloaded: ${existing.path}`);
    writeMetadata({ ...info, extension }, existing.path, existing.base);
    return { path: existing.path, reused: true };
  }

  const base = resolveBaseName(info);
  const finalPath = finalBookPath(base, extension);
  fs.mkdirSync(path.dirname(finalPath), { recursive: true });
  // Keep the partial file next to its destination so the final rename stays on
  // one filesystem (a `/tmp`-to-home rename can fail with EXDEV).
  const tmpFile = path.join(path.dirname(finalPath), `.${base}.${randomUUID()}.part`);
  const { progress, stop, owns } = useProgress({ ...info, extension }, options);

  try {
    const size = await downloadToFile(info.sourceUrl, tmpFile, (detail) =>
      progress.update(`Downloading ${info.title}... ${detail}`),
    );
    replaceFile(tmpFile, finalPath);
    writeMetadata({ ...info, extension }, finalPath, base);
    progress.succeed(`Saved: ${finalPath} (${formatBytes(size)})`);
    return { path: finalPath, reused: false };
  } catch (err: unknown) {
    if (owns) progress.fail(`Download failed: ${info.title}`);
    throw new Error(`Download failed: ${(err as Error).message}`);
  } finally {
    fs.rmSync(tmpFile, { force: true });
    stop();
  }
}

/**
 * Download an MDRM archive and write the unlocked PDF/EPUB next to `title`.
 * Returns the final path. Throws with a user-facing message on any failure.
 */
export async function downloadAndDecryptBook(
  urlFile: string,
  zipPassword: string,
  pdfPassword: string,
  info: BookOutputInfo,
  options: DownloadRunOptions = {},
): Promise<BookArtifact> {
  if (!urlFile) throw new Error('No download URL.');

  const knownExtension = info.extension ? [normalizeExtension(info.extension)] : ['pdf', 'epub'];
  const existing = options.force ? null : findExistingBook(info, knownExtension);
  if (existing) {
    logger.info(`Already downloaded: ${existing.path}`);
    writeMetadata(info, existing.path, existing.base);
    return { path: existing.path, reused: true };
  }

  // The download is a zip file under an .mdrm extension. Both temp artifacts
  // are removed in the finally below, on success and failure alike.
  ensureTmpDir();
  const tmpFile = path.join(TMP_DIR, `ipusnas-${randomUUID()}.mdrm`);
  const extractDir = path.join(TMP_DIR, `ipusnas-${randomUUID()}`);
  const { progress, stop, owns } = useProgress(info, options);
  let tmpOutput: string | undefined;

  try {
    progress.update(`Downloading ${info.title}...`);
    try {
      const size = await downloadToFile(urlFile, tmpFile, (detail) =>
        progress.update(`Downloading ${info.title}... ${detail}`),
      );
      log.debug(`downloaded ${formatBytes(size)}`);
    } catch (err: unknown) {
      throw new Error(`Download failed: ${(err as Error).message}`);
    }

    progress.update('Extracting archive...');
    const zip = new AdmZip(tmpFile);
    const entries = zip.getEntries();
    log.debug(`archive entries: ${entries.length}`);
    if (!entries.length) throw new Error('Empty archive');

    const hasMoco = entries.some((entry) => entry.entryName.toLowerCase().endsWith('.moco'));
    const extension = hasMoco ? 'pdf' : 'epub';
    const finalInfo = { ...info, extension };
    const base = resolveBaseName(finalInfo);
    const finalPath = finalBookPath(base, extension);
    tmpOutput = path.join(path.dirname(finalPath), `.${base}.${randomUUID()}.part`);
    fs.mkdirSync(path.dirname(finalPath), { recursive: true });
    log.debug(`type=${extension.toUpperCase()}`);

    fs.rmSync(extractDir, { recursive: true, force: true });
    // EPUB archives are passworded with the last 64 chars of the decrypted
    // key (observed in real MDRM payloads); PDFs use the full password.
    zip.extractAllTo(extractDir, true, false, hasMoco ? zipPassword : zipPassword.slice(-64));

    if (hasMoco) {
      const mocoEntry = entries.find((entry) => entry.entryName.toLowerCase().endsWith('.moco'))!;
      progress.update('Decrypting PDF...');
      await decryptPdf(resolveEntryPath(extractDir, mocoEntry.entryName), tmpOutput, pdfPassword);
      replaceFile(tmpOutput, finalPath);
      writeMetadata(finalInfo, finalPath, base);
      progress.succeed(`Saved: ${finalPath}`);
      return { path: finalPath, reused: false };
    }

    progress.update('Rebuilding EPUB archive...');
    // Rebuild the epub so mimetype is the first entry and stored
    // (uncompressed) per the OCF spec. adm-zip's addFile() forces
    // DEFLATED and writeZip() sorts entries alphabetically, so disable
    // sorting and mark the mimetype entry STORED explicitly.
    const epubZip = new AdmZip(undefined, { noSort: true });
    const mimetypeContent = fs.readFileSync(path.join(extractDir, 'mimetype'));
    const mimetypeEntry = epubZip.addFile('mimetype', mimetypeContent);
    mimetypeEntry.header.method = 0; // STORED — never compress the mimetype
    let fileCount = 1;
    for (const entry of zip.getEntries()) {
      if (entry.entryName.toLowerCase() === 'mimetype' || entry.isDirectory) continue;
      const fullPath = resolveEntryPath(extractDir, entry.entryName);
      if (fs.existsSync(fullPath)) {
        epubZip.addLocalFile(fullPath, path.dirname(entry.entryName).replace(/\\/g, '/'));
        fileCount++;
      }
    }
    epubZip.writeZip(tmpOutput);
    replaceFile(tmpOutput, finalPath);
    log.debug(`rebuilt EPUB with ${fileCount} files`);
    writeMetadata(finalInfo, finalPath, base);
    progress.succeed(`Saved: ${finalPath}`);
    return { path: finalPath, reused: false };
  } catch (error: unknown) {
    if (owns) progress.fail(`Failed: ${info.title}`);
    if ((error as Error).message.startsWith('Download failed:')) throw error;
    throw new Error(`Failed to extract or decrypt archive: ${(error as Error).message}`);
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.rmSync(tmpFile, { force: true });
    if (tmpOutput) fs.rmSync(tmpOutput, { force: true });
    stop();
  }
}
