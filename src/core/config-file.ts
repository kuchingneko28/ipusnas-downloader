import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LoginData } from '../api/types';
import type { JwkPublicKey } from './crypto';

export interface SessionData {
  deviceId: string;
  userToken?: string;
  email?: string;
  /** Legacy plaintext password. Read for compatibility, never written back. */
  password?: string;
  user?: LoginData;
  privatePem?: string;
  publicJwk?: JwkPublicKey;
  attestationToken?: string;
  attestationRefreshToken?: string;
}

export interface ConfigFile {
  device_id?: string;
  user_token?: string;
  email?: string;
  /** Legacy field; removed on the next save. */
  password?: string;
  device_private_key?: string;
  device_public_key?: string;
  attestation_token?: string;
  attestation_refresh_token?: string;
  user?: LoginData;
}

/** Write a private file atomically: temp file in the same directory, then rename. */
export function writePrivateFile(filePath: string, contents: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, contents, { encoding: 'utf-8', mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(tempPath, 0o600);

    try {
      fs.renameSync(tempPath, filePath);
    } catch (error) {
      // Windows cannot always replace an existing file with rename().
      if (process.platform !== 'win32') throw error;
      fs.rmSync(filePath, { force: true });
      fs.renameSync(tempPath, filePath);
    }

    if (process.platform !== 'win32') fs.chmodSync(filePath, 0o600);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}

/** Build the on-disk shape. `password` is intentionally never carried over. */
export function mergeConfig(existing: ConfigFile, session: SessionData): ConfigFile {
  const { password: _legacyPassword, ...rest } = existing;
  return {
    ...rest,
    device_id: session.deviceId,
    user_token: session.userToken,
    email: session.email,
    device_private_key: session.privatePem,
    device_public_key: session.publicJwk ? JSON.stringify(session.publicJwk) : existing.device_public_key,
    attestation_token: session.attestationToken,
    attestation_refresh_token: session.attestationRefreshToken,
    user: session.user,
  };
}
