/**
 * Scoped logger with secret redaction.
 *
 * Everything is written to **stderr**, keeping stdout clean for data and
 * prompts. In JSON mode every diagnostic is a single JSON object, so a
 * `--json` run still produces parseable stdout while logs remain on stderr.
 */

import { getTerminal, isJson, isQuiet, isVerbose, style, writeLine } from './terminal';

type LogKind = 'log' | 'info' | 'success' | 'step' | 'warn' | 'error' | 'debug';

/** Remove credentials before anything reaches a terminal or log file. */
export function redact(input: string): string {
  return input
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{0,}/g, '[jwt]')
    .replace(/\bPP2\.[A-Za-z0-9_-]+/g, 'PP2.[redacted]')
    .replace(/(--password[= ])\S+/gi, '$1[redacted]')
    .replace(
      /("(?:password|refresh_token|access_token|attestation_token|device_private_key)"\s*:\s*")[^"]*"/gi,
      '$1[redacted]"',
    );
}

const SYMBOLS: Record<LogKind, string> = {
  log: ' ',
  info: '•',
  success: '✔',
  step: '◆',
  warn: '▲',
  error: '✖',
  debug: '·',
};

const PLAIN_LABELS: Record<LogKind, string> = {
  log: '',
  info: 'info',
  success: 'ok',
  step: 'step',
  warn: 'warn',
  error: 'error',
  debug: 'debug',
};

const COLORS: Record<LogKind, (text: string) => string> = {
  log: (text) => text,
  info: style.blue,
  success: style.green,
  step: style.cyan,
  warn: style.yellow,
  error: style.red,
  debug: style.gray,
};

/** Deterministic per-scope colour, so subsystems stay visually distinct. */
const SCOPE_PALETTE: ReadonlyArray<(text: string) => string> = [
  style.cyan,
  style.magenta,
  style.blue,
  style.green,
  style.yellow,
  style.red,
];

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return Math.abs(hash);
}

function scopeColor(scope: string): (text: string) => string {
  return SCOPE_PALETTE[hashString(scope) % SCOPE_PALETTE.length];
}

/** A dim `HH:MM:SS.mmm` prefix, shown only in verbose mode. */
function timestamp(): string {
  if (!isVerbose()) return '';
  return style.dim(`${new Date().toISOString().slice(11, 23)} `);
}

/**
 * Style a leading `[TAG]` (or an explicit `scope` argument) inside a message.
 * Recognising an inline tag means existing `logger.debug("[DRM] …")` call sites
 * get a coloured scope without being rewritten.
 */
function decorate(message: string, scope?: string): string {
  const inline = /^\[([^\]]+)\]\s*/.exec(message);
  const tag = scope ?? inline?.[1];
  if (!tag) return message;

  const body = scope ? message : message.slice(inline?.[0].length ?? 0);
  return `${style.dim('[')}${scopeColor(tag)(tag)}${style.dim(']')} ${body}`;
}

function emit(kind: LogKind, message: string, scope?: string): void {
  if (kind === 'debug' && !isVerbose()) return;
  if (isQuiet() && kind !== 'warn' && kind !== 'error') return;

  const clean = redact(message);
  const terminal = getTerminal();

  if (isJson()) {
    const record: Record<string, string> = { level: kind, message: clean };
    if (scope) record.scope = scope;
    writeLine(process.stderr, JSON.stringify(record));
    return;
  }

  const text = decorate(clean, scope);

  if (terminal.mode === 'plain') {
    const label = PLAIN_LABELS[kind];
    const tag = scope ? ` [${scope}]` : '';
    const prefix = label ? `${label}:` : '';
    writeLine(process.stderr, `${prefix}${tag} ${clean}`.trimStart());
    return;
  }

  if (kind === 'log') {
    writeLine(process.stderr, text);
    return;
  }

  writeLine(process.stderr, `${timestamp()}${COLORS[kind](SYMBOLS[kind])} ${text}`);
}

export interface Logger {
  info(message: string, scope?: string): void;
  success(message: string, scope?: string): void;
  step(message: string, scope?: string): void;
  warn(message: string, scope?: string): void;
  error(message: string, scope?: string): void;
  /** Untagged message; always emitted unless `--quiet`. */
  log(message: string, scope?: string): void;
  debug(message: string, scope?: string): void;
  /** Aligned label/value line, used by `doctor`. */
  kv(label: string, value: string): void;
  /** Actionable follow-up to an error. Always shown. */
  hint(message: string): void;
  /** In-place progress detail (stderr, no level prefix). */
  progress(message: string): void;
  /** Namespaced logger, e.g. `logger.scope("api").debug(...)`. */
  scope(name: string): Logger;
}

function createLogger(scope?: string): Logger {
  const log: Logger = {
    info: (message, s) => emit('info', message, s ?? scope),
    success: (message, s) => emit('success', message, s ?? scope),
    step: (message, s) => emit('step', message, s ?? scope),
    warn: (message, s) => emit('warn', message, s ?? scope),
    error: (message, s) => emit('error', message, s ?? scope),
    log: (message, s) => emit('log', message, s ?? scope),
    debug: (message, s) => emit('debug', message, s ?? scope),
    kv(label, value) {
      if (isQuiet()) return;
      if (isJson()) {
        writeLine(process.stderr, JSON.stringify({ level: 'kv', label, value: redact(value) }));
        return;
      }
      const terminal = getTerminal();
      const left = terminal.mode === 'plain' ? `${label}:` : style.dim(label.padEnd(20));
      writeLine(process.stderr, `${left} ${redact(value)}`);
    },
    hint(message) {
      if (isJson()) {
        writeLine(process.stderr, JSON.stringify({ level: 'hint', message: redact(message) }));
        return;
      }
      const prefix = getTerminal().mode === 'plain' ? 'hint:' : style.dim('→');
      writeLine(process.stderr, `${prefix} ${redact(message)}`);
    },
    progress(message) {
      if (isQuiet()) return;
      if (isJson()) {
        writeLine(process.stderr, JSON.stringify({ level: 'progress', message: redact(message) }));
        return;
      }
      writeLine(process.stderr, style.gray(redact(message)));
    },
    scope(name) {
      return createLogger(scope ? `${scope}:${name}` : name);
    },
  };
  return log;
}

export const logger = createLogger();

/**
 * Forward a Frida stdout line in verbose mode. The attestation marker is
 * consumed by the calling command and must not be printed again.
 */
export function forwardFridaLine(line: string): void {
  if (!isVerbose()) return;
  if (line.includes('[attest-session]')) return;
  const match = line.match(/^\[([\w.-]+)\]\s*(.*)$/);
  if (match) {
    logger.scope(match[1]).debug(match[2]);
    return;
  }
  if (line.trim()) logger.debug(line);
}
