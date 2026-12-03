/**
 * Terminal capability detection and output mode.
 *
 * The UI has three modes:
 *  - human: interactive terminal, colors and clack prompts enabled.
 *  - plain: non-TTY (CI, pipes), stable line output, no spinners or colors.
 *  - json:  machine-readable, one JSON object per line on stderr.
 */

export type TerminalMode = 'human' | 'plain' | 'json';

interface TerminalState {
  mode: TerminalMode;
  color: boolean;
  /** True when prompts are safe to show. */
  interactive: boolean;
  quiet: boolean;
  verbose: boolean;
}

function detectColor(): boolean {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR === '0' || process.env.FORCE_COLOR === 'false') return false;
  if (process.env.FORCE_COLOR) return true;
  if (process.env.TERM === 'dumb') return false;
  return Boolean(process.stdout.isTTY);
}

function detectInteractive(): boolean {
  if (process.env.IPUSNAS_NO_INPUT === '1') return false;
  if (process.env.CI === 'true' || process.env.CI === '1') return false;
  if (process.env.TERM === 'dumb') return false;
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/** Human when attached to a terminal, plain when piped; `--json` overrides later. */
function detectMode(): TerminalMode {
  return process.stdout.isTTY ? 'human' : 'plain';
}

const state: TerminalState = {
  mode: detectMode(),
  color: detectColor(),
  interactive: detectInteractive(),
  quiet: false,
  verbose: false,
};

export interface TerminalOptions {
  mode?: TerminalMode;
  color?: boolean;
  interactive?: boolean;
  quiet?: boolean;
  verbose?: boolean;
}

export function configureTerminal(options: TerminalOptions): void {
  if (options.mode !== undefined) {
    state.mode = options.mode;
    state.color = options.mode === 'human' && detectColor();
  }
  if (options.color !== undefined) state.color = options.color && state.mode === 'human';
  if (options.interactive !== undefined) state.interactive = options.interactive;
  if (options.quiet !== undefined) state.quiet = options.quiet;
  if (options.verbose !== undefined) state.verbose = options.verbose;
}

export function setVerbose(value: boolean): void {
  configureTerminal({ verbose: value });
}

export function setQuiet(value: boolean): void {
  configureTerminal({ quiet: value });
}

export function getTerminal(): Readonly<TerminalState> {
  return state;
}

export function isInteractive(): boolean {
  return state.interactive;
}

export function isJson(): boolean {
  return state.mode === 'json';
}

export function isHuman(): boolean {
  return state.mode === 'human';
}

export function isQuiet(): boolean {
  return state.quiet;
}

export function isVerbose(): boolean {
  return state.verbose;
}

function wrap(code: string, text: string): string {
  return state.color ? `\x1b[${code}m${text}\x1b[0m` : text;
}

/** ANSI styles that disappear when color is disabled. */
export const style = {
  dim: (text: string) => wrap('2', text),
  red: (text: string) => wrap('31', text),
  green: (text: string) => wrap('32', text),
  yellow: (text: string) => wrap('33', text),
  blue: (text: string) => wrap('34', text),
  magenta: (text: string) => wrap('35', text),
  cyan: (text: string) => wrap('36', text),
  gray: (text: string) => wrap('90', text),
};

/** Write one line to a stream, guarded against closed pipes. */
export function writeLine(stream: NodeJS.WriteStream, line: string): void {
  try {
    stream.write(line + '\n');
  } catch {
    // A closed stdout/stderr (e.g. `| head`) must never crash the CLI.
  }
}
