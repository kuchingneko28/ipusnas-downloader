import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writePrivateFile } from '../utils/files';

const tempDirs: string[] = [];

function tempDir(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ipusnas-session-'));
  tempDirs.push(directory);
  return directory;
}

// Point the session module at a temp file before it is imported. `--isolate`
// gives each test file its own process, so this never touches the real config.
const configFile = path.join(tempDir(), 'config.json');
process.env.IPUSNAS_CONFIG = configFile;
const { saveSession, clearUserSession } = await import('../core/session');

function readConfig(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(configFile, 'utf-8')) as Record<string, unknown>;
}

afterEach(() => {
  fs.rmSync(configFile, { force: true });
});

afterAll(() => {
  delete process.env.IPUSNAS_CONFIG;
  for (const directory of tempDirs.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('private file writes', () => {
  it('writes atomically and replaces existing content', () => {
    const file = path.join(tempDir(), 'config.json');

    writePrivateFile(file, '{"a":1}');
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"a":1}');
    if (process.platform !== 'win32') {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }

    writePrivateFile(file, '{"a":2}');
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"a":2}');
    expect(fs.readdirSync(path.dirname(file)).filter((entry) => entry.endsWith('.tmp'))).toEqual([]);
  });

  it('creates missing parent directories', () => {
    const file = path.join(tempDir(), 'nested', 'deeper', 'config.json');

    writePrivateFile(file, '{"ok":true}');
    expect(fs.existsSync(file)).toBe(true);
  });
});

describe('session persistence', () => {
  it('preserves settings and strips the legacy password field', () => {
    fs.writeFileSync(
      configFile,
      JSON.stringify({ outputDir: 'books', concurrency: 3, password: 'legacy-secret' }),
    );

    saveSession({ deviceId: 'device-1', userToken: 'token-1', email: 'test@example.com' });

    const written = readConfig();
    expect(written.device_id).toBe('device-1');
    expect(written.user_token).toBe('token-1');
    expect(written.outputDir).toBe('books');
    expect(written.concurrency).toBe(3);
    expect(written).not.toHaveProperty('password');
  });

  it('clears user credentials but keeps the device registration', () => {
    fs.writeFileSync(
      configFile,
      JSON.stringify({
        device_id: 'device-1',
        user_token: 'token-1',
        email: 'test@example.com',
        user: { id: 'user-1' },
        attestation_token: 'attest',
        outputDir: 'books',
        folder: true,
      }),
    );

    clearUserSession();

    const written = readConfig();
    expect(written).not.toHaveProperty('user_token');
    expect(written).not.toHaveProperty('email');
    expect(written).not.toHaveProperty('user');
    expect(written.device_id).toBe('device-1');
    expect(written.attestation_token).toBe('attest');
    expect(written.outputDir).toBe('books');
    expect(written.folder).toBe(true);
  });
});
