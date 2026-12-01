import { afterEach, describe, expect, it } from 'bun:test';
import { sanitizeFilename } from '../utils/paths';

afterEach(() => {
  delete process.env.IPUSNAS_FOLDER;
  delete process.env.IPUSNAS_METADATA;
});

describe('sanitizeFilename', () => {
  it('keeps readable titles and Unicode characters', () => {
    expect(sanitizeFilename('Dumai dan Kearifan Lokal')).toBe('Dumai dan Kearifan Lokal');
    expect(sanitizeFilename('Laskar Pelangi — Edisi Baru')).toBe('Laskar Pelangi — Edisi Baru');
    expect(sanitizeFilename('Buku 日本語')).toBe('Buku 日本語');
  });

  it('replaces filesystem-invalid characters and collapses whitespace', () => {
    expect(sanitizeFilename('A/B:C*D?"E"<F>|G')).toBe('A B C D E F G');
    expect(sanitizeFilename('  spaced   title  ')).toBe('spaced title');
  });

  it('trims leading and trailing dots and spaces', () => {
    expect(sanitizeFilename('...title...')).toBe('title');
    expect(sanitizeFilename('   title.   ')).toBe('title');
  });

  it('caps long titles without splitting surrogate pairs', () => {
    const title = '😀'.repeat(200);
    const safe = sanitizeFilename(title);
    expect(Buffer.byteLength(safe, 'utf8')).toBeLessThanOrEqual(180);
    expect(Array.from(safe)).toHaveLength(45);
  });

  it('prefixes Windows reserved names', () => {
    expect(sanitizeFilename('CON')).toBe('_CON');
    expect(sanitizeFilename('lpt1')).toBe('_lpt1');
    expect(sanitizeFilename('CON.pdf')).toBe('_CON.pdf');
  });

  it('returns an empty string when nothing usable remains', () => {
    expect(sanitizeFilename('...')).toBe('');
    expect(sanitizeFilename('   ')).toBe('');
  });
});
