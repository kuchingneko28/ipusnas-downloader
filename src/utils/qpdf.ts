import AdmZip from 'adm-zip';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { formatBytes, logger, spinner } from '../ui';
import { TMP_DIR, ensureTmpDir, expandHome } from './paths';

const log = logger.scope('qpdf');
const IS_WINDOWS = os.platform() === 'win32';

/** Pinned qpdf release; must stay in sync with {@link QPDF_ZIP_SHA256}. */
const QPDF_VERSION = '12.4.1';

/** SHA-256 of the release zip per platform, so a tampered download is never extracted/run. */
const QPDF_ZIP_SHA256: Record<string, string> = {
  'linux-x64': 'db9122e88ec00c76ac6a14e09ffb92406db1773d47b968911ff6e69f28c09bf9',
  'win32-x64': '3cd016cd433ef7232e42f4c13348a49cc14907a3c7278ef4f99120593126f7a6',
};

function qpdfAssetName(platformKey: string): string {
  switch (platformKey) {
    case 'linux-x64':
      return `qpdf-${QPDF_VERSION}-bin-linux-x86_64.zip`;
    case 'win32-x64':
      return `qpdf-${QPDF_VERSION}-msvc64.zip`;
    default:
      return '';
  }
}

/** Return the SHA-256 hex digest of a file's contents, streamed to bound memory. */
async function sha256File(filePath: string): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');
  for await (const chunk of Bun.file(filePath).stream()) hasher.update(chunk);
  return hasher.digest('hex');
}

function hasCommand(commandName: string): boolean {
  return Bun.which(commandName) !== null;
}

/** Resolve the qpdf binary: explicit override, bundled copy, or PATH. */
export function getQpdfCommand(): string {
  const configured = process.env.QPDF_PATH ? expandHome(process.env.QPDF_PATH) : '';
  if (configured && fs.existsSync(configured)) return configured;

  const binaryName = IS_WINDOWS ? 'qpdf.exe' : 'qpdf';
  const execDir = path.dirname(process.execPath);
  const siblingBin = path.resolve(execDir, 'qpdf', 'bin', binaryName);
  if (fs.existsSync(siblingBin)) return siblingBin;

  const localBin = path.resolve(process.cwd(), 'bin', 'qpdf', 'bin', binaryName);
  if (fs.existsSync(localBin)) return localBin;

  const simpleLocalBin = path.resolve(process.cwd(), 'qpdf', 'bin', binaryName);
  if (fs.existsSync(simpleLocalBin)) return simpleLocalBin;

  return binaryName;
}

/**
 * Whether the resolved qpdf command is actually runnable. Never throws: a bare
 * `qpdf` falls back to a PATH lookup, while an explicit path is stat-checked.
 */
export function isQpdfAvailable(command: string = getQpdfCommand()): boolean {
  return path.isAbsolute(command) ? fs.existsSync(command) : hasCommand(command);
}

/** Fetch with a hard timeout so setup cannot hang forever. */
async function fetchWithTimeout(url: string, timeoutMs = 60_000): Promise<Response> {
  return fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
}

/**
 * Download a pinned qpdf release into `bin/qpdf`, verifying its checksum before
 * extraction. Returns false (after logging) when the platform is unsupported or
 * the install fails, so `setup` can decide whether to abort.
 */
export async function installQpdf(): Promise<boolean> {
  logger.step('Checking qpdf…');
  if (isQpdfAvailable()) {
    logger.success(`qpdf is available (${getQpdfCommand()}).`);
    return true;
  }

  const platformKey = `${os.platform()}-${os.arch()}`;
  const assetName = qpdfAssetName(platformKey);

  if (!assetName) {
    logger.warn(`Auto-install not supported for: ${platformKey}`);
    return false;
  }
  const expectedSha256 = QPDF_ZIP_SHA256[platformKey];

  const isBundled = !process.execPath.includes('bun');
  const baseDir = isBundled ? path.dirname(path.dirname(process.execPath)) : process.cwd();

  const binDir = path.resolve(baseDir, 'bin');
  const qpdfDir = path.resolve(binDir, 'qpdf');

  const downloadUrl = `https://github.com/qpdf/qpdf/releases/download/v${QPDF_VERSION}/${assetName}`;

  const tmpDir = path.resolve(TMP_DIR, 'ipusnas-qpdf-setup');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  const zipPath = path.resolve(tmpDir, assetName);

  try {
    const downloadSpinner = spinner();
    downloadSpinner.start(`Downloading ${assetName}…`);
    const response = await fetchWithTimeout(downloadUrl);
    if (!response.ok || !response.body) {
      throw new Error(`Download failed (HTTP ${response.status})`);
    }
    await Bun.write(zipPath, response);
    downloadSpinner.stop(`Downloaded ${formatBytes(fs.statSync(zipPath).size)}`);

    const fileHash = await sha256File(zipPath);
    if (fileHash !== expectedSha256) {
      throw new Error(
        `Checksum mismatch for ${assetName} — expected ${expectedSha256}, got ${fileHash}. Refusing to install.`,
      );
    }

    const extractSpinner = spinner();
    extractSpinner.start('Extracting…');
    const extractWithAdmZip = () => new AdmZip(zipPath).extractAllTo(tmpDir, true);

    if (hasCommand('unzip') && !IS_WINDOWS) {
      try {
        const proc = Bun.spawnSync(['unzip', '-q', '-o', zipPath, '-d', tmpDir], {
          stdout: 'ignore',
          stderr: 'ignore',
        });
        if (proc.exitCode !== 0) extractWithAdmZip();
      } catch {
        extractWithAdmZip();
      }
    } else {
      extractWithAdmZip();
    }

    let sourceRoot = tmpDir;
    const extracted = fs.readdirSync(tmpDir).filter((entry) => entry !== assetName);
    const subDirs = extracted.filter((entry) => fs.statSync(path.join(tmpDir, entry)).isDirectory());
    if (subDirs.length === 1 && subDirs[0].startsWith('qpdf')) {
      sourceRoot = path.join(tmpDir, subDirs[0]);
    }

    fs.mkdirSync(binDir, { recursive: true });
    fs.rmSync(qpdfDir, { recursive: true, force: true });

    if (sourceRoot === tmpDir) {
      fs.mkdirSync(qpdfDir, { recursive: true });
      for (const entry of extracted) {
        if (entry !== assetName) fs.renameSync(path.join(tmpDir, entry), path.join(qpdfDir, entry));
      }
    } else {
      fs.renameSync(sourceRoot, qpdfDir);
    }

    extractSpinner.stop('Extraction successful');
    if (os.platform() === 'linux') {
      const qpdfBin = path.join(qpdfDir, 'bin', 'qpdf');
      if (fs.existsSync(qpdfBin)) fs.chmodSync(qpdfBin, 0o755);
    }
    return true;
  } catch (error) {
    logger.error(`Failed to install qpdf: ${(error as Error).message}`);
    return false;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Decrypt PDF using QPDF. Throws on any failure — a failed decrypt leaves no
 * output file, so a boolean return would let callers mistake failure for
 * success.
 */
export async function decryptPdf(inputPath: string, outputPath: string, password: string): Promise<void> {
  const cmd = getQpdfCommand();

  // Avoid putting the password in the process list. qpdf 11.7+ supports
  // --password-file; the bundled 12.x build definitely does.
  ensureTmpDir();
  const passwordFile = path.join(TMP_DIR, `ipusnas-qpdf-${randomUUID()}.pw`);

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
