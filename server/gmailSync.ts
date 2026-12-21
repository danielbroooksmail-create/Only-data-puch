import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  decryptSecret,
  encryptSecret,
  isValidEncryptionKeyConfigured,
  maskSecret,
} from '../src/integrations/credentials.ts';
import type { EncryptedSecretPayload } from '../src/integrations/types.ts';
import { SerializedWriteQueue, writeFileAtomicSync } from './storage.ts';

export const GMAIL_MIN_TOKEN_LENGTH = 24;
export const GMAIL_SYNC_BUNDLE_VERSION = '2.1';

export type GmailAccountStatus =
  | 'Connected'
  | 'Not verified'
  | 'Verification pending'
  | 'Authentication failed'
  | 'Network error'
  | 'Deployment error'
  | 'Disabled';

export type GmailAccountType = 'free_gmail' | 'workspace';

export const DEFAULT_FREE_GMAIL_DAILY_LIMIT = 90;
export const DEFAULT_WORKSPACE_DAILY_LIMIT = 1500;
export const MAX_CONFIGURED_DAILY_LIMIT = 2000;

export interface QuotaReservationRecord {
  id: string;
  campaignId?: string;
  reservedCount: number;
  sentReconciled: number;
  status: 'RESERVED' | 'UNCERTAIN' | 'RELEASED' | 'COMPLETED';
  createdAt: string;
  updatedAt: string;
  staleUncertain?: boolean;
  needsReconciliation?: boolean;
}

export const QUOTA_STALE_AFTER_MS = 6 * 60 * 60 * 1000;
const MAX_QUOTA_RESERVATIONS = 200;

export interface GmailAccountRecord {
  id: string;
  name?: string;
  email: string;
  group: string;
  profile: string;
  accountType?: GmailAccountType;
  dailyLimit?: number;
  sentToday?: number;
  sentTodayDate?: string;
  quotaReservations?: QuotaReservationRecord[];
  assignedUserIds?: string[];
  url: string;
  encryptedToken: EncryptedSecretPayload;
  enabled: boolean;
  status: GmailAccountStatus;
  verifiedEmail?: string;
  lastVerifiedAt?: string;
  lastError?: string;
  lastQuota?: number | null;
  lastQuotaUpdatedAt?: string;
  lastQuotaIsReliable?: boolean;
  sheetUrl?: string;
  sheetName?: string;
  activeTriggers?: number | null;
  scriptVersion?: string;
  createdAt: string;
  updatedAt: string;
  configRevision: number;
}

export interface GmailAccountPublic {
  id: string;
  name: string;
  email: string;
  group: string;
  profile: string;
  accountType: GmailAccountType;
  dailyLimit: number;
  sentToday: number;
  effectiveRemaining: number | null;
  assignedUserIds: string[];
  url: string;
  secretMask: string;
  hasToken: boolean;
  enabled: boolean;
  status: GmailAccountStatus;
  verifiedEmail?: string;
  lastVerifiedAt?: string;
  lastError?: string;
  lastQuota?: number | null;
  lastQuotaIsReliable: boolean;
  sheetUrl?: string;
  sheetName?: string;
  activeTriggers?: number | null;
  scriptVersion?: string;
  createdAt: string;
  updatedAt: string;
  configRevision: number;
}

/**
 * Employee-safe account view: exposes ONLY account name, email, and safe operational status.
 * Never includes Web App URL, secret mask, token state, or internal sheet URLs.
 */
export interface GmailAccountEmployeeSafe {
  id: string;
  name: string;
  email: string;
  enabled: boolean;
  status: GmailAccountStatus;
  accountType: GmailAccountType;
  dailyLimit: number;
  sentToday: number;
  lastQuota: number | null;
  effectiveRemaining: number | null;
}

export interface GmailSyncBundleAccount {
  email: string;
  group?: string;
  profile?: string;
  url: string;
  token: string;
  enabled?: boolean;
  sheetUrl?: string;
  sheetName?: string;
}

export interface GmailSyncBundle {
  format: 'ledgerops-gmail-sync-bundle';
  version: string;
  exportedAt: string;
  containsSecrets: true;
  warning: string;
  accounts: GmailSyncBundleAccount[];
}

const APPS_SCRIPT_EXEC_PATH_RE =
  /^(?:\/a\/macros\/[A-Za-z0-9.-]+)?\/macros\/s\/[A-Za-z0-9_-]{10,}\/exec$/;
const SIMPLE_EMAIL_RE = /^[^\s@<>(),;:"'[\]\\]+@[^\s@<>(),;:"'[\]\\]+\.[^\s@<>(),;:"'[\]\\]{2,}$/;

export function normalizeGmailEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function isValidGmailEmail(raw: unknown): boolean {
  const email = normalizeGmailEmail(raw);
  if (!email || email.length > 254) return false;
  return SIMPLE_EMAIL_RE.test(email);
}

/**
 * Strictly validates a deployed Google Apps Script Web App URL.
 * Requires HTTPS on script.google.com, a real /macros/s/<id>/exec deployment path,
 * and rejects userinfo, query parameters, or fragments.
 */
export function validateAppsScriptUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Apps Script Web App URL is required.');
  }
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Apps Script Web App URL format.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Web App URL must use https://.');
  }
  if (parsed.hostname.toLowerCase() !== 'script.google.com') {
    throw new Error('Web App URL must use host script.google.com.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Web App URL must not contain credentials.');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Web App URL must not contain query parameters or fragments.');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new Error('Web App URL must use the standard HTTPS port.');
  }
  if (!APPS_SCRIPT_EXEC_PATH_RE.test(parsed.pathname)) {
    throw new Error(
      'Web App URL must end with /macros/s/<deploymentId>/exec (copy the Web App deployment URL, not the editor URL).'
    );
  }
  return `https://script.google.com${parsed.pathname}`;
}

export function validateAppsScriptToken(rawToken: unknown): string {
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!token || token.length < GMAIL_MIN_TOKEN_LENGTH) {
    throw new Error(`SECRET_TOKEN must be at least ${GMAIL_MIN_TOKEN_LENGTH} characters.`);
  }
  if (/\s/.test(token)) {
    throw new Error('SECRET_TOKEN must not contain whitespace.');
  }
  return token;
}

export function isEncryptionKeyConfigured(): boolean {
  return isValidEncryptionKeyConfigured();
}

/**
 * Redacts raw secret values and long hex signatures from error strings before storing or returning.
 */
export function redactSensitiveText(message: string, secrets: string[] = []): string {
  let clean = String(message || '').slice(0, 500);
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      clean = clean.split(secret).join('[REDACTED]');
    }
  }
  clean = clean.replace(/\b[0-9a-f]{40,}\b/gi, '[REDACTED_HEX]');
  return clean;
}

export function buildSignedAppsScriptEnvelope(
  token: string,
  action: string,
  payload: Record<string, unknown>,
  options?: { clientRequestId?: string }
): {
  action: string;
  ts: string;
  nonce: string;
  payloadJson: string;
  sig: string;
} {
  const safePayload: Record<string, unknown> =
    payload && typeof payload === 'object' ? { ...payload } : {};
  if (options?.clientRequestId && !safePayload.clientRequestId) {
    safePayload.clientRequestId = options.clientRequestId;
  }
  const ts = String(Date.now());
  const nonce = crypto.randomBytes(18).toString('hex');
  const payloadJson = JSON.stringify(safePayload);
  const bodyHash = crypto.createHash('sha256').update(payloadJson, 'utf8').digest('hex');
  const canonical = `${action}\n${ts}\n${nonce}\n${bodyHash}`;
  const sig = crypto.createHmac('sha256', token).update(canonical, 'utf8').digest('hex');
  return { action, ts, nonce, payloadJson, sig };
}

export function classifyAppsScriptError(
  err: unknown,
  options?: { token?: string; rawCode?: string }
): { status: GmailAccountStatus; message: string; code: string } {
  const rawMessage = err instanceof Error ? err.message : String(err || 'Request failed.');
  const safeMessage = redactSensitiveText(rawMessage, options?.token ? [options.token] : []);
  const lower = safeMessage.toLowerCase();
  const code = String(options?.rawCode || '').toUpperCase();

  if (
    code === 'UNAUTHORIZED' ||
    code === 'AUTH_FAILED' ||
    code === 'INVALID_SIGNATURE' ||
    code === 'REPLAY_DETECTED' ||
    code === 'TOKEN_TOO_SHORT' ||
    code === 'RATE_LIMITED' ||
    lower.includes('unauthorized') ||
    lower.includes('invalid signature') ||
    lower.includes('secret_token') ||
    lower.includes('replay') ||
    lower.includes('clock skew') ||
    lower.includes('timestamp')
  ) {
    return { status: 'Authentication failed', message: safeMessage, code: code || 'AUTH_FAILED' };
  }

  if (
    code === 'ACCOUNT_MISMATCH' ||
    code === 'NON_JSON_RESPONSE' ||
    lower.includes('non-json') ||
    lower.includes('execute as: me') ||
    lower.includes('who has access') ||
    lower.includes('html') ||
    lower.includes('does not match') ||
    lower.includes('deployment') ||
    lower.includes('/macros/s/')
  ) {
    return { status: 'Deployment error', message: safeMessage, code: code || 'DEPLOYMENT_ERROR' };
  }

  if (
    code === 'TIMEOUT' ||
    code === 'LOCK_TIMEOUT' ||
    lower.includes('timed out') ||
    lower.includes('abort') ||
    lower.includes('network') ||
    lower.includes('fetch failed') ||
    lower.includes('econn') ||
    lower.includes('enotfound')
  ) {
    return { status: 'Network error', message: safeMessage, code: code || 'NETWORK_ERROR' };
  }

  return { status: 'Deployment error', message: safeMessage, code: code || 'UPSTREAM_ERROR' };
}

export async function callAppsScriptEndpoint(
  rawUrl: unknown,
  rawToken: unknown,
  action: string,
  payload: Record<string, unknown> = {},
  options?: { timeoutMs?: number; clientRequestId?: string; expectedEmail?: string }
): Promise<Record<string, unknown>> {
  const url = validateAppsScriptUrl(rawUrl);
  const token = validateAppsScriptToken(rawToken);
  const timeoutMs = Math.min(Math.max(Number(options?.timeoutMs) || 30000, 1000), 60000);
  const envelope = buildSignedAppsScriptEnvelope(token, action, payload, {
    clientRequestId: options?.clientRequestId,
  });

  const ALLOWED_APPS_SCRIPT_REDIRECT_HOSTS = new Set([
    'script.google.com',
    'script.googleusercontent.com',
  ]);
  const MAX_REDIRECT_HOPS = 3;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let currentUrl = url;
    let currentMethod: 'POST' | 'GET' = 'POST';
    let currentBody: string | undefined = JSON.stringify(envelope);
    let upstream: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      const res = await fetch(currentUrl, {
        method: currentMethod,
        headers:
          currentMethod === 'POST'
            ? { 'Content-Type': 'text/plain;charset=utf-8' }
            : undefined,
        body: currentMethod === 'POST' ? currentBody : undefined,
        redirect: 'manual',
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          upstream = res;
          break;
        }
        if (hop === MAX_REDIRECT_HOPS) {
          const err = new Error('Apps Script exceeded maximum allowed redirects.') as Error & {
            code?: string;
          };
          err.code = 'INVALID_URL';
          throw err;
        }
        let nextParsed: URL;
        try {
          nextParsed = new URL(location, currentUrl);
        } catch {
          const err = new Error('Apps Script returned an invalid redirect URL.') as Error & {
            code?: string;
          };
          err.code = 'INVALID_URL';
          throw err;
        }
        if (
          nextParsed.protocol !== 'https:' ||
          !ALLOWED_APPS_SCRIPT_REDIRECT_HOSTS.has(nextParsed.hostname.toLowerCase())
        ) {
          const err = new Error(
            'Blocked unexpected redirect from Apps Script to a non-Google host.'
          ) as Error & { code?: string };
          err.code = 'INVALID_URL';
          throw err;
        }
        if (res.status === 301 || res.status === 302 || res.status === 303) {
          currentMethod = 'GET';
          currentBody = undefined;
        }
        currentUrl = nextParsed.toString();
        continue;
      }
      upstream = res;
      break;
    }
    if (!upstream) {
      throw new Error('Apps Script returned no response.');
    }
    const contentType = String(upstream.headers.get('content-type') || '').toLowerCase();
    const text = await upstream.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      const hint = contentType.includes('text/html') || text.trim().startsWith('<')
        ? 'Apps Script returned an HTML page instead of JSON. Verify deployment is "Execute as: Me" and "Who has access: Anyone", and that you copied the /exec URL.'
        : `Apps Script returned non-JSON output (HTTP ${upstream.status}).`;
      const err = new Error(hint) as Error & { code?: string };
      err.code = 'NON_JSON_RESPONSE';
      throw err;
    }

    if (parsed.ok === false) {
      const err = new Error(
        redactSensitiveText(String(parsed.error || 'Apps Script returned an error.'), [token])
      ) as Error & { code?: string; response?: Record<string, unknown> };
      err.code = typeof parsed.code === 'string' ? parsed.code : 'UPSTREAM_ERROR';
      err.response = parsed;
      throw err;
    }

    if (options?.expectedEmail) {
      const expected = normalizeGmailEmail(options.expectedEmail);
      const actual = normalizeGmailEmail(parsed.email);
      if (!actual) {
        const err = new Error(
          'Apps Script deployment did not report its Gmail address. Upgrade Code.gs to v2.1 and redeploy.'
        ) as Error & { code?: string };
        err.code = 'DEPLOYMENT_ERROR';
        throw err;
      }
      if (actual !== expected) {
        const err = new Error(
          `Account mismatch: this Web App belongs to "${actual}", not "${expected}".`
        ) as Error & { code?: string };
        err.code = 'ACCOUNT_MISMATCH';
        throw err;
      }
    }

    return parsed;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      const timeoutErr = new Error(
        `Apps Script request timed out after ${Math.round(timeoutMs / 1000)}s. Do not blindly retry non-idempotent actions without checking status.`
      ) as Error & { code?: string };
      timeoutErr.code = 'TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export interface GmailAccountStore {
  readonly filePath: string;
  list(): GmailAccountPublic[];
  listForEmployee(userId: string): GmailAccountEmployeeSafe[];
  getPublic(id: string): GmailAccountPublic | null;
  getEmployeeSafe(id: string): GmailAccountEmployeeSafe | null;
  isUserAssigned(accountId: string, userId: string): boolean;
  getWithSecret(id: string): { account: GmailAccountRecord; token: string } | null;
  getByEmail(email: string): GmailAccountPublic | null;
  createOrUpdate(input: {
    id?: string;
    name?: string;
    email: string;
    url: string;
    token?: string;
    group?: string;
    profile?: string;
    accountType?: GmailAccountType;
    dailyLimit?: number;
    assignedUserIds?: string[];
    enabled?: boolean;
    sheetUrl?: string;
    sheetName?: string;
    allowOverwrite?: boolean;
  }): { record: GmailAccountPublic; created: boolean };
  updateMeta(
    id: string,
    patch: {
      name?: string;
      email?: string;
      url?: string;
      token?: string;
      group?: string;
      profile?: string;
      accountType?: GmailAccountType;
      dailyLimit?: number;
      assignedUserIds?: string[];
      enabled?: boolean;
      sheetUrl?: string;
      sheetName?: string;
    }
  ): GmailAccountPublic;
  bulkUpdateQuota(input: {
    ids: string[];
    accountType?: GmailAccountType;
    dailyLimit?: number;
  }): GmailAccountPublic[];
  recordSentCount(id: string, delta: number): GmailAccountPublic | null;
  reserveQuotaAtomic(
    id: string,
    reservationId: string,
    requestedCount: number
  ): Promise<
    | { ok: true; reserved: number; effectiveRemaining: number }
    | { ok: false; error: string; effectiveRemaining: number }
  >;
  bindQuotaReservationCampaign(
    id: string,
    reservationId: string,
    campaignId: string,
    confirmedQueuedCount?: number
  ): Promise<void>;
  releaseQuotaReservation(
    id: string,
    reservationId: string,
    status: 'RELEASED' | 'UNCERTAIN'
  ): Promise<void>;
  reconcileCampaignQuota(
    id: string,
    campaignId: string,
    sentCount: number,
    campaignStatus?: string
  ): Promise<void>;
  removeUserFromAllAccounts(userId: string, reassignToUserId?: string): number;
  listQuotaReservations(id: string): QuotaReservationRecord[];
  getUncertainQuotaTtlHours(): number;
  resolveQuotaReservation(
    id: string,
    reservationId: string,
    status: 'RELEASED' | 'COMPLETED',
    options?: { sentCount?: number }
  ): Promise<QuotaReservationRecord | null>;
  recordVerificationSuccessAtomic(
    id: string,
    data: {
      verifiedEmail?: string;
      remainingQuota?: number | null;
      activeTriggers?: number | null;
      sheetUrl?: string;
      sheetName?: string;
      scriptVersion?: string;
    }
  ): Promise<GmailAccountPublic | null>;
  recordVerificationSuccess(
    id: string,
    data: {
      verifiedEmail?: string;
      remainingQuota?: number | null;
      activeTriggers?: number | null;
      sheetUrl?: string;
      sheetName?: string;
      scriptVersion?: string;
    }
  ): GmailAccountPublic | null;
  recordVerificationFailure(
    id: string,
    data: { status: GmailAccountStatus; error: string }
  ): GmailAccountPublic | null;
  remove(id: string): boolean;
  importAccounts(
    items: unknown[],
    mode: 'skip' | 'overwrite' | 'merge'
  ): {
    added: number;
    updated: number;
    skipped: number;
    failed: Array<{ email: string; error: string }>;
    accounts: GmailAccountPublic[];
  };
  exportSyncBundle(ids?: string[]): GmailSyncBundle;
}

interface StoredGmailAccountsFile {
  version: number;
  updatedAt: string;
  accounts: GmailAccountRecord[];
}

function getUtcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function normalizeAccountType(raw?: unknown): GmailAccountType {
  return raw === 'workspace' ? 'workspace' : 'free_gmail';
}

function normalizeDailyLimit(raw: unknown, accountType: GmailAccountType): number {
  const num = Number(raw);
  if (Number.isFinite(num) && num >= 1) {
    return Math.min(MAX_CONFIGURED_DAILY_LIMIT, Math.max(1, Math.floor(num)));
  }
  return accountType === 'workspace'
    ? DEFAULT_WORKSPACE_DAILY_LIMIT
    : DEFAULT_FREE_GMAIL_DAILY_LIMIT;
}

function resolveAccountDisplayName(rec: Pick<GmailAccountRecord, 'name' | 'profile' | 'email'>): string {
  const trimmed = String(rec.name || '').trim();
  if (trimmed) return trimmed;
  const profile = String(rec.profile || '').trim();
  if (profile) return profile;
  const prefix = rec.email.split('@')[0] || rec.email;
  return prefix;
}

function isQuotaFresh(rec: GmailAccountRecord): boolean {
  if (typeof rec.lastQuota !== 'number' || !Number.isFinite(rec.lastQuota)) return false;
  if (!rec.lastQuotaIsReliable) return false;
  if (!rec.lastQuotaUpdatedAt) return true; // legacy record before timestamp tracking
  const ts = Date.parse(rec.lastQuotaUpdatedAt);
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= QUOTA_STALE_AFTER_MS;
}

function getUncertainQuotaTtlHours(): number {
  const rawHours = Number(process.env.QUOTA_UNCERTAIN_TTL_HOURS);
  return Number.isFinite(rawHours) && rawHours >= 1 && rawHours <= 168 ? rawHours : 24;
}

function getUncertainQuotaTtlMs(): number {
  return getUncertainQuotaTtlHours() * 60 * 60 * 1000;
}

function isReservationStaleUncertain(r: QuotaReservationRecord, now = Date.now()): boolean {
  if (r.status !== 'UNCERTAIN') return false;
  const updatedTs = Date.parse(r.updatedAt || r.createdAt);
  return Number.isFinite(updatedTs) && updatedTs < now - getUncertainQuotaTtlMs();
}

function computeActiveReservedQuota(rec: GmailAccountRecord): number {
  const list = Array.isArray(rec.quotaReservations) ? rec.quotaReservations : [];
  const now = Date.now();
  const reservedCutoff = now - 24 * 60 * 60 * 1000;
  let reserved = 0;
  for (const r of list) {
    if (r.status !== 'RESERVED' && r.status !== 'UNCERTAIN') continue;
    const createdTs = Date.parse(r.createdAt);
    // Conservative policy: RESERVED entries age out after 24h UTC cap rollover,
    // but UNCERTAIN deliveries NEVER silently revert to reusable quota on timeout.
    // Operators must inspect and explicitly resolve them via the Admin endpoint.
    if (r.status === 'RESERVED' && Number.isFinite(createdTs) && createdTs < reservedCutoff) continue;
    reserved += Math.max(0, Math.floor(r.reservedCount) - Math.floor(r.sentReconciled || 0));
  }
  return reserved;
}

function computeSentToday(rec: GmailAccountRecord): number {
  return rec.sentTodayDate === getUtcDateKey() ? Math.max(0, Math.floor(rec.sentToday || 0)) : 0;
}

function computeEffectiveRemaining(rec: GmailAccountRecord): number | null {
  const accountType = normalizeAccountType(rec.accountType);
  const dailyLimit = normalizeDailyLimit(rec.dailyLimit, accountType);
  const sentToday = computeSentToday(rec);
  const activeReserved = computeActiveReservedQuota(rec);
  const capRemaining = Math.max(0, dailyLimit - sentToday - activeReserved);
  if (typeof rec.lastQuota === 'number' && Number.isFinite(rec.lastQuota)) {
    const upstreamRemaining = Math.max(0, Math.floor(rec.lastQuota) - activeReserved);
    return Math.max(0, Math.min(upstreamRemaining, capRemaining));
  }
  return capRemaining;
}

function sanitizeAssignedUserIds(raw?: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      seen.add(item.trim().slice(0, 80));
    }
  }
  return Array.from(seen);
}

function toEmployeeSafeAccount(rec: GmailAccountRecord): GmailAccountEmployeeSafe {
  const accountType = normalizeAccountType(rec.accountType);
  const dailyLimit = normalizeDailyLimit(rec.dailyLimit, accountType);
  const sentToday = computeSentToday(rec);
  const effectiveStatus: GmailAccountStatus = !rec.enabled ? 'Disabled' : rec.status;
  return {
    id: rec.id,
    name: resolveAccountDisplayName(rec),
    email: rec.email,
    enabled: rec.enabled,
    status: effectiveStatus,
    accountType,
    dailyLimit,
    sentToday,
    lastQuota: typeof rec.lastQuota === 'number' ? rec.lastQuota : null,
    effectiveRemaining: computeEffectiveRemaining(rec),
  };
}

function toPublicAccount(rec: GmailAccountRecord): GmailAccountPublic {
  const tokenReadable = decryptSecret(rec.encryptedToken) !== null;
  const accountType = normalizeAccountType(rec.accountType);
  const dailyLimit = normalizeDailyLimit(rec.dailyLimit, accountType);
  const sentToday = computeSentToday(rec);
  const effectiveStatus: GmailAccountStatus = !rec.enabled
    ? 'Disabled'
    : !tokenReadable && rec.status === 'Connected'
      ? 'Authentication failed'
      : rec.status;
  return {
    id: rec.id,
    name: resolveAccountDisplayName(rec),
    email: rec.email,
    group: rec.group || 'General',
    profile: rec.profile || '',
    accountType,
    dailyLimit,
    sentToday,
    effectiveRemaining: computeEffectiveRemaining(rec),
    assignedUserIds: sanitizeAssignedUserIds(rec.assignedUserIds),
    url: rec.url,
    secretMask: rec.encryptedToken?.mask || maskSecret(''),
    hasToken: Boolean(rec.encryptedToken?.ciphertext) && tokenReadable,
    enabled: rec.enabled,
    status: effectiveStatus,
    ...(rec.verifiedEmail ? { verifiedEmail: rec.verifiedEmail } : {}),
    ...(rec.lastVerifiedAt ? { lastVerifiedAt: rec.lastVerifiedAt } : {}),
    ...(rec.lastError
      ? { lastError: rec.lastError }
      : !tokenReadable
        ? {
            lastError:
              'Stored secret cannot be decrypted with the current server key. Re-enter SECRET_TOKEN or set INTEGRATIONS_ENCRYPTION_KEY.',
          }
        : {}),
    lastQuota: typeof rec.lastQuota === 'number' ? rec.lastQuota : null,
    lastQuotaIsReliable: Boolean(rec.lastQuotaIsReliable && rec.status === 'Connected' && rec.enabled),
    ...(rec.sheetUrl ? { sheetUrl: rec.sheetUrl } : {}),
    ...(rec.sheetName ? { sheetName: rec.sheetName } : {}),
    activeTriggers: typeof rec.activeTriggers === 'number' ? rec.activeTriggers : null,
    ...(rec.scriptVersion ? { scriptVersion: rec.scriptVersion } : {}),
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    configRevision: rec.configRevision || 1,
  };
}

export function createGmailAccountStore(
  dataDir: string,
  options?: { persist?: boolean }
): GmailAccountStore {
  const resolvedDir = path.resolve(dataDir);
  const filePath = path.join(resolvedDir, 'gmail-accounts.json');
  const persist = options?.persist !== false;
  const quotaQueue = new SerializedWriteQueue();
  let records: GmailAccountRecord[] = [];

  function load(): void {
    if (!persist) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredGmailAccountsFile>;
      if (parsed && Array.isArray(parsed.accounts)) {
        records = parsed.accounts.filter(
          (a): a is GmailAccountRecord =>
            Boolean(a) && typeof a.id === 'string' && typeof a.email === 'string' && typeof a.url === 'string'
        );
      }
    } catch (err) {
      console.error('Failed loading gmail-accounts store:', err);
    }
  }

  function save(): void {
    if (!persist) return;
    const payload: StoredGmailAccountsFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      accounts: records,
    };
    writeFileAtomicSync(filePath, JSON.stringify(payload, null, 2));
  }

  load();

  function findById(id: string): GmailAccountRecord | undefined {
    return records.find((r) => r.id === id);
  }

  function findByEmail(email: string): GmailAccountRecord | undefined {
    const clean = normalizeGmailEmail(email);
    return records.find((r) => normalizeGmailEmail(r.email) === clean);
  }

  function list(): GmailAccountPublic[] {
    return records
      .slice()
      .sort((a, b) => a.email.localeCompare(b.email))
      .map(toPublicAccount);
  }

  function listForEmployee(userId: string): GmailAccountEmployeeSafe[] {
    if (!userId) return [];
    return records
      .filter((r) => Array.isArray(r.assignedUserIds) && r.assignedUserIds.includes(userId))
      .slice()
      .sort((a, b) => resolveAccountDisplayName(a).localeCompare(resolveAccountDisplayName(b)))
      .map(toEmployeeSafeAccount);
  }

  function getPublic(id: string): GmailAccountPublic | null {
    const found = findById(id);
    return found ? toPublicAccount(found) : null;
  }

  function getEmployeeSafe(id: string): GmailAccountEmployeeSafe | null {
    const found = findById(id);
    return found ? toEmployeeSafeAccount(found) : null;
  }

  function isUserAssigned(accountId: string, userId: string): boolean {
    if (!accountId || !userId) return false;
    const found = findById(accountId);
    if (!found) return false;
    return Array.isArray(found.assignedUserIds) && found.assignedUserIds.includes(userId);
  }

  function getByEmail(email: string): GmailAccountPublic | null {
    const found = findByEmail(email);
    return found ? toPublicAccount(found) : null;
  }

  function getWithSecret(id: string): { account: GmailAccountRecord; token: string } | null {
    const found = findById(id);
    if (!found) return null;
    const token = decryptSecret(found.encryptedToken);
    if (!token) {
      throw new Error(
        'Stored SECRET_TOKEN could not be decrypted. Set a persistent INTEGRATIONS_ENCRYPTION_KEY and re-save the account token.'
      );
    }
    return { account: found, token };
  }

  function createOrUpdate(input: {
    id?: string;
    name?: string;
    email: string;
    url: string;
    token?: string;
    group?: string;
    profile?: string;
    accountType?: GmailAccountType;
    dailyLimit?: number;
    assignedUserIds?: string[];
    enabled?: boolean;
    sheetUrl?: string;
    sheetName?: string;
    allowOverwrite?: boolean;
  }): { record: GmailAccountPublic; created: boolean } {
    const email = normalizeGmailEmail(input.email);
    if (!isValidGmailEmail(email)) {
      throw new Error('A valid Gmail address is required.');
    }
    const url = validateAppsScriptUrl(input.url);
    const group = String(input.group || 'General').trim().slice(0, 64) || 'General';
    const profile = String(input.profile || '').trim().slice(0, 64);
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
    const sheetUrl = input.sheetUrl ? String(input.sheetUrl).trim().slice(0, 400) : undefined;
    const sheetName = input.sheetName ? String(input.sheetName).trim().slice(0, 120) : undefined;
    const now = new Date().toISOString();

    const existing = (input.id ? findById(input.id) : undefined) || findByEmail(email);
    if (existing) {
      if (input.allowOverwrite === false) {
        throw new Error(`Account "${email}" already exists.`);
      }
      const urlChanged = existing.url !== url;
      const emailChanged = existing.email !== email;
      let tokenChanged = false;
      if (typeof input.token === 'string' && input.token.trim().length > 0) {
        const cleanToken = validateAppsScriptToken(input.token);
        existing.encryptedToken = encryptSecret(cleanToken);
        tokenChanged = true;
      }
      existing.email = email;
      existing.url = url;
      existing.group = group;
      existing.profile = profile;
      if (name) existing.name = name;
      if (input.accountType !== undefined) {
        existing.accountType = normalizeAccountType(input.accountType);
      }
      if (input.dailyLimit !== undefined) {
        existing.dailyLimit = normalizeDailyLimit(
          input.dailyLimit,
          normalizeAccountType(existing.accountType)
        );
      }
      if (input.assignedUserIds !== undefined) {
        existing.assignedUserIds = sanitizeAssignedUserIds(input.assignedUserIds);
      }
      if (typeof input.enabled === 'boolean') {
        existing.enabled = input.enabled;
      }
      if (sheetUrl !== undefined) existing.sheetUrl = sheetUrl;
      if (sheetName !== undefined) existing.sheetName = sheetName;
      if (urlChanged || emailChanged || tokenChanged) {
        existing.status = existing.enabled ? 'Not verified' : 'Disabled';
        existing.verifiedEmail = undefined;
        existing.lastQuotaIsReliable = false;
        existing.lastError = undefined;
      } else if (!existing.enabled) {
        existing.status = 'Disabled';
      }
      existing.updatedAt = now;
      existing.configRevision = (existing.configRevision || 1) + 1;
      save();
      return { record: toPublicAccount(existing), created: false };
    }

    const token = validateAppsScriptToken(input.token);
    const enabled = input.enabled !== false;
    const accountType = normalizeAccountType(input.accountType);
    const dailyLimit = normalizeDailyLimit(input.dailyLimit, accountType);
    const createdRecord: GmailAccountRecord = {
      id: input.id && /^[a-zA-Z0-9_-]{4,64}$/.test(input.id) ? input.id : `gacc_${crypto.randomBytes(6).toString('hex')}`,
      ...(name ? { name } : {}),
      email,
      group,
      profile,
      accountType,
      dailyLimit,
      sentToday: 0,
      sentTodayDate: getUtcDateKey(),
      assignedUserIds: sanitizeAssignedUserIds(input.assignedUserIds),
      url,
      encryptedToken: encryptSecret(token),
      enabled,
      status: enabled ? 'Not verified' : 'Disabled',
      lastQuota: null,
      lastQuotaIsReliable: false,
      ...(sheetUrl ? { sheetUrl } : {}),
      ...(sheetName ? { sheetName } : {}),
      activeTriggers: null,
      createdAt: now,
      updatedAt: now,
      configRevision: 1,
    };
    records.push(createdRecord);
    save();
    return { record: toPublicAccount(createdRecord), created: true };
  }

  function updateMeta(
    id: string,
    patch: {
      name?: string;
      email?: string;
      url?: string;
      token?: string;
      group?: string;
      profile?: string;
      accountType?: GmailAccountType;
      dailyLimit?: number;
      assignedUserIds?: string[];
      enabled?: boolean;
      sheetUrl?: string;
      sheetName?: string;
    }
  ): GmailAccountPublic {
    const existing = findById(id);
    if (!existing) {
      throw new Error('Gmail account not found.');
    }
    let needsReverify = false;
    if (patch.name !== undefined) {
      existing.name = String(patch.name).trim().slice(0, 80);
    }
    if (patch.email !== undefined) {
      const nextEmail = normalizeGmailEmail(patch.email);
      if (!isValidGmailEmail(nextEmail)) {
        throw new Error('A valid Gmail address is required.');
      }
      const duplicate = findByEmail(nextEmail);
      if (duplicate && duplicate.id !== existing.id) {
        throw new Error(`Another account is already configured for "${nextEmail}".`);
      }
      if (nextEmail !== existing.email) {
        existing.email = nextEmail;
        needsReverify = true;
      }
    }
    if (patch.url !== undefined) {
      const nextUrl = validateAppsScriptUrl(patch.url);
      if (nextUrl !== existing.url) {
        existing.url = nextUrl;
        needsReverify = true;
      }
    }
    if (typeof patch.token === 'string' && patch.token.trim().length > 0) {
      const cleanToken = validateAppsScriptToken(patch.token);
      existing.encryptedToken = encryptSecret(cleanToken);
      needsReverify = true;
    }
    if (patch.group !== undefined) {
      existing.group = String(patch.group).trim().slice(0, 64) || 'General';
    }
    if (patch.profile !== undefined) {
      existing.profile = String(patch.profile).trim().slice(0, 64);
    }
    if (patch.accountType !== undefined) {
      existing.accountType = normalizeAccountType(patch.accountType);
      if (patch.dailyLimit === undefined) {
        existing.dailyLimit = normalizeDailyLimit(undefined, existing.accountType);
      }
    }
    if (patch.dailyLimit !== undefined) {
      existing.dailyLimit = normalizeDailyLimit(
        patch.dailyLimit,
        normalizeAccountType(existing.accountType)
      );
    }
    if (patch.assignedUserIds !== undefined) {
      existing.assignedUserIds = sanitizeAssignedUserIds(patch.assignedUserIds);
    }
    if (patch.sheetUrl !== undefined) {
      existing.sheetUrl = String(patch.sheetUrl).trim().slice(0, 400) || undefined;
    }
    if (patch.sheetName !== undefined) {
      existing.sheetName = String(patch.sheetName).trim().slice(0, 120) || undefined;
    }
    if (typeof patch.enabled === 'boolean') {
      existing.enabled = patch.enabled;
      if (!patch.enabled) {
        existing.status = 'Disabled';
        existing.lastQuotaIsReliable = false;
      } else if (existing.status === 'Disabled') {
        existing.status = existing.lastVerifiedAt ? 'Verification pending' : 'Not verified';
      }
    }
    if (needsReverify) {
      existing.verifiedEmail = undefined;
      existing.lastQuotaIsReliable = false;
      existing.lastError = undefined;
      existing.status = existing.enabled ? 'Not verified' : 'Disabled';
    }
    existing.updatedAt = new Date().toISOString();
    existing.configRevision = (existing.configRevision || 1) + 1;
    save();
    return toPublicAccount(existing);
  }

  function bulkUpdateQuota(input: {
    ids: string[];
    accountType?: GmailAccountType;
    dailyLimit?: number;
  }): GmailAccountPublic[] {
    const idSet = new Set(input.ids.filter((id) => typeof id === 'string' && id.trim()));
    if (idSet.size === 0) return [];
    const now = new Date().toISOString();
    const updated: GmailAccountPublic[] = [];
    for (const rec of records) {
      if (!idSet.has(rec.id)) continue;
      if (input.accountType !== undefined) {
        rec.accountType = normalizeAccountType(input.accountType);
      }
      const nextType = normalizeAccountType(rec.accountType);
      if (input.dailyLimit !== undefined) {
        rec.dailyLimit = normalizeDailyLimit(input.dailyLimit, nextType);
      } else if (input.accountType !== undefined) {
        rec.dailyLimit = normalizeDailyLimit(undefined, nextType);
      }
      rec.updatedAt = now;
      rec.configRevision = (rec.configRevision || 1) + 1;
      updated.push(toPublicAccount(rec));
    }
    if (updated.length > 0) save();
    return updated;
  }

  function pruneReservations(list: QuotaReservationRecord[]): QuotaReservationRecord[] {
    if (list.length <= MAX_QUOTA_RESERVATIONS) return list;
    const active = list.filter((r) => r.status === 'RESERVED' || r.status === 'UNCERTAIN');
    const finished = list
      .filter((r) => r.status === 'RELEASED' || r.status === 'COMPLETED')
      .slice(-Math.max(0, MAX_QUOTA_RESERVATIONS - active.length));
    return [...finished, ...active].slice(-MAX_QUOTA_RESERVATIONS);
  }

  function recordSentCount(id: string, delta: number): GmailAccountPublic | null {
    const existing = findById(id);
    if (!existing) return null;
    const today = getUtcDateKey();
    const current = existing.sentTodayDate === today ? Math.max(0, Math.floor(existing.sentToday || 0)) : 0;
    existing.sentTodayDate = today;
    existing.sentToday = current + Math.max(0, Math.floor(delta));
    existing.updatedAt = new Date().toISOString();
    save();
    return toPublicAccount(existing);
  }

  async function reserveQuotaAtomic(
    id: string,
    reservationId: string,
    requestedCount: number
  ): Promise<
    | { ok: true; reserved: number; effectiveRemaining: number }
    | { ok: false; error: string; effectiveRemaining: number }
  > {
    return quotaQueue.enqueue(`quota:${id}`, async () => {
      const existing = findById(id);
      if (!existing || !existing.enabled) {
        return {
          ok: false,
          error: 'Selected Gmail account is disabled or unavailable.',
          effectiveRemaining: 0,
        };
      }
      const list = Array.isArray(existing.quotaReservations)
        ? [...existing.quotaReservations]
        : [];
      const prior = list.find((r) => r.id === reservationId);
      if (prior && (prior.status === 'RESERVED' || prior.status === 'UNCERTAIN')) {
        return {
          ok: true,
          reserved: prior.reservedCount,
          effectiveRemaining: computeEffectiveRemaining(existing) ?? 0,
        };
      }
      const available = computeEffectiveRemaining(existing) ?? 0;
      const wanted = Math.max(1, Math.floor(requestedCount));
      if (available <= 0) {
        return {
          ok: false,
          error: `Daily send cap reached for "${resolveAccountDisplayName(existing)}".`,
          effectiveRemaining: 0,
        };
      }
      const reserve = Math.min(wanted, available);
      const now = new Date().toISOString();
      list.push({
        id: reservationId,
        reservedCount: reserve,
        sentReconciled: 0,
        status: 'RESERVED',
        createdAt: now,
        updatedAt: now,
      });
      existing.quotaReservations = pruneReservations(list);
      existing.updatedAt = now;
      save();
      return {
        ok: true,
        reserved: reserve,
        effectiveRemaining: computeEffectiveRemaining(existing) ?? 0,
      };
    });
  }

  async function bindQuotaReservationCampaign(
    id: string,
    reservationId: string,
    campaignId: string,
    confirmedQueuedCount?: number
  ): Promise<void> {
    return quotaQueue.enqueue(`quota:${id}`, async () => {
      const existing = findById(id);
      if (!existing || !Array.isArray(existing.quotaReservations)) return;
      const target = existing.quotaReservations.find((r) => r.id === reservationId);
      if (!target) return;
      target.campaignId = campaignId;
      if (typeof confirmedQueuedCount === 'number' && Number.isFinite(confirmedQueuedCount) && confirmedQueuedCount >= 0) {
        // Release excess reserved slots immediately if deduplication queued fewer rows
        target.reservedCount = Math.min(target.reservedCount, Math.floor(confirmedQueuedCount));
        if (target.reservedCount === 0) {
          target.status = 'RELEASED';
        }
      }
      target.updatedAt = new Date().toISOString();
      existing.updatedAt = target.updatedAt;
      save();
    });
  }

  async function releaseQuotaReservation(
    id: string,
    reservationId: string,
    status: 'RELEASED' | 'UNCERTAIN'
  ): Promise<void> {
    return quotaQueue.enqueue(`quota:${id}`, async () => {
      const existing = findById(id);
      if (!existing || !Array.isArray(existing.quotaReservations)) return;
      const target = existing.quotaReservations.find((r) => r.id === reservationId);
      if (!target || target.status === 'COMPLETED') return;
      target.status = status;
      target.updatedAt = new Date().toISOString();
      existing.updatedAt = target.updatedAt;
      save();
    });
  }

  async function reconcileCampaignQuota(
    id: string,
    campaignId: string,
    sentCount: number,
    campaignStatus?: string
  ): Promise<void> {
    return quotaQueue.enqueue(`quota:${id}`, async () => {
      const existing = findById(id);
      if (!existing) return;
      const list = Array.isArray(existing.quotaReservations) ? existing.quotaReservations : [];
      const target = list.find((r) => r.campaignId === campaignId || r.id === campaignId);
      if (!target) return;
      const safeSent = Math.max(0, Math.floor(sentCount || 0));
      let changed = false;
      if (safeSent > target.sentReconciled) {
        const delta = safeSent - target.sentReconciled;
        const today = getUtcDateKey();
        const current =
          existing.sentTodayDate === today ? Math.max(0, Math.floor(existing.sentToday || 0)) : 0;
        existing.sentTodayDate = today;
        existing.sentToday = current + delta;
        target.sentReconciled = safeSent;
        changed = true;
      }
      const normStatus = String(campaignStatus || '').toUpperCase();
      if (
        (normStatus === 'COMPLETED' || normStatus === 'CANCELLED' || normStatus === 'FAILED') &&
        target.status !== 'COMPLETED' &&
        target.status !== 'RELEASED'
      ) {
        target.status = normStatus === 'CANCELLED' ? 'RELEASED' : 'COMPLETED';
        changed = true;
      }
      if (changed) {
        target.updatedAt = new Date().toISOString();
        existing.updatedAt = target.updatedAt;
        save();
      }
    });
  }

  function removeUserFromAllAccounts(userId: string, reassignToUserId?: string): number {
    if (!userId) return 0;
    let touched = 0;
    const now = new Date().toISOString();
    for (const rec of records) {
      if (!Array.isArray(rec.assignedUserIds) || !rec.assignedUserIds.includes(userId)) continue;
      const next = rec.assignedUserIds.filter((id) => id !== userId);
      if (reassignToUserId && reassignToUserId !== userId && !next.includes(reassignToUserId)) {
        next.push(reassignToUserId);
      }
      rec.assignedUserIds = next;
      rec.updatedAt = now;
      touched += 1;
    }
    if (touched > 0) save();
    return touched;
  }

  function listQuotaReservations(id: string): QuotaReservationRecord[] {
    const existing = findById(id);
    if (!existing || !Array.isArray(existing.quotaReservations)) return [];
    const now = Date.now();
    return [...existing.quotaReservations]
      .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt))
      .map((r) => {
        const stale = isReservationStaleUncertain(r, now);
        return {
          ...r,
          ...(r.status === 'UNCERTAIN'
            ? { staleUncertain: stale, needsReconciliation: true }
            : {}),
        };
      });
  }

  async function resolveQuotaReservation(
    id: string,
    reservationId: string,
    status: 'RELEASED' | 'COMPLETED',
    options?: { sentCount?: number }
  ): Promise<QuotaReservationRecord | null> {
    return quotaQueue.enqueue(`quota:${id}`, async () => {
      const existing = findById(id);
      if (!existing || !Array.isArray(existing.quotaReservations)) return null;
      const target = existing.quotaReservations.find((r) => r.id === reservationId);
      if (!target) return null;
      if (target.status === 'COMPLETED' && status === 'RELEASED') {
        const err = new Error('Completed reservations cannot be downgraded to RELEASED.') as Error & {
          code?: string;
        };
        err.code = 'INVALID_TRANSITION';
        throw err;
      }
      if (typeof options?.sentCount === 'number' && Number.isFinite(options.sentCount)) {
        const bounded = Math.min(target.reservedCount, Math.max(0, Math.floor(options.sentCount)));
        if (bounded > target.sentReconciled) {
          const delta = bounded - target.sentReconciled;
          const today = getUtcDateKey();
          const current =
            existing.sentTodayDate === today ? Math.max(0, Math.floor(existing.sentToday || 0)) : 0;
          existing.sentTodayDate = today;
          existing.sentToday = current + delta;
          target.sentReconciled = bounded;
        }
      }
      target.status = status;
      target.updatedAt = new Date().toISOString();
      existing.updatedAt = target.updatedAt;
      save();
      return { ...target };
    });
  }

  function applyVerificationSuccess(
    id: string,
    data: {
      verifiedEmail?: string;
      remainingQuota?: number | null;
      activeTriggers?: number | null;
      sheetUrl?: string;
      sheetName?: string;
      scriptVersion?: string;
    }
  ): GmailAccountPublic | null {
    const existing = findById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    existing.lastVerifiedAt = now;
    existing.lastError = undefined;
    existing.status = existing.enabled ? 'Connected' : 'Disabled';
    if (data.verifiedEmail) {
      existing.verifiedEmail = normalizeGmailEmail(data.verifiedEmail);
    }
    if (typeof data.remainingQuota === 'number' && Number.isFinite(data.remainingQuota)) {
      existing.lastQuota = Math.max(0, Math.floor(data.remainingQuota));
      existing.lastQuotaUpdatedAt = now;
      existing.lastQuotaIsReliable = true;
    } else {
      existing.lastQuotaIsReliable = false;
    }
    if (typeof data.activeTriggers === 'number' && Number.isFinite(data.activeTriggers)) {
      existing.activeTriggers = Math.max(0, Math.floor(data.activeTriggers));
    }
    if (typeof data.sheetUrl === 'string' && data.sheetUrl.trim()) {
      existing.sheetUrl = data.sheetUrl.trim().slice(0, 400);
    }
    if (typeof data.sheetName === 'string' && data.sheetName.trim()) {
      existing.sheetName = data.sheetName.trim().slice(0, 120);
    }
    if (typeof data.scriptVersion === 'string' && data.scriptVersion.trim()) {
      existing.scriptVersion = data.scriptVersion.trim().slice(0, 24);
    }
    existing.updatedAt = now;
    save();
    return toPublicAccount(existing);
  }

  function recordVerificationSuccess(
    id: string,
    data: {
      verifiedEmail?: string;
      remainingQuota?: number | null;
      activeTriggers?: number | null;
      sheetUrl?: string;
      sheetName?: string;
      scriptVersion?: string;
    }
  ): GmailAccountPublic | null {
    return applyVerificationSuccess(id, data);
  }

  async function recordVerificationSuccessAtomic(
    id: string,
    data: {
      verifiedEmail?: string;
      remainingQuota?: number | null;
      activeTriggers?: number | null;
      sheetUrl?: string;
      sheetName?: string;
      scriptVersion?: string;
    }
  ): Promise<GmailAccountPublic | null> {
    return quotaQueue.enqueue(`quota:${id}`, async () => applyVerificationSuccess(id, data));
  }

  function recordVerificationFailure(
    id: string,
    data: { status: GmailAccountStatus; error: string }
  ): GmailAccountPublic | null {
    const existing = findById(id);
    if (!existing) return null;
    existing.status = existing.enabled ? data.status : 'Disabled';
    existing.lastError = redactSensitiveText(data.error);
    existing.lastQuotaIsReliable = false;
    existing.updatedAt = new Date().toISOString();
    save();
    return toPublicAccount(existing);
  }

  function remove(id: string): boolean {
    const idx = records.findIndex((r) => r.id === id);
    if (idx === -1) return false;
    records.splice(idx, 1);
    save();
    return true;
  }

  function importAccounts(
    items: unknown[],
    mode: 'skip' | 'overwrite' | 'merge'
  ) {
    let added = 0;
    let updated = 0;
    let skipped = 0;
    const failed: Array<{ email: string; error: string }> = [];

    for (let i = 0; i < items.length; i += 1) {
      const raw = items[i];
      if (!raw || typeof raw !== 'object') {
        failed.push({ email: `row-${i + 1}`, error: 'Invalid account entry.' });
        continue;
      }
      const entry = raw as Record<string, unknown>;
      const email = normalizeGmailEmail(entry.email);
      try {
        if (!isValidGmailEmail(email)) {
          throw new Error('Invalid Gmail address.');
        }
        const url = validateAppsScriptUrl(entry.url);
        const tokenRaw = typeof entry.token === 'string' ? entry.token.trim() : '';
        const existing = findByEmail(email);

        if (existing) {
          if (mode === 'skip') {
            skipped += 1;
            continue;
          }
          if (mode === 'merge') {
            // Merge never silently overwrites an existing valid URL or token with an empty/older value
            const nextPatch: {
              group?: string;
              profile?: string;
              sheetUrl?: string;
              sheetName?: string;
              enabled?: boolean;
              url?: string;
              token?: string;
            } = {};
            if (typeof entry.group === 'string' && entry.group.trim()) {
              nextPatch.group = entry.group.trim();
            }
            if (typeof entry.profile === 'string' && entry.profile.trim()) {
              nextPatch.profile = entry.profile.trim();
            }
            if (typeof entry.sheetUrl === 'string' && entry.sheetUrl.trim()) {
              nextPatch.sheetUrl = entry.sheetUrl.trim();
            }
            if (typeof entry.sheetName === 'string' && entry.sheetName.trim()) {
              nextPatch.sheetName = entry.sheetName.trim();
            }
            if (Object.keys(nextPatch).length > 0) {
              updateMeta(existing.id, nextPatch);
              updated += 1;
            } else {
              skipped += 1;
            }
            continue;
          }
          // overwrite mode
          if (!tokenRaw) {
            updateMeta(existing.id, {
              url,
              group: typeof entry.group === 'string' ? entry.group : existing.group,
              profile: typeof entry.profile === 'string' ? entry.profile : existing.profile,
              enabled: typeof entry.enabled === 'boolean' ? entry.enabled : existing.enabled,
            });
          } else {
            createOrUpdate({
              id: existing.id,
              email,
              url,
              token: tokenRaw,
              group: typeof entry.group === 'string' ? entry.group : existing.group,
              profile: typeof entry.profile === 'string' ? entry.profile : existing.profile,
              enabled: typeof entry.enabled === 'boolean' ? entry.enabled : existing.enabled,
              sheetUrl: typeof entry.sheetUrl === 'string' ? entry.sheetUrl : existing.sheetUrl,
              sheetName: typeof entry.sheetName === 'string' ? entry.sheetName : existing.sheetName,
              allowOverwrite: true,
            });
          }
          updated += 1;
          continue;
        }

        if (!tokenRaw) {
          throw new Error('SECRET_TOKEN is required for new accounts.');
        }
        createOrUpdate({
          email,
          url,
          token: tokenRaw,
          group: typeof entry.group === 'string' ? entry.group : 'General',
          profile: typeof entry.profile === 'string' ? entry.profile : '',
          enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
          sheetUrl: typeof entry.sheetUrl === 'string' ? entry.sheetUrl : undefined,
          sheetName: typeof entry.sheetName === 'string' ? entry.sheetName : undefined,
          allowOverwrite: false,
        });
        added += 1;
      } catch (err) {
        failed.push({
          email: email || `row-${i + 1}`,
          error: redactSensitiveText(err instanceof Error ? err.message : 'Import failed.'),
        });
      }
    }

    return { added, updated, skipped, failed, accounts: list() };
  }

  function exportSyncBundle(ids?: string[]): GmailSyncBundle {
    const idSet = Array.isArray(ids) && ids.length > 0 ? new Set(ids) : null;
    const selected = idSet ? records.filter((r) => idSet.has(r.id)) : records;
    const accounts: GmailSyncBundleAccount[] = [];
    for (const rec of selected) {
      const token = decryptSecret(rec.encryptedToken);
      if (!token) continue;
      accounts.push({
        email: rec.email,
        group: rec.group || 'General',
        profile: rec.profile || '',
        url: rec.url,
        token,
        enabled: rec.enabled,
        ...(rec.sheetUrl ? { sheetUrl: rec.sheetUrl } : {}),
        ...(rec.sheetName ? { sheetName: rec.sheetName } : {}),
      });
    }
    return {
      format: 'ledgerops-gmail-sync-bundle',
      version: GMAIL_SYNC_BUNDLE_VERSION,
      exportedAt: new Date().toISOString(),
      containsSecrets: true,
      warning:
        'This file contains plaintext Apps Script secret tokens. Transfer directly to your Chrome Extension, import it, and delete this file immediately.',
      accounts,
    };
  }

  return {
    filePath,
    list,
    listForEmployee,
    getPublic,
    getEmployeeSafe,
    isUserAssigned,
    getWithSecret,
    getByEmail,
    createOrUpdate,
    updateMeta,
    bulkUpdateQuota,
    recordSentCount,
    reserveQuotaAtomic,
    bindQuotaReservationCampaign,
    releaseQuotaReservation,
    reconcileCampaignQuota,
    listQuotaReservations,
    getUncertainQuotaTtlHours,
    resolveQuotaReservation,
    removeUserFromAllAccounts,
    recordVerificationSuccess,
    recordVerificationSuccessAtomic,
    recordVerificationFailure,
    remove,
    importAccounts,
    exportSyncBundle,
  };
}
