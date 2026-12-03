import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { runCommand } from '../cli/run-command';
import { AppError } from '../ui/errors';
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

beforeEach(() => {
  process.exitCode = 0;
  startCapture();
  configureTerminal({
    mode: 'json',
    color: false,
    interactive: false,
    quiet: false,
    verbose: false,
  });
});

afterEach(() => {
  stopCapture();
  process.exitCode = 0;
  configureTerminal({
    mode: 'human',
    color: false,
    interactive: false,
    quiet: false,
    verbose: false,
  });
});

describe('runCommand json envelope', () => {
  it('prints a handler result once on stdout', async () => {
    await runCommand('Test', async () => ({ ok: true, count: 2 }));

    expect(JSON.parse(stdout)).toEqual({ ok: true, count: 2 });
    expect(stderr).toBe('');
    expect(process.exitCode).toBe(0);
  });

  it('prints an error result and sets exit code 1', async () => {
    await runCommand('Test', async () => {
      throw new AppError('boom', { hint: 'fix it' });
    });

    expect(JSON.parse(stdout)).toEqual({
      error: { message: 'boom', hint: 'fix it', code: 'APP_ERROR' },
    });
    expect(stderr).toContain('"level":"error"');
    expect(stderr).toContain('"level":"hint"');
    expect(process.exitCode).toBe(1);
  });

  it('does not print anything for a void result', async () => {
    await runCommand('Test', async () => undefined);
    expect(stdout).toBe('');
  });

  it('adds a friendly hint for known backend errors', async () => {
    await runCommand('Test', async () => {
      throw new Error('API error: Jumlah copy tidak tersedia (400)');
    });

    const payload = JSON.parse(stdout) as { error: { hint: string | null } };
    expect(payload.error.hint).toContain('No copies are available');
    expect(stderr).toContain('"level":"hint"');
    expect(process.exitCode).toBe(1);
  });
});
