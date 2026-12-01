import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { logger } from '../ui';

const log = logger.scope('qpdf');

export function findQpdf(): string {
  if (process.env.QPDF_PATH && fs.existsSync(process.env.QPDF_PATH)) return process.env.QPDF_PATH;

  const binaryName = os.platform() === 'win32' ? 'qpdf.exe' : 'qpdf';
  const localBin = path.resolve(process.cwd(), 'bin', 'qpdf', 'bin', binaryName);
  if (fs.existsSync(localBin)) return localBin;

  return binaryName;
}

export function isQpdfAvailable(): boolean {
  const binary = findQpdf();
  if (path.isAbsolute(binary)) {
    return fs.existsSync(binary);
  }
  return Bun.which(binary) !== null;
}

/**
 * Decrypt PDF using QPDF. Throws on any failure — a failed decrypt leaves no
 * output file, so a boolean return would let callers mistake failure for
 * success.
 */
export async function decryptPdf(inputPath: string, outputPath: string, password: string): Promise<void> {
  const cmd = findQpdf();

  // Avoid putting the password in the process list. qpdf 11.7+ supports
  // --password-file; the bundled 12.x build definitely does.
  const passwordFile = path.join(os.tmpdir(), `ipusnas-qpdf-${randomUUID()}.pw`);

  try {
    fs.writeFileSync(passwordFile, password, { encoding: 'utf-8', mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(passwordFile, 0o600);

    const args = ['--password-file=' + passwordFile, '--decrypt', inputPath, outputPath];
    log.debug(`CMD: ${cmd} --password-file=<temp> --decrypt ${inputPath} ${outputPath}`);

    try {
      const processContext = Bun.spawn([cmd, ...args], { stderr: 'pipe', stdout: 'ignore' });
      const exitCode = await processContext.exited;
      if (exitCode !== 0) {
        logger.error(`QPDF failed with exit code ${exitCode}`);
        logger.error(await new Response(processContext.stderr).text());
        throw new Error('PDF decryption failed');
      }
    } catch (error: unknown) {
      const failure = error as { code?: string; message: string };
      if (failure.message === 'PDF decryption failed') throw error;
      if (failure.code === 'ENOENT') {
        logger.error('\nqpdf is not installed or not in PATH.');
        logger.error(
          'Install it: sudo apt install qpdf (Linux) or download from github.com/qpdf/qpdf/releases (Windows)',
        );
      } else {
        logger.error(`QPDF failure: ${failure.message || String(error)}`);
      }
      throw new Error('PDF decryption failed');
    }
  } finally {
    fs.rmSync(passwordFile, { force: true });
  }
}
