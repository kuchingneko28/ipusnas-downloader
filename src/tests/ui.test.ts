import { describe, expect, it } from 'bun:test';
import { redact } from '../ui/logger';
import { formatBytes, formatRate } from '../ui/progress';

describe('log redaction', () => {
  it('redacts bearer tokens', () => {
    expect(redact('Authorization: Bearer abc.def-123')).toBe(
      'Authorization: Bearer [redacted]',
    );
  });

  it('redacts JWTs and PP2 payloads', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature';
    expect(redact(jwt)).toBe('[jwt]');
    expect(redact('payload PP2.abcdef')).toBe('payload PP2.[redacted]');
  });

  it('redacts password fields and qpdf arguments', () => {
    expect(redact('{"password":"hunter2"}')).toBe('{"password":"[redacted]"}');
    expect(redact('qpdf --password=secret --decrypt')).toBe('qpdf --password=[redacted] --decrypt');
  });
});

describe('byte formatting', () => {
  it('formats sizes across units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1048576)).toBe('1.0 MB');
  });

  it('formats transfer rates', () => {
    expect(formatRate(2048)).toBe('2.0 KB/s');
  });
});
