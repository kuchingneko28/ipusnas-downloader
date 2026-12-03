import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** Write a private file atomically: temp file in the same directory, then rename. */
export function writePrivateFile(filePath: string, contents: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, contents, { encoding: 'utf-8', mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(tempPath, 0o600);

    try {
      fs.renameSync(tempPath, filePath);
    } catch (error) {
      // Windows cannot always replace an existing file with rename().
      if (process.platform !== 'win32') throw error;
      fs.rmSync(filePath, { force: true });
      fs.renameSync(tempPath, filePath);
    }

    if (process.platform !== 'win32') fs.chmodSync(filePath, 0o600);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}
