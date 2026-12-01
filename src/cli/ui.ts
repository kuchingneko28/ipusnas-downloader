/**
 * iPusnas UI — clack prompts, spinners, and a small leveled logger.
 *
 * Default output is quiet and user-facing. `--verbose` enables debug lines,
 * including forwarded Frida script output. Machine-readable Frida markers are
 * never forwarded.
 */

import * as clack from '@clack/prompts';

export const { intro, outro } = clack;

/**
 * Spinner that becomes a no-op when stdout is not a TTY (logs/CI), avoiding
 * hundreds of redraw frames in captured output.
 */
export function spinner(): ReturnType<typeof clack.spinner> {
  const progress = clack.spinner();
  if (process.stdout.isTTY) return progress;
  return {
    start: () => {},
    stop: () => {},
    message: () => {},
  } as ReturnType<typeof clack.spinner>;
}

// ─── Logger ──────────────────────────────────────────────────────────────────

let verbose = false;

export function setVerbose(value: boolean) {
  verbose = value;
}

export function isVerbose(): boolean {
  return verbose;
}

export const logger = {
  info: (msg: string) => clack.log.info(msg),
  success: (msg: string) => clack.log.success(msg),
  warn: (msg: string) => clack.log.warn(msg),
  error: (msg: string) => clack.log.error(msg),
  step: (msg: string) => clack.log.step(msg),
  /** Aligned key/value line, used by `doctor`. */
  kv: (label: string, value: string) =>
    clack.log.info(`${label.padEnd(20)} ${value}`, { spacing: 0 }),
  debug: (msg: string) => {
    if (verbose) clack.log.info(`[debug] ${msg}`, { spacing: 0 });
  },
};

/**
 * Forward a Frida stdout line in verbose mode. Capture markers are consumed by
 * the calling command and must not be printed again.
 */
export function forwardFridaLine(line: string): void {
  if (!verbose) return;
  if (line.includes('[attest-session]') || line.includes('[drm-capture]')) return;
  if (/^\[[\w.-]+\]/.test(line)) logger.debug(line);
}

// ─── Spinner ─────────────────────────────────────────────────────────────────

export async function withSpinner<T>(
  label: string,
  task: () => Promise<T>,
  successLabel = label,
): Promise<T> {
  const progress = spinner();
  progress.start(label);
  try {
    const result = await task();
    progress.stop(successLabel);
    return result;
  } catch (error) {
    progress.stop(label);
    throw error;
  }
}

// ─── Prompts (clack) ────────────────────────────────────────────────────────

export async function promptText(message: string, initialValue?: string): Promise<string> {
  const value = await clack.text({ message, initialValue });
  if (clack.isCancel(value)) process.exit(0);
  return value as string;
}

export async function promptPassword(message: string): Promise<string> {
  const value = await clack.password({ message });
  if (clack.isCancel(value)) process.exit(0);
  return value as string;
}

export async function promptSelect<Value>(message: string, options: clack.Option<Value>[]): Promise<Value> {
  const value = await clack.select({ message, options });
  if (clack.isCancel(value)) process.exit(0);
  return value as Value;
}
