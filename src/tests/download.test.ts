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

mock.module('../core/config', () => ({
  getSession: () => null,
  saveSession: () => {},
}));

mock.module('../api/auth', () => ({
  attestDevice: async () => 'device-token',
  loginUser: async () => ({}),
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
  shelfHandler = async () => [{ id: 'b1', book_id: 'b1', epustaka_id: 'e1', book_title: 'Test' }];
  secureKeyHandler = defaultSecureKeyHandler;
  secureKeyCalls = 0;
});

afterAll(() => {
  fs.rmSync(outputDir, { recursive: true, force: true });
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
    expect(result.path).toMatch(/_decrypted\.pdf$/);
    expect(fs.readFileSync(result.path!, 'utf-8')).toBe('plain-pdf');
    expect(secureKeyCalls).toBe(0);
  });
});
