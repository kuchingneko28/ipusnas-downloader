/**
 * Spinners and byte formatting.
 *
 * Interactive terminals get clack's animated spinner. Non-TTY output gets one
 * completion line (and throttled progress updates), so CI logs stay readable.
 */

import * as clack from '@clack/prompts';
import { logger } from './logger';
import { getTerminal } from './terminal';

export interface Progress {
  start(message: string): void;
  stop(message?: string): void;
  message(message: string): void;
  error(message?: string): void;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatRate(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

/**
 * Spinner that becomes line-based output when stdout is not a TTY (logs/CI),
 * avoiding hundreds of redraw frames in captured output.
 */
export function spinner(): Progress {
  const terminal = getTerminal();
  if (terminal.mode === 'human' && terminal.interactive && !terminal.verbose && !terminal.quiet) {
    const progress = clack.spinner();
    return {
      start: (message) => progress.start(message),
      stop: (message) => progress.stop(message),
      message: (message) => progress.message(message),
      error: (message) => progress.error(message),
    };
  }

  let label = '';
  let stopped = false;
  let lastUpdate = 0;

  return {
    start(message) {
      label = message;
      stopped = false;
    },
    stop(message) {
      if (stopped) return;
      stopped = true;
      if (message) logger.success(message);
    },
    message(message) {
      const now = Date.now();
      if (now - lastUpdate < 5_000) return;
      lastUpdate = now;
      logger.progress(message);
    },
    error(message) {
      if (stopped) return;
      stopped = true;
      // The thrown error is reported once by the command envelope. In plain
      // mode the spinner itself stays silent to avoid duplicating it.
      logger.debug(message || label);
    },
  };
}

export async function withSpinner<T>(
  label: string,
  task: () => Promise<T>,
  successLabel?: string,
): Promise<T> {
  const progress = spinner();
  progress.start(label);
  try {
    const result = await task();
    progress.stop(successLabel ?? label);
    return result;
  } catch (error) {
    progress.stop();
    throw error;
  }
}
