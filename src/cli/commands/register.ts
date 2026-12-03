import type { CAC } from 'cac';
import { randomUUID } from 'node:crypto';
import { chmodSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { attestDevice, isJwtExpired } from '../../api/auth';
import { BASE_URL } from '../../api/constants';
import { waitForAttestationSession } from '../../core/attestation-session';
import { getSession, saveSession } from '../../core/session';
import { TMP_DIR, ensureTmpDir } from '../../utils/paths';
import { generateP256KeyPair } from '../../core/crypto';
import { spawnFrida, stopFrida, type FridaSession } from '../../core/frida';
import { forwardFridaLine, logger, spinner, withSpinner, isVerbose } from '../../ui';
import { runCommand } from '../run-command';

const PRIVATE_KEY_HEADER = /-----BEGIN [^-]+-----|-----END [^-]+-----/g;

function pemBodyToBase64(pem: string): string {
  return pem.replace(PRIVATE_KEY_HEADER, '').replace(/\s+/g, '');
}

/**
 * Spawn the Play-signed app under Frida, swap its Android Keystore PoP key for
 * a CLI-generated P-256 key, and let the app run its normal Play Integrity
 * attestation. The server returns a token bound to the CLI key, saved here.
 *
 * No patched APK, TriggerAttestActivity, or manual borrow/read step is needed.
 */
async function registerWithKeySwap(timeoutMs: number): Promise<void> {
  const { privatePem, publicJwk } = generateP256KeyPair();
  ensureTmpDir();
  const paramsPath = path.join(TMP_DIR, `ipusnas-attest-${randomUUID()}.js`);
  writeFileSync(
    paramsPath,
    `globalThis.IPUSNAS_PARAMS = ${JSON.stringify({
      privateKeyDerB64: pemBodyToBase64(privatePem),
      publicJwk: JSON.stringify(publicJwk),
      timeoutMs,
      baseUrl: `${BASE_URL}/trust/`,
    })};\n`,
    { encoding: 'utf-8', mode: 0o600 },
  );
  if (process.platform !== 'win32') chmodSync(paramsPath, 0o600);

  let session: FridaSession;
  try {
    session = await spawnFrida([paramsPath, 'ipusnas-unpin.js', 'attest-sign.js'], {
      verbose: isVerbose(),
    });
  } catch (error) {
    unlinkSync(paramsPath);
    throw error;
  }

  try {
    const attestation = await withSpinner(
      'Spawning the app and attesting with the CLI PoP key...',
      () =>
        waitForAttestationSession(session.stdout, {
          timeoutMs,
          description: 'an attestation token',
          onLine: forwardFridaLine,
        }),
      'Attestation captured',
    );

    const current = getSession() || { deviceId: '' };
    saveSession({
      ...current,
      privatePem,
      publicJwk,
      attestationToken: attestation.access_token,
      attestationRefreshToken: attestation.refresh_token,
      deviceId: attestation.device_id || current.deviceId,
    });
    logger.success(`PoP key registered (Device: ${attestation.device_id || current.deviceId})`);
  } catch (error: unknown) {
    const stderr = await session.stderrText.catch(() => '');
    const detail = stderr.trim() ? `\n${stderr.trim()}` : '';
    throw new Error(`${(error as Error).message}${detail}`);
  } finally {
    await stopFrida(session);
    try {
      unlinkSync(paramsPath);
    } catch {
      /* best-effort cleanup */
    }
  }
}

interface RegisterOptions {
  force?: boolean;
  timeout?: string;
}

export interface RegisterResult {
  deviceId: string;
  status: 'already-registered' | 'refreshed' | 'registered';
}

async function registerCommand(options: RegisterOptions): Promise<RegisterResult> {
  const existing = getSession();
  if (
    !options.force &&
    existing?.privatePem &&
    existing.attestationToken &&
    !isJwtExpired(existing.attestationToken)
  ) {
    logger.success(`Already registered (Device: ${existing.deviceId})`);
    return { deviceId: existing.deviceId, status: 'already-registered' };
  }

  if (!options.force && existing?.privatePem && existing.attestationRefreshToken) {
    const refreshSpinner = spinner();
    refreshSpinner.start('Refreshing expired attestation...');
    try {
      await attestDevice();
      const deviceId = getSession()?.deviceId || '';
      refreshSpinner.stop(`Registration refreshed (Device: ${deviceId})`);
      return { deviceId, status: 'refreshed' };
    } catch (error: unknown) {
      refreshSpinner.stop();
      logger.warn(`Attestation refresh failed: ${(error as Error).message}`);
      logger.info('Re-registering with Frida...');
    }
  }

  const seconds = Number(options.timeout);
  if (options.timeout !== undefined && (!Number.isFinite(seconds) || seconds <= 0)) {
    logger.warn(`Invalid --timeout "${options.timeout}", using 60s.`);
  }
  const timeoutMs = (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000;
  await registerWithKeySwap(timeoutMs);
  return { deviceId: getSession()?.deviceId || '', status: 'registered' };
}

export function register(cli: CAC): void {
  cli
    .command('register', 'Register a PoP device key via Frida')
    .option('--timeout <seconds>', 'Frida attestation timeout', { default: '60' })
    .option('--force', 'Force re-registration even if already registered')
    .example('ipusnas register --force')
    .action(async (options: RegisterOptions) => {
      await runCommand('Register', () => registerCommand(options));
    });
}
