import fs from 'node:fs';
import path from 'node:path';
import type { LoginData } from '../api/types';
import type { JwkPublicKey } from './crypto';
import { logger } from '../cli/ui';
import { maskEmail } from '../utils/format';

export interface SessionData {
  deviceId: string;
  userToken?: string;
  email?: string;
  password?: string;
  user?: LoginData;
  privatePem?: string;
  publicJwk?: JwkPublicKey;
  attestationToken?: string;
  attestationRefreshToken?: string;
}

interface ConfigFile {
  device_id?: string;
  user_token?: string;
  email?: string;
  password?: string;
  device_private_key?: string;
  device_public_key?: string;
  attestation_token?: string;
  attestation_refresh_token?: string;
  user?: LoginData;
}

let cache: SessionData | null = null;
// Config lives next to the working directory by default, but a compiled binary
// (bin/ipusnas) can be run from anywhere — an env override keeps the session
// in a stable, predictable place when desired.
const configPath = path.resolve(process.env.IPUSNAS_CONFIG || path.join(process.cwd(), 'config.json'));
const log = logger.scope('config');

export function getConfigPath(): string {
  return configPath;
}

function loadSession(): SessionData | null {
  try {
    if (fs.existsSync(configPath)) {
      log.debug(`loading from ${configPath}`);
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as ConfigFile;
      let publicJwk: JwkPublicKey | undefined;
      if (configData.device_public_key) {
        try {
          publicJwk = JSON.parse(configData.device_public_key);
        } catch {
          logger.warn(
            `Config file has a malformed device_public_key — the session will load without a PoP key. Re-run \`ipusnas register\`.`,
          );
        }
      }
      cache = {
        deviceId: configData.device_id || '',
        userToken: configData.user_token || '',
        email: configData.email || '',
        password: configData.password || '',
        privatePem: configData.device_private_key || '',
        publicJwk,
        attestationToken: configData.attestation_token || '',
        attestationRefreshToken: configData.attestation_refresh_token || '',
        user: configData.user || undefined,
      };
      log.debug(`loaded device=${configData.device_id} email=${maskEmail(configData.email)}`);
      return cache;
    }
    log.debug('config file not found');
  } catch (error) {
    log.debug(`parse error: ${(error as Error).message}`);
  }
  return null;
}

export function saveSession(updatedSession: SessionData) {
  cache = updatedSession;

  let existing: ConfigFile = {};
  try {
    if (fs.existsSync(configPath)) {
      existing = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    }
  } catch {
    logger.warn(
      `Could not read existing config at ${configPath} — it will be rewritten from the in-memory session, dropping any unread fields.`,
    );
  }
  log.debug(`saving to ${configPath}`);

  const merged: ConfigFile = {
    ...existing,
    device_id: updatedSession.deviceId,
    user_token: updatedSession.userToken,
    email: updatedSession.email,
    password: updatedSession.password,
    device_private_key: updatedSession.privatePem,
    device_public_key: updatedSession.publicJwk
      ? JSON.stringify(updatedSession.publicJwk)
      : existing.device_public_key,
    attestation_token: updatedSession.attestationToken,
    attestation_refresh_token: updatedSession.attestationRefreshToken,
    user: updatedSession.user,
  };

  try {
    fs.writeFileSync(configPath, JSON.stringify(merged, null, 2), 'utf-8');
  } catch (err: unknown) {
    // Persisting the session is the point of this call — a failed write must
    // surface or callers will report "Logged in!" / "Done." while the session
    // was never stored and the next run starts logged out.
    throw new Error(`Failed to save session to ${configPath}: ${(err as Error).message}`);
  }
}

export function getSession(): SessionData | null {
  if (!cache) return loadSession();
  return cache;
}
