import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../ui';
import { maskEmail } from '../utils/format';
import {
  mergeConfig,
  writePrivateFile,
  type ConfigFile,
  type SessionData,
} from './config-file';

export type { ConfigFile, SessionData } from './config-file';

let cache: SessionData | null = null;
let legacyPasswordWarned = false;
// Config lives next to the working directory by default, but a compiled binary
// (bin/ipusnas) can be run from anywhere — an env override keeps the session
// in a stable, predictable place when desired.
const configPath = path.resolve(process.env.IPUSNAS_CONFIG || path.join(process.cwd(), 'config.json'));
const log = logger.scope('config');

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
        password: configData.password || '',
        privatePem: configData.device_private_key || '',
        publicJwk,
        attestationToken: configData.attestation_token || '',
        attestationRefreshToken: configData.attestation_refresh_token || '',
        user: configData.user || undefined,
      };
      if (configData.password && !legacyPasswordWarned) {
        legacyPasswordWarned = true;
        logger.warn(
          'config.json contains a plaintext password. It will be removed on the next save; use IPUSNAS_PASSWORD for auto-login.',
        );
      }
      log.debug(`loaded device=${configData.device_id} email=${maskEmail(configData.email)}`);
      return cache;
    }
    log.debug('config file not found');
  } catch (error) {
    log.debug(`parse error: ${(error as Error).message}`);
  }
  return null;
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
