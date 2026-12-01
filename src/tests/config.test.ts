import { afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeConfig, writePrivateFile, type ConfigFile, type SessionData } from '../core/config-file';

const tempDirs: string[] = [];

function tempDir(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ipusnas-config-'));
  tempDirs.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('config writes', () => {
  it('writes private files atomically and replaces existing content', () => {
    const directory = tempDir();
    const file = path.join(directory, 'config.json');

    writePrivateFile(file, '{"a":1}');
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"a":1}');
    if (process.platform !== 'win32') {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }

    writePrivateFile(file, '{"a":2}');
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"a":2}');
    expect(fs.readdirSync(directory).filter((entry) => entry.endsWith('.tmp'))).toEqual([]);
  });

  it('creates missing parent directories', () => {
    const directory = tempDir();
    const file = path.join(directory, 'nested', 'deeper', 'config.json');

    writePrivateFile(file, '{"ok":true}');
    expect(fs.existsSync(file)).toBe(true);
  });
});

describe('config merge', () => {
  it('preserves unknown fields but never writes the legacy password', () => {
    const existing = {
      device_id: 'old-device',
      password: 'legacy-secret',
      custom_field: 'keep-me',
    } as ConfigFile & { custom_field: string };

    const session: SessionData = {
      deviceId: 'new-device',
      userToken: 'user-token',
      email: 'test@example.com',
      password: 'legacy-secret',
    };

    const merged = mergeConfig(existing, session);
    expect(merged.device_id).toBe('new-device');
    expect(merged.user_token).toBe('user-token');
    expect(merged).not.toHaveProperty('password');
    expect((merged as ConfigFile & { custom_field?: string }).custom_field).toBe('keep-me');
  });
});
