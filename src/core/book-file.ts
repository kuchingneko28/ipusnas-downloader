/**
 * iPusnas book artifacts — download, unpack, and decrypt an MDRM archive.
 *
 * Shared by the authenticated `download` command and future download sources.
 */

import AdmZip from 'adm-zip';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatBytes, formatRate, logger, spinner } from '../ui';
import { getDownloadsDir, sanitizeFilename } from '../utils/paths';
import { decryptPdf } from '../utils/qpdf';

const log = logger.scope('download');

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

function findExistingDownload(outDir: string): string | null {
  const existing = fs
    .readdirSync(outDir)
    .find((file) => file.endsWith('_decrypted.pdf') || file.endsWith('_decrypted.epub'));
  return existing ? path.join(outDir, existing) : null;
}

/**
 * A finished book file. `reused` is true when an earlier download was found.
 */
export interface BookArtifact {
  path: string;
  reused: boolean;
}

async function downloadToFile(
  urlFile: string,
  destination: string,
  onProgress: (detail: string) => void,
): Promise<number> {
  const response = await fetch(urlFile);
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
      const size = total
        ? `${formatBytes(downloaded)} / ${formatBytes(total)}`
        : formatBytes(downloaded);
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
  urlFile: string,
  title: string,
  extension = 'pdf',
): Promise<BookArtifact> {
  if (!urlFile) throw new Error('No download URL.');

  const safeTitle = sanitizeFilename(title) || 'book';
  const outDir = path.join(getDownloadsDir(), safeTitle);
  fs.mkdirSync(outDir, { recursive: true });

  const existing = findExistingDownload(outDir);
  if (existing) {
    logger.info(`Already downloaded: ${existing}`);
    return { path: existing, reused: true };
  }

  const ext = (extension || 'pdf').replace(/^\./, '').toLowerCase();
  const finalPath = path.join(outDir, `${safeTitle}_decrypted.${ext}`);
  const tmpFile = path.join(outDir, `.${safeTitle}.${randomUUID()}.part`);
  const progress = spinner();
  progress.start(`Downloading ${title}...`);

  try {
    const size = await downloadToFile(urlFile, tmpFile, (detail) =>
      progress.message(`Downloading ${title}... ${detail}`),
    );
    fs.renameSync(tmpFile, finalPath);
    progress.stop(`Downloaded ${formatBytes(size)}`);
    return { path: finalPath, reused: false };
  } catch (err: unknown) {
    progress.error('Download failed');
    throw new Error(`Download failed: ${(err as Error).message}`);
  } finally {
    fs.rmSync(tmpFile, { force: true });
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
  title: string,
): Promise<BookArtifact> {
  if (!urlFile) throw new Error('No download URL.');

  const safeTitle = sanitizeFilename(title) || 'book';
  const outDir = path.join(getDownloadsDir(), safeTitle);
  fs.mkdirSync(outDir, { recursive: true });

  const existing = findExistingDownload(outDir);
  if (existing) {
    logger.info(`Already downloaded: ${existing}`);
    return { path: existing, reused: true };
  }

  // The download is a zip file under an .mdrm extension. Both temp artifacts
  // are removed in the finally below, on success and failure alike.
  const tmpFile = path.join(os.tmpdir(), `ipusnas-${randomUUID()}.mdrm`);
  const extractDir = path.join(os.tmpdir(), `ipusnas-${randomUUID()}`);

  try {
    const downloadSpinner = spinner();
    downloadSpinner.start(`Downloading ${title}...`);
    try {
      const size = await downloadToFile(urlFile, tmpFile, (detail) =>
        downloadSpinner.message(`Downloading ${title}... ${detail}`),
      );
      downloadSpinner.stop(`Downloaded ${formatBytes(size)}`);
    } catch (err: unknown) {
      downloadSpinner.error('Download failed');
      throw new Error(`Download failed: ${(err as Error).message}`);
    }

    try {
      const zip = new AdmZip(tmpFile);
      const entries = zip.getEntries();
      log.debug(`archive entries: ${entries.length}`);
      if (!entries.length) throw new Error('Empty archive');

      const hasMoco = entries.some((entry) => entry.entryName.toLowerCase().endsWith('.moco'));
      log.debug(`type=${hasMoco ? 'PDF' : 'EPUB'}`);

      fs.rmSync(extractDir, { recursive: true, force: true });
      // EPUB archives are passworded with the last 64 chars of the decrypted
      // key (observed in real MDRM payloads); PDFs use the full password.
      zip.extractAllTo(extractDir, true, false, hasMoco ? zipPassword : zipPassword.slice(-64));

      if (hasMoco) {
        const mocoEntry = entries.find((entry) => entry.entryName.toLowerCase().endsWith('.moco'))!;
        const finalPdf = path.join(outDir, `${safeTitle}_decrypted.pdf`);
        const pdfSpinner = spinner();
        pdfSpinner.start('Decrypting PDF...');
        try {
          await decryptPdf(resolveEntryPath(extractDir, mocoEntry.entryName), finalPdf, pdfPassword);
          pdfSpinner.stop('PDF decrypted');
          return { path: finalPdf, reused: false };
        } catch (err: unknown) {
          pdfSpinner.error('Decryption failed');
          throw err;
        }
      }

      const finalEpub = path.join(outDir, `${safeTitle}_decrypted.epub`);
      const epubSpinner = spinner();
      epubSpinner.start('Rebuilding EPUB archive...');
      try {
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
        epubZip.writeZip(finalEpub);
        log.debug(`rebuilt EPUB with ${fileCount} files`);
        epubSpinner.stop('EPUB rebuilt');
        return { path: finalEpub, reused: false };
      } catch (err: unknown) {
        epubSpinner.error('Rebuild failed');
        throw err;
      }
    } catch (error: unknown) {
      throw new Error(`Failed to extract or decrypt archive: ${(error as Error).message}`);
    }
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.rmSync(tmpFile, { force: true });
  }
}
