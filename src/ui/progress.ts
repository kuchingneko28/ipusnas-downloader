import { spinner as clackSpinner } from '@clack/prompts';
import { logger } from './logger';
import { getTerminal, isVerbose } from './terminal';

/**
 * Download progress reporting.
 *
 * Three renderers, picked by {@link selectReporterKind}:
 *
 *  - {@link PlainReporter} — one line per stage; for pipes, CI and redirected logs.
 *  - {@link SpinnerReporter} — a single in-place clack spinner; for a lone
 *    download (one item) or a sequential batch.
 *  - {@link ConcurrentReporter} — a bounded, in-place multi-line display; for
 *    several downloads running in parallel.
 *
 * clack's `taskLog` looks like a natural fit for the concurrent case, but its
 * `group.message()` is **append-only** (it is a log, not a status line): feeding
 * it per-chunk percentage updates stacks duplicate lines up to `limit`. The
 * concurrent renderer therefore redraws its own rows in place instead.
 */

/** Legacy single-stage spinner handle (kept for `download` and `register`). */
export interface Progress {
  start(message: string): void;
  stop(message?: string): void;
  message(message: string): void;
  error(message?: string): void;
}

/**
 * Per-book progress handle returned by {@link ProgressReporter.start}.
 */
export interface BookProgress {
  /** Update the in-flight status line for this book. */
  update(message: string): void;
  /** Report success; the line is cleared (or the spinner stopped). */
  succeed(message: string): void;
  /** Report failure; a permanent line is left for diagnosis. */
  fail(message: string): void;
}

/** Tracks the progress of one or more downloads over a single run. */
export interface ProgressReporter {
  /** Begin tracking a book and return its handle. */
  start(title: string): BookProgress;
  /** Finalise the run (flush the display / stop the spinner). */
  stop(): void;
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

/** Erase the current line without moving the cursor. */
const CLEAR_LINE = '\x1b[2K';
/** Move the cursor up `rows` lines within the live block. */
const cursorUp = (rows: number): string => `\x1b[${rows}A`;
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
/** Repaints are coalesced to roughly clack's spinner cadence (80 ms). */
const REDRAW_INTERVAL_MS = 80;

/**
 * Plain-line reporter for pipes and CI. One line per stage, no animation, so a
 * redirected log stays readable.
 */
class PlainReporter implements ProgressReporter {
  start(title: string): BookProgress {
    logger.debug(title);
    let lastUpdate = 0;
    return {
      update: (message) => {
        // Plain mode is for pipes, CI, and `--verbose`; only show live updates
        // when the user asked for detail, and throttle them like a spinner.
        if (!isVerbose()) return;
        const now = Date.now();
        if (now - lastUpdate < 2_000) return;
        lastUpdate = now;
        logger.progress(message);
      },
      succeed: (message) => logger.success(message),
      fail: (message) => logger.error(message),
    };
  }

  stop(): void {}
}

/**
 * Single-download reporter: a spinner whose message tracks download percentage.
 * Only safe when books are processed one at a time.
 */
class SpinnerReporter implements ProgressReporter {
  private readonly progress = spinner();
  private active = false;

  start(title: string): BookProgress {
    this.active = true;
    this.progress.start(title);
    const finish = (message: string) => {
      if (!this.active) return;
      this.active = false;
      this.progress.stop(message);
    };
    return {
      update: (message) => {
        if (this.active) this.progress.message(message);
      },
      succeed: finish,
      fail: finish,
    };
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.progress.stop();
  }
}

/**
 * Concurrent reporter: keeps one live row per active book and repaints those
 * rows in place. Finished books are committed as permanent lines that scroll
 * above the live block, so a long run leaves a clean transcript with no
 * duplicated progress lines.
 */
class ConcurrentReporter implements ProgressReporter {
  private readonly active = new Map<number, string>();
  private nextId = 0;
  /** Number of rows the live block currently occupies on screen. */
  private renderedRows = 0;
  private failures = 0;
  private redrawTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    process.stdout.write(HIDE_CURSOR);
  }

  /** Fit a status line to the terminal so it never wraps and breaks the redraw. */
  private fit(text: string): string {
    const columns = process.stdout.columns ?? 80;
    const width = Math.max(10, columns - 1);
    const glyphs = Array.from(text);
    return glyphs.length > width ? `${glyphs.slice(0, width - 1).join('')}…` : text;
  }

  /** Wipe the live block, leaving the cursor at its former top row. */
  private erase(): void {
    if (this.renderedRows === 0) return;
    const rows = this.renderedRows;
    process.stdout.write(cursorUp(rows));
    for (let row = 0; row < rows; row++) {
      process.stdout.write(CLEAR_LINE);
      if (row < rows - 1) process.stdout.write('\n');
    }
    // Guard against `cursorUp(0)`: a 0 parameter is treated as 1 by terminals.
    if (rows > 1) process.stdout.write(cursorUp(rows - 1));
    this.renderedRows = 0;
  }

  /** Repaint the active rows from the cursor downwards. */
  private paint(): void {
    for (const message of this.active.values()) {
      process.stdout.write(`${CLEAR_LINE}${this.fit(message)}\n`);
    }
    this.renderedRows = this.active.size;
  }

  private redraw(): void {
    this.erase();
    this.paint();
  }

  private cancelScheduledRedraw(): void {
    if (this.redrawTimer) {
      clearTimeout(this.redrawTimer);
      this.redrawTimer = null;
    }
  }

  /** Coalesce rapid percentage updates into at most one repaint per interval. */
  private scheduleRedraw(): void {
    if (this.redrawTimer) return;
    this.redrawTimer = setTimeout(() => {
      this.redrawTimer = null;
      this.redraw();
    }, REDRAW_INTERVAL_MS);
  }

  /** Erase the live block, commit a permanent line, then repaint survivors. */
  private commit(message: string): void {
    this.cancelScheduledRedraw();
    this.erase();
    process.stdout.write(`${this.fit(message)}\n`);
    this.paint();
  }

  start(title: string): BookProgress {
    const id = this.nextId++;
    this.active.set(id, `… ${title}`);
    this.redraw();
    return {
      update: (message) => {
        if (!this.active.has(id)) return;
        this.active.set(id, message);
        this.scheduleRedraw();
      },
      succeed: (message) => {
        this.active.delete(id);
        this.commit(`✔ ${message}`);
      },
      fail: (message) => {
        this.failures++;
        this.active.delete(id);
        this.commit(`✖ ${message}`);
      },
    };
  }

  stop(): void {
    this.cancelScheduledRedraw();
    this.erase();
    const message = this.failures > 0 ? `✖ ${this.failures} item(s) failed` : '✔ All downloads finished';
    process.stdout.write(`${message}\n${SHOW_CURSOR}`);
  }
}

/** Renderer chosen by {@link selectReporterKind}. */
type ReporterKind = 'plain' | 'spinner' | 'concurrent';

/**
 * Choose a renderer. Non-interactive output always degrades to plain lines; a
 * single in-flight download (one item total, or a sequential run) gets the
 * spinner; anything else gets the concurrent multi-line display.
 */
function selectReporterKind(concurrency: number, itemCount: number, interactive: boolean): ReporterKind {
  if (!interactive) return 'plain';
  if (concurrency <= 1 || itemCount <= 1) return 'spinner';
  return 'concurrent';
}

/** Build the reporter chosen by {@link selectReporterKind}. */
export function createProgressReporter(concurrency: number, itemCount = 1): ProgressReporter {
  const terminal = getTerminal();
  const interactive =
    terminal.mode === 'human' && terminal.interactive && !terminal.quiet && !terminal.verbose;
  switch (selectReporterKind(concurrency, itemCount, interactive)) {
    case 'plain':
      return new PlainReporter();
    case 'concurrent':
      return new ConcurrentReporter();
    default:
      return new SpinnerReporter();
  }
}

/**
 * Spinner that becomes line-based output when stdout is not a TTY (logs/CI),
 * avoiding hundreds of redraw frames in captured output.
 */
export function spinner(): Progress {
  const terminal = getTerminal();
  if (terminal.mode === 'human' && terminal.interactive && !terminal.verbose && !terminal.quiet) {
    const progress = clackSpinner();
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

/** Run a task under a spinner that degrades to plain output when piped. */
export async function withSpinner<T>(
  label: string,
  task: () => Promise<T>,
  successLabel?: string,
): Promise<T> {
  const reporter = createProgressReporter(1, 1);
  const progress = reporter.start(label);
  try {
    const result = await task();
    progress.succeed(successLabel ?? label);
    return result;
  } finally {
    // On failure, just clear the spinner; `runCommand` prints the error once.
    reporter.stop();
  }
}
