import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const INVALID_CHARS = /[<>:"/\\|?*\u0000-\u001F]/g;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const MAX_BYTES = 180;

/** Scratch space for archives and qpdf password files. */
export const TMP_DIR = path.join(os.tmpdir(), 'ipusnas-downloader');

/** Session file, stored in the working/project directory. */
export const CONFIG_FILE = path.join(process.cwd(), 'config.json');

/** Resolve the session file, honoring an `IPUSNAS_CONFIG` override. */
export function getConfigFilePath(): string {
  return path.resolve(expandHome(process.env.IPUSNAS_CONFIG || CONFIG_FILE));
}

/**
 * Make a title safe for a filename while keeping readable Unicode text.
 * Invalid path characters become spaces; trailing dots/spaces are removed.
 */
export function sanitizeFilename(name: string): string {
  let safe = name
    .normalize('NFC')
    .replace(INVALID_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '');

  if (!safe) return '';
  if (WINDOWS_RESERVED.test(safe)) safe = `_${safe}`;

  let capped = '';
  for (const character of safe) {
    if (Buffer.byteLength(capped + character, 'utf8') > MAX_BYTES) break;
    capped += character;
  }

  return capped.replace(/[. ]+$/g, '');
}

/** Expand a leading `~` in user-provided paths. */
export function expandHome(input: string): string {
  if (input === '~') return os.homedir();
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

/**
 * Create TMP_DIR and enforce 0o700 ownership.
 * mkdirSync's mode applies only at creation, so chmod fixes dirs left
 * world-readable by older builds.
 */
export function ensureTmpDir(): void {
  fs.mkdirSync(TMP_DIR, { recursive: true, mode: 0o700 });
  fs.chmodSync(TMP_DIR, 0o700);
}

/** Age past which an untouched temp file is considered abandoned. */
const STALE_TMP_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Delete leftovers from crashed or interrupted runs (`ipusnas-*`, `qpdf_*`).
 *
 * Only files older than `maxAgeMs` are removed so a concurrently running
 * instance never has an in-flight file deleted out from under it.
 */
export function purgeStaleTmpFiles(maxAgeMs = STALE_TMP_MAX_AGE_MS): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(TMP_DIR);
  } catch {
    return; // TMP_DIR not created yet — nothing to purge
  }

  const cutoff = Date.now() - maxAgeMs;
  for (const name of entries) {
    if (!/^(ipusnas-|tmp_|extracted_|qpdf_)/.test(name)) continue;
    const fullPath = path.join(TMP_DIR, name);
    try {
      if (fs.statSync(fullPath).mtimeMs < cutoff) fs.rmSync(fullPath, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  }
}

export function getDownloadsDir(): string {
  const configured = process.env.IPUSNAS_OUTPUT_DIR || path.join(process.cwd(), 'downloads');
  const directory = path.resolve(expandHome(configured));
  if (fs.existsSync(directory) && !fs.statSync(directory).isDirectory()) {
    throw new Error(`Output path is not a directory: ${directory}`);
  }
  if (!fs.existsSync(directory)) {
    fs.mkdirSync(directory, { recursive: true });
  }
  return directory;
}

/** One directory per book instead of flat files. */
export function useFolderLayout(): boolean {
  return process.env.IPUSNAS_FOLDER === '1';
}

/** Write an info.json sidecar next to each book. */
export function useMetadataSidecar(): boolean {
  return process.env.IPUSNAS_METADATA === '1';
}
