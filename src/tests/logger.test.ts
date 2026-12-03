import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { forwardFridaLine, logger, redact } from '../ui/logger';
import { spinner, withSpinner } from '../ui/progress';
import { intro, outro } from '../ui';
import { configureTerminal } from '../ui/terminal';

let stdout = '';
let stderr = '';
const originalOut = process.stdout.write.bind(process.stdout);
const originalErr = process.stderr.write.bind(process.stderr);

function startCapture(): void {
  stdout = '';
  stderr = '';
  (process.stdout as unknown as { write: (chunk: string) => boolean }).write = (chunk) => {
    stdout += String(chunk);
    return true;
  };
  (process.stderr as unknown as { write: (chunk: string) => boolean }).write = (chunk) => {
    stderr += String(chunk);
    return true;
  };
}

function stopCapture(): void {
  (process.stdout as unknown as { write: typeof originalOut }).write = originalOut;
  (process.stderr as unknown as { write: typeof originalErr }).write = originalErr;
}

function reset(): void {
  configureTerminal({
    mode: 'human',
    color: false,
    interactive: false,
    quiet: false,
    verbose: false,
  });
}

beforeEach(() => {
  startCapture();
  reset();
});

afterEach(() => {
  stopCapture();
  reset();
});

describe('logger levels and streams', () => {
  it('writes all diagnostics to stderr, keeping stdout for data', () => {
    logger.info('hello');
    logger.success('ok');
    logger.step('step');
    logger.warn('careful');
    logger.error('boom');

    expect(stdout).toBe('');
    expect(stderr).toBe('• hello\n✔ ok\n◆ step\n▲ careful\n✖ boom\n');
  });

  it('hides debug output unless verbose is enabled', () => {
    logger.debug('hidden');
    expect(stderr).toBe('');

    configureTerminal({ verbose: true });
    logger.debug('shown');
    expect(stderr).toContain('· shown');
  });

  it('prefixes scoped loggers and nests scopes', () => {
    configureTerminal({ verbose: true });
    logger.scope('api').debug('request');
    logger.scope('api').scope('auth').debug('nested');
    expect(stderr).toContain('[api] request');
    expect(stderr).toContain('[api:auth] nested');
  });

  it('suppresses user-facing output in quiet mode but keeps warnings and errors', () => {
    configureTerminal({ quiet: true });
    logger.info('hidden');
    logger.success('hidden');
    logger.step('hidden');
    logger.kv('Key', 'value');
    logger.warn('visible warning');
    logger.error('visible error');

    expect(stdout).toBe('');
    expect(stderr).toContain('visible warning');
    expect(stderr).toContain('visible error');
  });

  it('always shows hints, even in quiet mode', () => {
    configureTerminal({ quiet: true });
    logger.hint('pass an argument');
    expect(stderr).toContain('→ pass an argument');
  });

  it('quiet mode overrides verbose debug output', () => {
    configureTerminal({ quiet: true, verbose: true });
    logger.debug('hidden');
    expect(stderr).toBe('');
  });

  it('uses ANSI colors in human mode when color is enabled', () => {
    configureTerminal({ mode: 'human', color: true, interactive: false, quiet: false, verbose: false });
    logger.success('ok');
    expect(stderr).toContain('\x1b[32m');
    expect(stderr).toContain('ok');
  });
});

describe('logger output modes', () => {
  it('uses stable labels in plain mode', () => {
    configureTerminal({ mode: 'plain' });
    logger.info('hello');
    logger.success('ok');
    logger.warn('careful');
    logger.error('boom');
    logger.hint('fix it');

    expect(stdout).toBe('');
    expect(stderr).toBe('info: hello\nok: ok\nwarn: careful\nerror: boom\nhint: fix it\n');
  });

  it('emits one JSON object per line in json mode and redacts secrets', () => {
    configureTerminal({ mode: 'json' });
    logger.info('Authorization: Bearer abc.def');
    logger.kv('Device', 'ok');
    logger.hint('retry');

    const records = stderr
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, string>);

    expect(records[0]).toEqual({ level: 'info', message: 'Authorization: Bearer [redacted]' });
    expect(records[1]).toEqual({ level: 'kv', label: 'Device', value: 'ok' });
    expect(records[2]).toEqual({ level: 'hint', message: 'retry' });
    expect(stdout).toBe('');
  });

  it('does not print the closing line in json mode', () => {
    configureTerminal({ mode: 'json' });
    outro('Done.');
    expect(stdout).toBe('');
    expect(stderr).toBe('');
  });

  it('does not print the closing line in plain mode', () => {
    configureTerminal({ mode: 'plain' });
    outro('Done.');
    expect(stdout).toBe('');
    expect(stderr).toBe('');
  });

  it('suppresses the intro banner in quiet mode', () => {
    configureTerminal({ mode: 'human', color: false, interactive: true, quiet: true, verbose: false });
    intro('Test');
    expect(stdout).toBe('');
    expect(stderr).toBe('');
  });

  it('redacts credentials in every log level', () => {
    configureTerminal({ verbose: true });
    logger.error('token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature');
    logger.debug('payload PP2.abcdef');
    logger.warn('{"password":"hunter2"}');
    expect(stderr).not.toContain('eyJ');
    expect(stderr).not.toContain('PP2.abcdef');
    expect(stderr).not.toContain('hunter2');
  });
});

describe('frida line forwarding', () => {
  it('forwards tagged lines only in verbose mode', () => {
    forwardFridaLine('[frida] hello');
    expect(stderr).toBe('');

    configureTerminal({ verbose: true });
    forwardFridaLine('[frida] hello');
    forwardFridaLine('[attest-session] {"access_token":"secret"}');
    forwardFridaLine('plain line');

    expect(stderr).toContain('· [frida] hello');
    expect(stderr).not.toContain('secret');
  });
});

describe('spinner and progress', () => {
  it('prints only a completion line in plain mode', () => {
    configureTerminal({ mode: 'plain' });
    const progress = spinner();
    progress.start('working');
    expect(stdout).toBe('');

    progress.stop('finished');
    expect(stdout).toBe('');
    expect(stderr).toBe('ok: finished\n');
  });

  it('throttles progress messages in plain mode', () => {
    configureTerminal({ mode: 'plain' });
    const progress = spinner();
    progress.start('working');
    progress.message('first update');
    progress.message('second update');

    expect(stderr).toContain('first update');
    expect(stderr).not.toContain('second update');
  });

  it('stays silent on error so the command envelope reports once', () => {
    configureTerminal({ mode: 'plain' });
    const progress = spinner();
    progress.start('working');
    progress.error('failed');
    expect(stdout).toBe('');
    expect(stderr).toBe('');
  });

  it('does not animate or print success in quiet human mode', () => {
    configureTerminal({ mode: 'human', color: false, interactive: true, quiet: true, verbose: false });
    const progress = spinner();
    progress.start('working');
    progress.stop('done');
    expect(stdout).toBe('');
    expect(stderr).toBe('');
  });

  it('runs tasks and reports success', async () => {
    configureTerminal({ mode: 'plain' });
    const result = await withSpinner('working', async () => 42, 'worked');
    expect(result).toBe(42);
    expect(stdout).toBe('');
    expect(stderr).toBe('ok: worked\n');
  });

  it('rethrows task failures without extra output', async () => {
    configureTerminal({ mode: 'plain' });
    await expect(
      withSpinner('working', async () => {
        throw new Error('nope');
      }),
    ).rejects.toThrow('nope');
    expect(stdout).toBe('');
    expect(stderr).toBe('');
  });
});

describe('redaction helper', () => {
  it('redacts bearer tokens, JWTs, PP2 payloads, and password fields', () => {
    expect(redact('Bearer abc.def-123')).toBe('Bearer [redacted]');
    expect(redact('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig')).toBe('[jwt]');
    expect(redact('PP2.abcdef')).toBe('PP2.[redacted]');
    expect(redact('{"password":"hunter2"}')).toBe('{"password":"[redacted]"}');
    expect(redact('--password=secret')).toBe('--password=[redacted]');
  });
});
