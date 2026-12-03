import { afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getQpdfCommand } from '../utils/qpdf';

const tempDirs: string[] = [];

afterEach(() => {
  delete process.env.QPDF_PATH;
  for (const directory of tempDirs.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('getQpdfCommand', () => {
  it('uses an explicit QPDF_PATH', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ipusnas-qpdf-'));
    tempDirs.push(directory);
    const binary = path.join(directory, 'qpdf');
    fs.writeFileSync(binary, '');
    process.env.QPDF_PATH = binary;

    expect(getQpdfCommand()).toBe(binary);
  });
});
