/**
 * Shared Frida launcher for the bundled scripts.
 *
 * The app must be spawned (not attached) so the native watchdog can be blocked
 * before libdrm-bridge.so loads. `-q -t inf` keeps the CLI running with no REPL
 * while still streaming script console.log lines on stdout.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP_PACKAGE = 'mam.reader.ipusnas';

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

export function spawnFrida(scriptNames: string[], options: SpawnFridaOptions = {}): FridaSession {
  const frida = Bun.which('frida');
  if (!frida) {
    throw new Error('The frida CLI was not found in PATH. Install frida-tools first.');
  }

  const directory = findScriptsDirectory();
  const scriptPaths = scriptNames.map((name) => (path.isAbsolute(name) ? name : path.join(directory, name)));
  for (const scriptPath of scriptPaths) {
    if (!fs.existsSync(scriptPath)) throw new Error(`Missing Frida script: ${scriptPath}`);
  }

  // Frida's CLI does not expose the `parameters` global to -l scripts, so pass
  // CLI flags through a tiny prelude script.
  const preludePath = path.join(os.tmpdir(), `ipusnas-frida-prelude-${randomUUID()}.js`);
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
