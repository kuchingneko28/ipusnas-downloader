import fs from 'node:fs';
import type { LoginData } from '../api/types';
import { logger } from '../ui';
import { maskEmail } from '../utils/format';
import { writePrivateFile } from '../utils/files';
import { getConfigFilePath } from '../utils/paths';
import type { JwkPublicKey } from './crypto';

/** In-memory session shape used by the API client and commands. */
export interface SessionData {
  deviceId: string;
  userToken?: string;
  email?: string;
  user?: LoginData;
  privatePem?: string;
  publicJwk?: JwkPublicKey;
  attestationToken?: string;
  attestationRefreshToken?: string;
}

/** On-disk session shape. Unknown settings written by older builds are preserved. */
export interface ConfigFile {
  device_id?: string;
  user_token?: string;
  email?: string;
  device_private_key?: string;
  device_public_key?: string;
  attestation_token?: string;
  attestation_refresh_token?: string;
  user?: LoginData;
}

const USER_SESSION_KEYS: readonly (keyof ConfigFile)[] = ['user_token', 'email', 'user'];

let cache: SessionData | null = null;

// Session lives in the project/config directory by default. `IPUSNAS_CONFIG`
// keeps it elsewhere when a compiled binary is run from a different folder.
const configPath = getConfigFilePath();
const log = logger.scope('session');

export function getConfigPath(): string {
  return configPath;
}

function backupCorruptConfig(): void {
  const backupPath = `${configPath}.corrupt-${Date.now()}`;
  try {
    fs.renameSync(configPath, backupPath);
    logger.warn(`Config file was not valid JSON. Moved it to ${backupPath}.`);
  } catch (error) {
    logger.warn(`Config file was not valid JSON and could not be backed up: ${(error as Error).message}`);
  }
}

function readConfigFile(): ConfigFile {
  if (!fs.existsSync(configPath)) return {};
  return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as ConfigFile;
}

function loadSession(): SessionData | null {
  try {
    if (fs.existsSync(configPath)) {
      log.debug(`loading from ${configPath}`);
      const configData = readConfigFile();
      let publicJwk: SessionData['publicJwk'];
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

/** Build the on-disk shape, stripping any legacy `password` field. */
function mergeConfig(existing: ConfigFile, session: SessionData): ConfigFile {
  const rest = { ...existing } as ConfigFile & { password?: string };
  delete rest.password;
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

export function saveSession(updatedSession: SessionData): void {
  let existing: ConfigFile = {};
  try {
    existing = readConfigFile();
  } catch {
    backupCorruptConfig();
  }
  log.debug(`saving to ${configPath}`);

  const merged = mergeConfig(existing, updatedSession);

  try {
    writePrivateFile(configPath, JSON.stringify(merged, null, 2));
  } catch (err: unknown) {
    // Persisting the session is the point of this call — a failed write must
    // surface or callers will report "Logged in!" / "Done." while the session
    // was never stored and the next run starts logged out.
    throw new Error(`Failed to save session to ${configPath}: ${(err as Error).message}`);
  }

  cache = updatedSession;
}

export function getSession(): SessionData | null {
  if (!cache) return loadSession();
  return cache;
}

/**
 * Remove the saved user session (token, email, profile) while keeping the
 * device PoP key and attestation, so `login` does not require Frida again.
 */
export function clearUserSession(): void {
  cache = null;
  if (!fs.existsSync(configPath)) return;

  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>;
    for (const key of USER_SESSION_KEYS) delete raw[key];
    writePrivateFile(configPath, JSON.stringify(raw, null, 2));
  } catch (error: unknown) {
    throw new Error(`Failed to clear the saved session: ${(error as Error).message}`);
  }
}
