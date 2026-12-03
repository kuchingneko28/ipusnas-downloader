import { afterAll, afterEach, describe, expect, it, mock } from 'bun:test';
import AdmZip from 'adm-zip';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ShelfItem } from '../api/types';
import { configureTerminal } from '../ui/terminal';

/**
 * Hermetic command test: the download command must never swallow an error.
 * Failures inside downloadCommand propagate to the runCommand envelope, which
 * is the single place errors are logged and turned into a 'Failed.' exit. If a
 * future change reintroduces a log-and-return catch here, the command would
 * print a misleading 'Done.' — this test fails when that happens.
 */

// Isolate the output dir so the test never writes into the real ./downloads.
const outputDir = path.join(os.tmpdir(), `ipusnas-test-${process.pid}`);
process.env.IPUSNAS_OUTPUT_DIR = outputDir;
configureTerminal({ mode: 'plain', quiet: true, interactive: false });

mock.module('../core/session', () => ({
  getSession: () => ({ deviceId: 'test-device', userToken: 'test-token' }),
  saveSession: () => {},
  clearUserSession: () => {},
  getConfigPath: () => '/tmp/ipusnas-test-config.json',
}));

mock.module('../api/auth', () => ({
  attestDevice: async () => 'device-token',
  loginUser: async () => ({}),
  jwtExpiresAt: () => null,
}));

let shelfHandler: () => Promise<ShelfItem[]> = async () => [
  { id: 'b1', book_id: 'b1', epustaka_id: 'e1', book_title: 'Test' },
];
const defaultSecureKeyHandler = async (): Promise<{ url_file: string; password: string }> => {
  throw new Error('No device PoP key registered — run `ipusnas register` first.');
};
let secureKeyHandler = defaultSecureKeyHandler;
let secureKeyCalls = 0;

mock.module('../api/client', () => ({
  listShelf: async () => shelfHandler(),
  listAllShelf: async () => shelfHandler(),
  getSecureBorrowKey: async () => {
    secureKeyCalls += 1;
    return secureKeyHandler();
  },
}));

mock.module('../utils/qpdf', () => ({
  decryptPdf: async () => {
    throw new Error('PDF decryption failed');
  },
}));

const { downloadCommand } = await import('../cli/commands/download');
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.exitCode = 0;
  delete process.env.IPUSNAS_FOLDER;
  delete process.env.IPUSNAS_METADATA;
  shelfHandler = async () => [{ id: 'b1', book_id: 'b1', epustaka_id: 'e1', book_title: 'Test' }];
  secureKeyHandler = defaultSecureKeyHandler;
  secureKeyCalls = 0;
});

afterAll(() => {
  fs.rmSync(outputDir, { recursive: true, force: true });
  delete process.env.IPUSNAS_OUTPUT_DIR;
  mock.restore();
});

function pdfZipResponse(): Response {
  const zip = new AdmZip();
  zip.addFile('ebook.moco', Buffer.from('moco'));
  const bytes = zip.toBuffer();
  return new Response(bytes, {
    status: 200,
    headers: { 'content-length': String(bytes.length) },
  });
}

describe('download command', () => {
  it('propagates DRM key failures instead of swallowing them', async () => {
    await expect(downloadCommand('b1')).rejects.toThrow(/No device PoP key registered/);
  });

  it('propagates qpdf decryption failures instead of printing Done', async () => {
    secureKeyHandler = async () => ({ url_file: 'https://cdn/book.mdrm', password: 'pw' });
    const fetchMock = mock(async (_url: string | URL | Request) => pdfZipResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(downloadCommand('b1')).rejects.toThrow(/PDF decryption failed/);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('keeps the existing file when a forced re-download fails', async () => {
    const existingPath = path.join(outputDir, 'Test.pdf');
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(existingPath, 'old-pdf');
    secureKeyHandler = async () => ({ url_file: 'https://cdn/book.mdrm', password: 'pw' });
    globalThis.fetch = mock(async () => pdfZipResponse()) as unknown as typeof fetch;

    await expect(downloadCommand('b1', { force: true })).rejects.toThrow(/PDF decryption failed/);

    expect(fs.readFileSync(existingPath, 'utf-8')).toBe('old-pdf');
    expect(fs.readdirSync(outputDir).filter((name) => name.endsWith('.part'))).toEqual([]);
  });

  it('downloads a non-DRM book directly without requesting a DRM key', async () => {
    shelfHandler = async () => [
      {
        id: 'b1',
        book_id: 'b1',
        book_title: 'Direct Book',
        using_drm: false,
        url_file: 'https://cdn.example/plain.pdf',
        file_ext: 'pdf',
      },
    ];
    const fetchMock = mock(
      async (_url: string | URL | Request) =>
        new Response('plain-pdf', {
          status: 200,
          headers: { 'content-length': '9' },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await downloadCommand('b1');

    expect(result.status).toBe('downloaded');
    expect(result.path).toMatch(/\.pdf$/);
    expect(fs.readFileSync(result.path!, 'utf-8')).toBe('plain-pdf');
    expect(secureKeyCalls).toBe(0);
  });

  it('writes folder layout and metadata when enabled', async () => {
    process.env.IPUSNAS_FOLDER = '1';
    process.env.IPUSNAS_METADATA = '1';
    shelfHandler = async () => [
      {
        id: 'b2',
        book_id: 'b2',
        book_title: 'Folder Book',
        book_author: 'Author',
        using_drm: false,
        url_file: 'https://cdn.example/folder.pdf',
        file_ext: 'pdf',
      },
    ];
    globalThis.fetch = mock(
      async (_url: string | URL | Request) =>
        new Response('folder-pdf', { status: 200, headers: { 'content-length': '10' } }),
    ) as unknown as typeof fetch;

    const result = await downloadCommand('b2');

    expect(result.path).toBe(path.join(outputDir, 'Folder Book', 'Folder Book.pdf'));
    const metadataPath = path.join(outputDir, 'Folder Book', 'Folder Book.info.json');
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
    expect(metadata.bookId).toBe('b2');
    expect(metadata.author).toBe('Author');
    expect(metadata.drm).toBe(false);
  });

  it('reuses a download from the old underscore folder layout', async () => {
    const legacyPath = path.join(outputDir, 'Legacy_Book', 'Legacy_Book_decrypted.pdf');
    fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
    fs.writeFileSync(legacyPath, 'legacy-pdf');

    shelfHandler = async () => [
      {
        id: 'b3',
        book_id: 'b3',
        book_title: 'Legacy Book',
        using_drm: false,
        url_file: 'https://cdn.example/legacy.pdf',
        file_ext: 'pdf',
      },
    ];
    const fetchMock = mock(async (_url: string | URL | Request) => new Response('new-pdf'));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await downloadCommand('b3');

    expect(result.status).toBe('already-downloaded');
    expect(result.path).toBe(legacyPath);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('marks a not-borrowed download as failed', async () => {
    shelfHandler = async () => [];

    const result = await downloadCommand('b1');

    expect(result.status).toBe('not-borrowed');
    expect(process.exitCode).toBe(1);
  });
});
