import fs from 'node:fs';
import path from 'node:path';

const INVALID_CHARS = /[<>:"/\\|?*\u0000-\u001F]/g;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const MAX_BYTES = 180;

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

export function getDownloadsDir(): string {
  const directory = path.resolve(process.env.IPUSNAS_OUTPUT_DIR || path.join(process.cwd(), 'downloads'));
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
