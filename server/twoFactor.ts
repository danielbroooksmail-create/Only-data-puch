import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { decryptSecret, encryptSecret } from '../src/integrations/credentials.ts';
import type { EncryptedSecretPayload } from '../src/integrations/types.ts';
import { SerializedWriteQueue, writeFileAtomicAsync } from './storage.ts';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < buffer.length; i += 1) {
    value = (value << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function decodeBase32(base32: string): Buffer {
  const cleaned = base32.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpAtCounter(secretBase32: string, counter: number): string {
  const key = decodeBase32(secretBase32);
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const otp = binary % 1_000_000;
  return String(otp).padStart(6, '0');
}

/**
 * Verifies a 6-digit RFC 6238 TOTP code within +/- windowSteps 30-second slices.
 * Returns the exact matched integer counter step on success (for replay tracking),
 * or null if malformed/invalid/expired.
 */
export function verifyTotpCodeWithCounter(
  secretBase32: string,
  code: string,
  windowSteps = 1,
  nowMs = Date.now()
): number | null {
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed)) return null;
  const currentCounter = Math.floor(nowMs / 1000 / 30);
  const candidateBuf = Buffer.from(trimmed, 'utf-8');
  let matchedCounter: number | null = null;
  // Evaluate all steps in window without early exit for consistent timing
  for (let offset = -windowSteps; offset <= windowSteps; offset += 1) {
    const stepCounter = currentCounter + offset;
    const expected = generateTotpAtCounter(secretBase32, stepCounter);
    const expectedBuf = Buffer.from(expected, 'utf-8');
    if (
      expectedBuf.length === candidateBuf.length &&
      crypto.timingSafeEqual(expectedBuf, candidateBuf) &&
      matchedCounter === null
    ) {
      matchedCounter = stepCounter;
    }
  }
  return matchedCounter;
}

export function isEncryptedSecretPayload(value: unknown): value is EncryptedSecretPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    v.alg === 'aes-256-gcm' &&
    typeof v.iv === 'string' &&
    typeof v.tag === 'string' &&
    typeof v.ciphertext === 'string'
  );
}

export function encryptTotpSecret(secretBase32: string): EncryptedSecretPayload {
  return encryptSecret(secretBase32);
}

export type DecryptedTotpResult =
  | { ok: true; secret: string; wasPlaintext: boolean }
  | { ok: false; reason: 'missing' | 'undecryptable' };

export function readDecryptedTotpSecret(stored: unknown): DecryptedTotpResult {
  if (!stored) {
    return { ok: false, reason: 'missing' };
  }
  if (typeof stored === 'string') {
    const clean = stored.trim();
    if (!clean) return { ok: false, reason: 'missing' };
    return { ok: true, secret: clean, wasPlaintext: true };
  }
  if (isEncryptedSecretPayload(stored)) {
    const decrypted = decryptSecret(stored);
    if (!decrypted || !decrypted.trim()) {
      return { ok: false, reason: 'undecryptable' };
    }
    return { ok: true, secret: decrypted.trim(), wasPlaintext: false };
  }
  return { ok: false, reason: 'undecryptable' };
}

/**
 * Concurrency-safe, disk-persisted TOTP replay guard.
 * Tracks the highest accepted RFC 6238 counter per user using an atomic
 * temp-file + fsync + rename write serialized through SerializedWriteQueue.
 * Two simultaneous verification requests presenting the same TOTP counter
 * are strictly serialized: exactly one succeeds and the second is rejected.
 */
export interface TwoFactorReplayGuard {
  readonly filePath: string;
  claimCounterAtomic(
    userId: string,
    counter: number
  ): Promise<{ accepted: boolean; lastCounter: number | null }>;
  getLastCounter(userId: string): Promise<number | null>;
  clearUser(userId: string): Promise<void>;
}

interface ReplayStoreFile {
  version: 1;
  counters: Record<string, number>;
}

export function createTwoFactorReplayGuard(dataDir: string): TwoFactorReplayGuard {
  const filePath = path.join(path.resolve(dataDir), 'totp-replay.json');
  const queue = new SerializedWriteQueue();
  const QUEUE_KEY = 'totp-replay-file';

  async function readDiskMap(): Promise<Record<string, number>> {
    try {
      const raw = await fsp.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ReplayStoreFile>;
      if (!parsed || typeof parsed.counters !== 'object' || !parsed.counters) {
        return {};
      }
      const clean: Record<string, number> = {};
      for (const [uid, val] of Object.entries(parsed.counters)) {
        if (typeof val === 'number' && Number.isInteger(val) && val >= 0) {
          clean[uid] = val;
        }
      }
      return clean;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return {};
      }
      throw err;
    }
  }

  async function writeDiskMap(counters: Record<string, number>): Promise<void> {
    const payload: ReplayStoreFile = { version: 1, counters };
    await writeFileAtomicAsync(filePath, JSON.stringify(payload, null, 2));
  }

  // Ensure parent directory exists lazily; never create empty files unless claimed
  function assertValidCounter(counter: number): void {
    if (!Number.isInteger(counter) || counter < 0) {
      throw new Error('Invalid TOTP counter value.');
    }
  }

  return {
    filePath,
    async claimCounterAtomic(userId: string, counter: number) {
      assertValidCounter(counter);
      return queue.enqueue(QUEUE_KEY, async () => {
        const counters = await readDiskMap();
        const prev = Object.prototype.hasOwnProperty.call(counters, userId)
          ? counters[userId]
          : null;
        if (prev !== null && counter <= prev) {
          return { accepted: false, lastCounter: prev };
        }
        counters[userId] = counter;
        if (!fs.existsSync(path.dirname(filePath))) {
          await fsp.mkdir(path.dirname(filePath), { recursive: true });
        }
        await writeDiskMap(counters);
        return { accepted: true, lastCounter: counter };
      });
    },
    async getLastCounter(userId: string) {
      return queue.enqueue(QUEUE_KEY, async () => {
        const counters = await readDiskMap();
        return Object.prototype.hasOwnProperty.call(counters, userId)
          ? counters[userId]
          : null;
      });
    },
    async clearUser(userId: string) {
      return queue.enqueue(QUEUE_KEY, async () => {
        const counters = await readDiskMap();
        if (!Object.prototype.hasOwnProperty.call(counters, userId)) {
          return;
        }
        delete counters[userId];
        await writeDiskMap(counters);
      });
    },
  };
}

export interface PendingLoginChallenge {
  tokenHash: string;
  userId: string;
  email: string;
  ip: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  maxAttempts: number;
  consuming: boolean;
}

export interface PendingLoginChallengeStore {
  create(input: {
    userId: string;
    email: string;
    ip: string;
    ttlMs?: number;
    maxAttempts?: number;
  }): { challengeToken: string; expiresInSeconds: number };
  get(challengeToken: string): PendingLoginChallenge | null;
  beginAttempt(challengeToken: string): PendingLoginChallenge | null;
  endAttempt(challengeToken: string, succeeded: boolean): void;
  recordFailedAttempt(challengeToken: string): { lockedOut: boolean; remainingAttempts: number };
  delete(challengeToken: string): void;
  deleteForUser(userId: string): void;
  cleanup(): void;
}

const DEFAULT_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_CHALLENGE_ATTEMPTS = 5;

function hashChallengeToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function createPendingLoginChallengeStore(): PendingLoginChallengeStore {
  const map = new Map<string, PendingLoginChallenge>();

  function cleanup(): void {
    const now = Date.now();
    for (const [k, entry] of map.entries()) {
      if (entry.expiresAt <= now) {
        map.delete(k);
      }
    }
  }

  return {
    create({ userId, email, ip, ttlMs = DEFAULT_CHALLENGE_TTL_MS, maxAttempts = DEFAULT_MAX_CHALLENGE_ATTEMPTS }) {
      cleanup();
      const challengeToken = crypto.randomBytes(32).toString('base64url');
      const tokenHash = hashChallengeToken(challengeToken);
      const now = Date.now();
      map.set(tokenHash, {
        tokenHash,
        userId,
        email,
        ip,
        createdAt: now,
        expiresAt: now + ttlMs,
        attempts: 0,
        maxAttempts,
        consuming: false,
      });
      return {
        challengeToken,
        expiresInSeconds: Math.max(1, Math.round(ttlMs / 1000)),
      };
    },
    get(challengeToken: string) {
      cleanup();
      if (!challengeToken || typeof challengeToken !== 'string') return null;
      const entry = map.get(hashChallengeToken(challengeToken));
      if (!entry || entry.expiresAt <= Date.now()) return null;
      return entry;
    },
    beginAttempt(challengeToken: string) {
      cleanup();
      if (!challengeToken || typeof challengeToken !== 'string') return null;
      const entry = map.get(hashChallengeToken(challengeToken));
      if (!entry || entry.expiresAt <= Date.now() || entry.consuming) return null;
      if (entry.attempts >= entry.maxAttempts) {
        map.delete(entry.tokenHash);
        return null;
      }
      entry.consuming = true;
      return entry;
    },
    endAttempt(challengeToken: string, succeeded: boolean) {
      const tokenHash = hashChallengeToken(challengeToken);
      const entry = map.get(tokenHash);
      if (!entry) return;
      if (succeeded) {
        map.delete(tokenHash);
      } else {
        entry.consuming = false;
      }
    },
    recordFailedAttempt(challengeToken: string) {
      const tokenHash = hashChallengeToken(challengeToken);
      const entry = map.get(tokenHash);
      if (!entry) return { lockedOut: true, remainingAttempts: 0 };
      entry.attempts += 1;
      entry.consuming = false;
      if (entry.attempts >= entry.maxAttempts) {
        map.delete(tokenHash);
        return { lockedOut: true, remainingAttempts: 0 };
      }
      return {
        lockedOut: false,
        remainingAttempts: Math.max(0, entry.maxAttempts - entry.attempts),
      };
    },
    delete(challengeToken: string) {
      if (!challengeToken || typeof challengeToken !== 'string') return;
      map.delete(hashChallengeToken(challengeToken));
    },
    deleteForUser(userId: string) {
      if (!userId || typeof userId !== 'string') return;
      for (const [k, entry] of map.entries()) {
        if (entry.userId === userId) {
          map.delete(k);
        }
      }
    },
    cleanup,
  };
}
