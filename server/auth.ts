import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import type { WorkspaceUser, WorkspaceUserRole } from '../src/types/management.ts';
import { writeFileAtomicSync } from './storage.ts';

export type AppRole = 'Admin' | 'Editor' | 'Viewer';

export const SESSION_COOKIE_NAME = 'ledgerops_session';
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface AuthSessionUser {
  id: string;
  email: string;
  name: string;
  role: AppRole;
}

export interface StoredSession {
  idHash: string;
  userId: string;
  email: string;
  name: string;
  role: AppRole;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

/**
 * Normalizes any workspace user role label to the enforced 3-tier RBAC role.
 * Defaults to least-privilege 'Viewer' for unrecognized values.
 */
export function normalizeAppRole(role?: WorkspaceUserRole | string): AppRole {
  switch (role) {
    case 'Admin':
    case 'Administrator':
    case 'Owner':
      return 'Admin';
    case 'Editor':
      return 'Editor';
    default:
      return 'Viewer';
  }
}

/**
 * Hashes a password with Node's built-in scrypt and a per-password 16-byte random salt.
 */
export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(plain, salt, 64);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

/**
 * Constant-time password verification against a stored scrypt hash.
 */
export function verifyPassword(plain: string, stored: string): boolean {
  if (!plain || !stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, saltHex, hashHex] = parts;
  if (!saltHex || !hashHex) return false;
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    if (salt.length < 8 || expected.length !== 64) return false;
    const actual = crypto.scryptSync(plain, salt, 64);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * Constant-time string comparison via SHA-256 digest (prevents length timing leaks).
 */
export function timingSafeEqualSecret(a: string, b: string): boolean {
  if (!a || !b) return false;
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  const pairs = cookieHeader.split(';');
  for (let i = 0; i < pairs.length; i += 1) {
    const pair = pairs[i];
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function getSessionTokenFromRequest(req: Request): string | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  return token && token.length >= 16 ? token : null;
}

function isRequestHttps(req: Request): boolean {
  if (req.secure) return true;
  return process.env.NODE_ENV === 'production';
}

export function setSessionCookie(
  req: Request,
  res: Response,
  token: string,
  maxAgeMs = DEFAULT_SESSION_TTL_MS
): void {
  const maxAgeSec = Math.max(0, Math.floor(maxAgeMs / 1000));
  const secure = isRequestHttps(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    // Plain HTTP localhost fallback so local dev/tests without TLS retain HttpOnly cookies cleanly.
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isRequestHttps(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (secure) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

/**
 * Verifies CSRF protection on cookie-authenticated mutating requests.
 * Accepts same-origin Origin matching Host / X-Forwarded-Host OR explicit X-Requested-With header.
 */
export function verifyCsrfProtection(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const xRequestedWith = req.headers['x-requested-with'];
  const origin = req.headers.origin;
  const trustedHostname = (req.hostname || '').trim().toLowerCase();
  const rawHostHeader = (typeof req.headers.host === 'string' ? req.headers.host : '')
    .trim()
    .toLowerCase();

  if (typeof origin === 'string' && origin.trim() && origin !== 'null') {
    try {
      const parsedOrigin = new URL(origin);
      const originHost = parsedOrigin.host.toLowerCase();
      const originHostname = parsedOrigin.hostname.toLowerCase();
      if (rawHostHeader && originHost === rawHostHeader) {
        return true;
      }
      // Behind a trusted reverse proxy, Express computes req.hostname via `trust proxy`.
      // Allow match against trusted hostname only when the Origin scheme matches req.secure/https.
      if (trustedHostname && originHostname === trustedHostname) {
        const isOriginHttps = parsedOrigin.protocol === 'https:';
        const isSameScheme = isOriginHttps === isRequestHttps(req);
        if (isSameScheme && (!rawHostHeader.includes(':') || rawHostHeader !== trustedHostname)) {
          return true;
        }
      }
      // Cross-origin Origin header must be rejected even if custom header is attempted.
      return false;
    } catch {
      return false;
    }
  }

  if (typeof xRequestedWith === 'string' && xRequestedWith.trim().length > 0) {
    return true;
  }

  return false;
}

export interface SessionStore {
  readonly filePath: string;
  createSession(
    user: AuthSessionUser,
    options?: { replaceToken?: string | null; ttlMs?: number; now?: number }
  ): { token: string; session: StoredSession };
  getSession(
    token: string | null | undefined,
    options?: { now?: number; touch?: boolean }
  ): StoredSession | null;
  revokeSession(token: string | null | undefined): boolean;
  revokeAllSessionsForUser(userId: string): number;
  pruneExpired(now?: number): number;
  countActive(now?: number): number;
  syncUserSessionMetadata(user: Pick<WorkspaceUser, 'id' | 'name' | 'surname' | 'email' | 'role' | 'enabled' | 'status'>): void;
}

export function createSessionStore(
  dataDir: string,
  options?: { persist?: boolean; ttlMs?: number }
): SessionStore {
  const resolvedDir = path.resolve(dataDir);
  const filePath = path.join(resolvedDir, 'sessions.json');
  const persist = options?.persist !== false;
  const defaultTtlMs = options?.ttlMs ?? DEFAULT_SESSION_TTL_MS;

  let sessions = new Map<string, StoredSession>();

  function loadFromDisk(): void {
    if (!persist) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      const loaded = new Map<string, StoredSession>();
      for (const item of parsed) {
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as StoredSession).idHash === 'string' &&
          typeof (item as StoredSession).userId === 'string' &&
          typeof (item as StoredSession).expiresAt === 'number' &&
          (item as StoredSession).expiresAt > now
        ) {
          loaded.set((item as StoredSession).idHash, item as StoredSession);
        }
      }
      sessions = loaded;
    } catch (err) {
      console.error('Failed loading sessions store:', err);
    }
  }

  function flushToDisk(): void {
    if (!persist) return;
    const list = Array.from(sessions.values());
    writeFileAtomicSync(filePath, JSON.stringify(list, null, 2));
  }

  loadFromDisk();

  function pruneExpired(now = Date.now()): number {
    let removed = 0;
    for (const [idHash, s] of sessions) {
      if (s.expiresAt <= now) {
        sessions.delete(idHash);
        removed += 1;
      }
    }
    if (removed > 0) flushToDisk();
    return removed;
  }

  function createSession(
    user: AuthSessionUser,
    opts?: { replaceToken?: string | null; ttlMs?: number; now?: number }
  ): { token: string; session: StoredSession } {
    const now = opts?.now ?? Date.now();
    // Session fixation protection: always delete any prior session token and mint a fresh 256-bit ID.
    if (opts?.replaceToken) {
      sessions.delete(hashSessionToken(opts.replaceToken));
    }
    pruneExpired(now);
    const token = crypto.randomBytes(32).toString('base64url');
    const idHash = hashSessionToken(token);
    const session: StoredSession = {
      idHash,
      userId: user.id,
      email: user.email,
      name: user.name,
      role: normalizeAppRole(user.role),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + (opts?.ttlMs ?? defaultTtlMs),
    };
    sessions.set(idHash, session);
    flushToDisk();
    return { token, session };
  }

  function getSession(
    token: string | null | undefined,
    opts?: { now?: number; touch?: boolean }
  ): StoredSession | null {
    if (!token) return null;
    const idHash = hashSessionToken(token);
    const session = sessions.get(idHash);
    if (!session) return null;
    const now = opts?.now ?? Date.now();
    if (session.expiresAt <= now) {
      sessions.delete(idHash);
      flushToDisk();
      return null;
    }
    if (opts?.touch) {
      // Only flush lastSeenAt if more than 5 minutes have elapsed to avoid excessive disk writes.
      if (now - session.lastSeenAt > 5 * 60 * 1000) {
        session.lastSeenAt = now;
        flushToDisk();
      }
    }
    return session;
  }

  function revokeSession(token: string | null | undefined): boolean {
    if (!token) return false;
    const existed = sessions.delete(hashSessionToken(token));
    if (existed) flushToDisk();
    return existed;
  }

  function revokeAllSessionsForUser(userId: string): number {
    let removed = 0;
    for (const [idHash, s] of sessions) {
      if (s.userId === userId) {
        sessions.delete(idHash);
        removed += 1;
      }
    }
    if (removed > 0) flushToDisk();
    return removed;
  }

  function countActive(now = Date.now()): number {
    let count = 0;
    for (const s of sessions.values()) {
      if (s.expiresAt > now) count += 1;
    }
    return count;
  }

  function syncUserSessionMetadata(
    user: Pick<WorkspaceUser, 'id' | 'name' | 'surname' | 'email' | 'role' | 'enabled' | 'status'>
  ): void {
    const isDisabled = !user.enabled || user.status === 'Disabled' || user.status === 'Suspended';
    if (isDisabled) {
      revokeAllSessionsForUser(user.id);
      return;
    }
    const nextRole = normalizeAppRole(user.role);
    const nextName = [user.name, user.surname].filter(Boolean).join(' ').trim() || user.email;
    let changed = false;
    for (const s of sessions.values()) {
      if (s.userId === user.id) {
        if (s.role !== nextRole || s.email !== user.email || s.name !== nextName) {
          s.role = nextRole;
          s.email = user.email;
          s.name = nextName;
          changed = true;
        }
      }
    }
    if (changed) flushToDisk();
  }

  return {
    filePath,
    createSession,
    getSession,
    revokeSession,
    revokeAllSessionsForUser,
    pruneExpired,
    countActive,
    syncUserSessionMetadata,
  };
}
