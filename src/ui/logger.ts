/**
 * Leveled, scoped logger with secret redaction.
 *
 * User-facing output goes to stdout; warnings, errors, and debug output go to
 * stderr so command results can still be piped. In JSON mode every line is a
 * single JSON object, which keeps logs parseable without corrupting stdout.
 */

import { getTerminal, isVerbose, style, writeLine } from './terminal';

export type LogLevel = 'debug' | 'info' | 'success' | 'warn' | 'error' | 'step';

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

const SYMBOLS: Record<LogLevel, string> = {
  debug: '·',
  info: '•',
  success: '✔',
  warn: '▲',
  error: '✖',
  step: '◆',
};

const PLAIN_LABELS: Record<LogLevel, string> = {
  debug: 'debug',
  info: 'info',
  success: 'ok',
  warn: 'warn',
  error: 'error',
  step: 'step',
};

const COLORS: Record<LogLevel, (text: string) => string> = {
  debug: style.gray,
  info: style.blue,
  success: style.green,
  warn: style.yellow,
  error: style.red,
  step: style.cyan,
};

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  success(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  step(message: string): void;
  /** Aligned label/value line, used by `doctor`. */
  kv(label: string, value: string): void;
  /** Actionable follow-up to an error. Always shown, even with --quiet. */
  hint(message: string): void;
  /** In-place progress detail (stderr, no level prefix). */
  progress(message: string): void;
  /** Namespaced logger, e.g. `logger.scope('api').debug(...)`. */
  scope(name: string): Logger;
}

function writeJson(level: LogLevel, message: string, scope?: string): void {
  const record: Record<string, string> = { level, message };
  if (scope) record.scope = scope;
  writeLine(process.stderr, JSON.stringify(record));
}

function write(
  level: LogLevel,
  message: string,
  scope: string | undefined,
  stream: NodeJS.WriteStream,
): void {
  const terminal = getTerminal();
  if (terminal.mode === 'json') {
    writeJson(level, redact(message), scope);
    return;
  }

  const clean = redact(message);
  const indented = clean.replace(/\n/g, '\n  ');
  let line: string;
  if (terminal.mode === 'plain') {
    const tag = scope ? ` [${scope}]` : '';
    line = `${PLAIN_LABELS[level]}:${tag} ${indented}`;
  } else {
    const tag = scope ? ` ${style.dim(`[${scope}]`)}` : '';
    const body = level === 'debug' ? style.gray(clean) : clean;
    line = `${COLORS[level](SYMBOLS[level])}${tag} ${body.replace(/\n/g, '\n  ')}`;
  }
  writeLine(stream, line);
}

function createLogger(scope?: string): Logger {
  const log: Logger = {
    debug(message) {
      if (!isVerbose() || getTerminal().quiet) return;
      write('debug', message, scope, process.stderr);
    },
    info(message) {
      if (getTerminal().quiet) return;
      write('info', message, scope, process.stdout);
    },
    success(message) {
      if (getTerminal().quiet) return;
      write('success', message, scope, process.stdout);
    },
    warn(message) {
      write('warn', message, scope, process.stderr);
    },
    error(message) {
      write('error', message, scope, process.stderr);
    },
    step(message) {
      if (getTerminal().quiet) return;
      write('step', message, scope, process.stdout);
    },
    kv(label, value) {
      if (getTerminal().quiet) return;
      if (getTerminal().mode === 'json') {
        writeLine(
          process.stderr,
          JSON.stringify({ level: 'kv', label, value: redact(value) }),
        );
        return;
      }
      const terminal = getTerminal();
      const left = terminal.mode === 'plain' ? `${label}:` : style.dim(label.padEnd(20));
      writeLine(process.stdout, `${left} ${redact(value)}`);
    },
    hint(message) {
      if (getTerminal().mode === 'json') {
        writeLine(process.stderr, JSON.stringify({ level: 'hint', message: redact(message) }));
        return;
      }
      const prefix = getTerminal().mode === 'plain' ? 'hint:' : style.dim('→');
      writeLine(process.stderr, `${prefix} ${redact(message)}`);
    },
    progress(message) {
      if (getTerminal().quiet) return;
      if (getTerminal().mode === 'json') {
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
  if (match) logger.scope(match[1]).debug(match[2]);
}
