import crypto from 'crypto';
import net from 'net';
import { safeCompareHex } from './credentials.ts';

const SENSITIVE_FIELD_KEYS = new Set([
  'password',
  'passcode',
  'passwd',
  'secret',
  'client_secret',
  'clientsecret',
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'token',
  'authorization',
  'creditcard',
  'credit_card',
  'cardnumber',
  'card_number',
  'cvv',
  'cvc',
  'ssn',
  'tax_id',
]);

export function sanitizeEventProperties(
  raw: unknown,
  depth = 0
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || depth > 3) {
    return {};
  }
  const result: Record<string, unknown> = {};
  const entries = Object.entries(raw as Record<string, unknown>).slice(0, 40);
  for (const [key, value] of entries) {
    const normalizedKey = key.trim().slice(0, 80);
    if (!normalizedKey) continue;
    if (SENSITIVE_FIELD_KEYS.has(normalizedKey.toLowerCase())) {
      continue;
    }
    if (typeof value === 'string') {
      result[normalizedKey] = value.trim().slice(0, 1000);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[normalizedKey] = value;
    } else if (typeof value === 'boolean') {
      result[normalizedKey] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      result[normalizedKey] = sanitizeEventProperties(value, depth + 1);
    } else if (Array.isArray(value)) {
      result[normalizedKey] = value
        .slice(0, 20)
        .filter(
          (item) =>
            typeof item === 'string' ||
            typeof item === 'number' ||
            typeof item === 'boolean'
        )
        .map((item) => (typeof item === 'string' ? item.slice(0, 200) : item));
    }
  }
  return result;
}

function expandIpv6Hextets(rawIp: string): number[] | null {
  const withoutZone = rawIp.split('%')[0].toLowerCase();
  if (net.isIP(withoutZone) !== 6) return null;

  let normalized = withoutZone;
  // Convert trailing dotted-quad IPv4 (e.g., ::ffff:127.0.0.1) to two hex groups
  const lastColon = normalized.lastIndexOf(':');
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes('.') && net.isIP(tail) === 4) {
    const octets = tail.split('.').map(Number);
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${high}:${low}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 0) return null;

  const full = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left;
  if (full.length !== 8) return null;
  const hextets = full.map((g) => Number.parseInt(g, 16));
  if (hextets.some((h) => !Number.isFinite(h) || h < 0 || h > 0xffff)) return null;
  return hextets;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]
    .replace(/\.+$/, '');
  if (
    !lower ||
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower === 'metadata.google.internal' ||
    lower === 'metadata.goog' ||
    lower === '0.0.0.0' ||
    lower === '::' ||
    lower === '::1'
  ) {
    return true;
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 0) return true; // 0.0.0.0/8 unspecified
    if (parts[0] === 10) return true; // 10.0.0.0/8 RFC1918
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true; // 100.64.0.0/10 CGNAT
    if (parts[0] === 127) return true; // 127.0.0.0/8 loopback
    if (parts[0] === 169 && parts[1] === 254) return true; // 169.254.0.0/16 link-local / metadata
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true; // 172.16.0.0/12 RFC1918
    if (parts[0] === 192 && parts[1] === 168) return true; // 192.168.0.0/16 RFC1918
    if (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)) return true; // 198.18.0.0/15 benchmarking
    if (parts[0] >= 224 && parts[0] <= 239) return true; // 224.0.0.0/4 multicast
    if (parts[0] >= 240) return true; // 240.0.0.0/4 reserved + broadcast
  } else if (ipVersion === 6) {
    const h = expandIpv6Hextets(lower);
    if (!h) return true; // fail closed on unparseable IPv6
    // ::/128 (unspecified) and ::1/128 (loopback)
    const firstSixZero = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
    if (firstSixZero && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;
    // ::ffff:0:0/96 (IPv4-mapped IPv6) — block unconditionally
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) return true;
    // ::/96 (deprecated IPv4-compatible IPv6)
    if (firstSixZero) return true;
    // 64:ff9b::/96 (NAT64 well-known prefix)
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return true;
    // 0100::/64 (discard-only prefix)
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
    // 2001::/32 (Teredo tunneling — can embed IPv4)
    if (h[0] === 0x2001 && h[1] === 0) return true;
    // 2002::/16 (6to4 tunneling — embeds IPv4)
    if (h[0] === 0x2002) return true;
    // fc00::/7 (unique local addresses)
    if ((h[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local: fe80..febf)
    if ((h[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (deprecated site-local)
    if ((h[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (multicast)
    if ((h[0] & 0xff00) === 0xff00) return true;
  }
  return false;
}

export function validateExternalWebhookUrl(
  rawUrl: string,
  allowLocalInDev = false
): { valid: boolean; url?: URL; error?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, error: 'URL is malformed.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'URL must not contain embedded credentials.' };
  }

  const isProd = process.env.NODE_ENV === 'production';
  if (parsed.protocol !== 'https:' && (isProd || !allowLocalInDev || parsed.protocol !== 'http:')) {
    return {
      valid: false,
      error: isProd
        ? 'Only HTTPS URLs are permitted in production.'
        : 'URL must use https:// (or http:// only for local development).',
    };
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    if (isProd || !allowLocalInDev) {
      return {
        valid: false,
        error: 'Loopback, private, and link-local addresses are blocked.',
      };
    }
  }

  return { valid: true, url: parsed };
}

export function validateSiteUrl(rawUrl: string): { valid: boolean; normalized?: string; error?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, error: 'A valid WordPress Site URL is required.' };
  }
  const isProd = process.env.NODE_ENV === 'production';
  if (parsed.protocol !== 'https:' && (isProd || parsed.protocol !== 'http:')) {
    return {
      valid: false,
      error: isProd
        ? 'WordPress Site URL must use HTTPS in production.'
        : 'WordPress Site URL must use http:// or https://.',
    };
  }
  return { valid: true, normalized: parsed.origin };
}

export function computeHmacSignature(
  secret: string,
  timestamp: string,
  rawBody: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
}

export function verifyHmacRequest(params: {
  secret: string;
  timestampHeader: string | undefined;
  nonceHeader: string | undefined;
  signatureHeader: string | undefined;
  rawBody: string;
  replayCache: ReplayProtectionCache;
}): { ok: boolean; error?: string } {
  const {
    secret,
    timestampHeader,
    nonceHeader,
    signatureHeader,
    rawBody,
    replayCache,
  } = params;

  if (!timestampHeader || !signatureHeader) {
    return { ok: false, error: 'Missing required signature or timestamp headers.' };
  }

  const tsSeconds = Number(timestampHeader);
  if (!Number.isFinite(tsSeconds)) {
    return { ok: false, error: 'Invalid request timestamp.' };
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - tsSeconds) > 300) {
    return { ok: false, error: 'Request timestamp outside 5-minute replay window.' };
  }

  const cleanedSig = signatureHeader.replace(/^sha256=/i, '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanedSig)) {
    return { ok: false, error: 'Malformed HMAC signature.' };
  }

  const expected = computeHmacSignature(secret, timestampHeader, rawBody);
  if (!safeCompareHex(cleanedSig, expected)) {
    return { ok: false, error: 'Invalid webhook HMAC signature.' };
  }

  const replayKey = nonceHeader?.trim()
    ? `nonce:${nonceHeader.trim()}`
    : `sig:${timestampHeader}:${cleanedSig}`;

  if (!replayCache.consume(replayKey)) {
    return { ok: false, error: 'Replay detected: request nonce already consumed.' };
  }

  return { ok: true };
}

export class ReplayProtectionCache {
  private entries = new Map<string, number>();
  private readonly ttlMs: number;

  constructor(ttlMs = 10 * 60 * 1000) {
    this.ttlMs = ttlMs;
  }

  consume(key: string): boolean {
    this.prune();
    if (this.entries.has(key)) {
      return false;
    }
    this.entries.set(key, Date.now() + this.ttlMs);
    return true;
  }

  has(key: string): boolean {
    this.prune();
    return this.entries.has(key);
  }

  private prune(): void {
    const now = Date.now();
    if (this.entries.size > 5000) {
      for (const [k, exp] of this.entries.entries()) {
        if (exp <= now) {
          this.entries.delete(k);
        }
      }
    }
  }
}

export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  allow(key: string): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const history = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);

    if (history.length >= this.maxRequests) {
      const oldest = history[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + this.windowMs - now) / 1000)
      );
      this.buckets.set(key, history);
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    history.push(now);
    this.buckets.set(key, history);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - history.length),
      retryAfterSeconds: 0,
    };
  }
}
