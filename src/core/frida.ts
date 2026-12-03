/**
 * Shared Frida launcher for the bundled scripts.
 *
 * The app must be spawned (not attached) so the native watchdog can be blocked
 * before libdrm-bridge.so loads. `-q -t inf` keeps the CLI running with no REPL
 * while still streaming script console.log lines on stdout.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../ui';
import { TMP_DIR, ensureTmpDir } from '../utils/paths';

export const APP_PACKAGE = 'mam.reader.ipusnas';
const log = logger.scope('frida');

export interface FridaSession {
  child: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
  stdout: ReadableStream<Uint8Array>;
  stderrText: Promise<string>;
  preludePath: string;
}

export interface SpawnFridaOptions {
  /** Sets globalThis.IPUSNAS_VERBOSE for the Frida scripts. */
  verbose?: boolean;
}

function findScriptsDirectory(): string {
  const candidates = [
    path.resolve(import.meta.dir, '../../frida'),
    path.resolve(process.cwd(), 'frida'),
    path.resolve(path.dirname(process.execPath), 'frida'),
  ];

  for (const directory of candidates) {
    if (fs.existsSync(path.join(directory, 'ipusnas-unpin.js'))) return directory;
  }

  throw new Error(
    'Frida scripts not found. Run from the repository root or keep the `frida/` directory next to the binary.',
  );
}

/** Minimal `adb devices` check so a missing cable fails before Frida starts. */
async function checkAdbDevice(timeoutMs = 5_000): Promise<void> {
  const adb = Bun.which('adb');
  if (!adb) return; // Frida may still reach a device through another transport.

  log.debug('checking adb devices');
  const child = Bun.spawn([adb, 'devices'], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve('timeout');
    }, timeoutMs);
  });

  const result = await Promise.race([child.exited, timedOut]);
  if (timer) clearTimeout(timer);

  if (result === 'timeout') {
    throw new Error('adb did not respond; is the device connected?');
  }

  const output = await new Response(child.stdout).text();
  const states = output
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2);

  if (states.some((parts) => parts[1] === 'device')) return;
  if (states.some((parts) => parts[1] === 'unauthorized')) {
    throw new Error('Android device is unauthorized; approve USB debugging on the device.');
  }
  if (states.some((parts) => parts[1] === 'offline')) {
    throw new Error('Android device is offline; reconnect it and try again.');
  }
  throw new Error('No Android device connected over adb.');
}

/**
 * Fail fast when the device or frida-server is unavailable. Without this the
 * Frida CLI can sit for the full attestation timeout before reporting it.
 */
export async function checkFridaServer(timeoutMs = 20_000): Promise<void> {
  await checkAdbDevice();

  const fridaPs = Bun.which('frida-ps');
  if (!fridaPs) return; // Older installs may only ship the `frida` command.

  log.debug('checking frida-server');
  const child = Bun.spawn([fridaPs, '-U'], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve('timeout');
    }, timeoutMs);
  });

  const result = await Promise.race([child.exited, timedOut]);
  if (timer) clearTimeout(timer);

  if (result === 'timeout') {
    throw new Error(`Frida server did not respond within ${timeoutMs / 1000}s`);
  }

  if (result !== 0) {
    const detail = (await new Response(child.stderr).text()).trim();
    throw new Error(`Cannot reach the Frida server${detail ? `: ${detail}` : ''}`);
  }
}

export async function spawnFrida(
  scriptNames: string[],
  options: SpawnFridaOptions = {},
): Promise<FridaSession> {
  const frida = Bun.which('frida');
  if (!frida) {
    throw new Error('The frida CLI was not found in PATH. Install frida-tools first.');
  }

  const directory = findScriptsDirectory();
  const scriptPaths = scriptNames.map((name) => (path.isAbsolute(name) ? name : path.join(directory, name)));
  for (const scriptPath of scriptPaths) {
    if (!fs.existsSync(scriptPath)) throw new Error(`Missing Frida script: ${scriptPath}`);
  }

  await checkFridaServer();

  // Frida's CLI does not expose the `parameters` global to -l scripts, so pass
  // CLI flags through a tiny prelude script.
  ensureTmpDir();
  const preludePath = path.join(TMP_DIR, `ipusnas-frida-prelude-${randomUUID()}.js`);
  fs.writeFileSync(
    preludePath,
    `globalThis.IPUSNAS_VERBOSE = ${options.verbose ? 'true' : 'false'};\n`,
    'utf-8',
  );

  const args = [frida, '-U', '-f', APP_PACKAGE, '-l', preludePath];
  for (const scriptPath of scriptPaths) args.push('-l', scriptPath);
  args.push('-q', '-t', 'inf');

  let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
  try {
    child = Bun.spawn(args, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  } catch (error) {
    fs.unlinkSync(preludePath);
    throw error;
  }

  return {
    child,
    stdout: child.stdout,
    stderrText: new Response(child.stderr).text(),
    preludePath,
  };
}

export async function stopFrida(session: FridaSession): Promise<void> {
  try {
    session.child.kill();
  } catch {
    /* already exited */
  }
  await session.child.exited.catch(() => {});
  try {
    fs.unlinkSync(session.preludePath);
  } catch {
    /* best-effort cleanup */
  }
}
