import type { CAC } from 'cac';
import fs from 'node:fs';
import { downloadAndDecryptBook } from '../../core/book-file';
import { latestCapture, waitForCapture, type DrmCapture } from '../../core/capture';
import { decryptDrmPassword } from '../../core/crypto';
import { spawnFrida, stopFrida } from '../../core/frida';
import { timeoutSeconds } from '../../utils/args';
import { forwardFridaLine, logger, withSpinner, isVerbose } from '../ui';
import { runCommand } from './run';

const log = logger.scope('capture');

interface CaptureOptions {
  title?: string;
  timeout?: string;
}

function parseCaptureText(text: string, source: string): DrmCapture {
  const capture = latestCapture(text);
  if (!capture) {
    throw new Error(`No [drm-capture] line found in ${source}.`);
  }
  return capture;
}

function captureFromLog(logFile: string): DrmCapture {
  let text: string;
  try {
    text = fs.readFileSync(logFile, 'utf-8');
  } catch (error) {
    throw new Error(`Could not read ${logFile}: ${(error as Error).message}`);
  }
  return parseCaptureText(text, logFile);
}

async function captureFromFrida(timeoutMs: number): Promise<DrmCapture> {
  const session = spawnFrida(['ipusnas-unpin.js', 'drm-logger.js'], { verbose: isVerbose() });

  try {
    return await waitForCapture(session.stdout, {
      timeoutMs,
      description: 'a DRM key',
      onLine: forwardFridaLine,
    });
  } catch (error: unknown) {
    const stderr = await session.stderrText.catch(() => '');
    const detail = stderr.trim() ? `\n${stderr.trim()}` : '';
    throw new Error(`${(error as Error).message}${detail}`);
  } finally {
    await stopFrida(session);
  }
}

async function captureCommand(logFile: string | undefined, options: CaptureOptions): Promise<void> {
  const timeoutMs = timeoutSeconds(options.timeout, 300) * 1000;

  let capture: DrmCapture;
  if (logFile === '-') {
    capture = parseCaptureText(await Bun.stdin.text(), 'stdin');
  } else if (logFile) {
    capture = captureFromLog(logFile);
  } else {
    capture = await withSpinner(
      'Spawning the app and waiting for a DRM key...',
      () => captureFromFrida(timeoutMs),
      'DRM key captured',
    );
  }

  const { urlFile, zipPassword, pdfPassword, catalogId, fileExtension } = decryptDrmPassword(
    { payload: capture.payload },
    capture.token,
  );

  const title =
    options.title ||
    (catalogId ? `book-${catalogId.slice(0, 8)}` : `captured-book${fileExtension ? `-${fileExtension}` : ''}`);
  log.debug(`catalog_id=${catalogId || 'unknown'} extension=${fileExtension || 'unknown'}`);

  const artifact = await downloadAndDecryptBook(urlFile, zipPassword, pdfPassword, title);
  if (!artifact.reused) logger.success(`Saved: ${artifact.path}`);
}

export function register(cli: CAC): void {
  cli
    .command('capture [logfile]', 'Capture a DRM key from Frida (or a saved Frida log) and download the book')
    .option('--title <title>', 'Output title / directory name')
    .option('--timeout <seconds>', 'How long to wait when spawning Frida', { default: '300' })
    .example('ipusnas capture')
    .example('ipusnas capture /tmp/ipusnas-frida.log')
    .example('ipusnas capture - --title "My Book"')
    .action(async (logFile: string | undefined, options: CaptureOptions) => {
      await runCommand('Capture', false, () => captureCommand(logFile, options));
    });
}
