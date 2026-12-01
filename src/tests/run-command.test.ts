import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { runCommand } from '../cli/commands/run';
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
    await runCommand('Test', false, async () => ({ ok: true, count: 2 }));

    expect(JSON.parse(stdout)).toEqual({ ok: true, count: 2 });
    expect(stderr).toBe('');
    expect(process.exitCode).toBe(0);
  });

  it('prints an error result and sets exit code 1', async () => {
    await runCommand('Test', false, async () => {
      throw new AppError('boom', { hint: 'fix it' });
    });

    expect(JSON.parse(stdout)).toEqual({
      error: { message: 'boom', hint: 'fix it' },
    });
    expect(stderr).toContain('"level":"error"');
    expect(stderr).toContain('"level":"hint"');
    expect(process.exitCode).toBe(1);
  });

  it('does not print anything for a void result', async () => {
    await runCommand('Test', false, async () => undefined);
    expect(stdout).toBe('');
  });
});
