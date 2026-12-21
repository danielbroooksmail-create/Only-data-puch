import crypto from 'crypto';
import type { EncryptedSecretPayload } from './types.ts';

/**
 * Credential Management Abstraction
 *
 * Encrypts integration secrets at rest using AES-256-GCM and hashes bearer/OAuth
 * tokens with SHA-256 so raw secrets are never persisted in plaintext.
 *
 * Production note: Set INTEGRATIONS_ENCRYPTION_KEY (32-byte hex or base64) in
 * your secret manager, and migrate IntegrationStateStore from JSON file storage
 * to a managed database (e.g., PostgreSQL / Cloud SQL) with KMS envelope encryption.
 */
const MISSING_KEY_ERROR =
  'INTEGRATIONS_ENCRYPTION_KEY is missing. Set a persistent 32-byte key (64 hexadecimal characters or 32-byte base64) in your environment before starting the server.';
const INVALID_KEY_ERROR =
  'INTEGRATIONS_ENCRYPTION_KEY is invalid. Expected a persistent 32-byte key encoded as 64 hexadecimal characters or 32-byte base64.';

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function parseEncryptionKey(raw: string | undefined): Buffer {
  const configured = typeof raw === 'string' ? raw.trim() : '';
  if (!configured) {
    throw new Error(MISSING_KEY_ERROR);
  }
  if (/^[0-9a-fA-F]{64}$/.test(configured)) {
    return Buffer.from(configured, 'hex');
  }
  if (STRICT_BASE64_RE.test(configured)) {
    const decoded = Buffer.from(configured, 'base64');
    if (decoded.length === 32) {
      return decoded;
    }
  }
  throw new Error(INVALID_KEY_ERROR);
}

export function isValidEncryptionKeyConfigured(): boolean {
  try {
    parseEncryptionKey(process.env.INTEGRATIONS_ENCRYPTION_KEY);
    return true;
  } catch {
    return false;
  }
}

export function assertEncryptionKeyReady(): void {
  parseEncryptionKey(process.env.INTEGRATIONS_ENCRYPTION_KEY);
}

function resolveEncryptionKey(): Buffer {
  return parseEncryptionKey(process.env.INTEGRATIONS_ENCRYPTION_KEY);
}

export function maskSecret(value: string): string {
  const clean = value.trim();
  if (clean.length <= 8) return '••••';
  return `${clean.slice(0, 6)}••••${clean.slice(-4)}`;
}

export function encryptSecret(plaintext: string): EncryptedSecretPayload {
  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
    mask: maskSecret(plaintext),
  };
}

export function decryptSecret(payload: EncryptedSecretPayload): string | null {
  try {
    const key = resolveEncryptionKey();
    const iv = Buffer.from(payload.iv, 'base64');
    const tag = Buffer.from(payload.tag, 'base64');
    const ciphertext = Buffer.from(payload.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function hashSecret(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateRandomToken(prefix: string, byteLength = 24): string {
  return `${prefix}${crypto.randomBytes(byteLength).toString('hex')}`;
}

export function safeCompareHex(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length === 0 || bufA.length !== bufB.length) {
      return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}
