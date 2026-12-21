import dns from 'node:dns';
import type { Request } from 'express';
import sanitizeHtml from 'sanitize-html';
import {
  isPrivateOrLoopbackHost,
  validateExternalWebhookUrl,
} from '../src/integrations/validation.ts';

/**
 * Parses TRUST_PROXY environment configuration safely for Express.
 * Defaults to 1 (single reverse-proxy hop, e.g. Cloud Run / AI Studio).
 * Supports 'false'/'0', integer hop counts, or comma-separated IP/CIDR allowlists.
 */
export function parseTrustProxySetting(
  raw: string | undefined
): boolean | number | string | string[] {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return 1;
  const lower = value.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') {
    return false;
  }
  if (lower === 'true') {
    // Reject unbounded trust proxy=true in favor of explicit single hop
    return 1;
  }
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    return Number.isInteger(hops) && hops >= 0 && hops <= 10 ? hops : 1;
  }
  const list = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length === 1) return list[0];
  return list.length > 1 ? list : 1;
}

/**
 * Returns the trustworthy client IP derived by Express via its configured
 * `trust proxy` setting, instead of blindly parsing the leftmost X-Forwarded-For entry.
 */
export function getTrustedClientIp(req: Request): string {
  const ip = typeof req.ip === 'string' ? req.ip.trim() : '';
  if (ip) return ip;
  return req.socket?.remoteAddress || '';
}

export interface LoginRateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  scope?: 'email_ip' | 'ip';
}

export interface LoginRateLimiter {
  check(email: string, ip: string): LoginRateLimitResult;
  recordFailure(email: string, ip: string): LoginRateLimitResult;
  clearEmailForIp(email: string, ip: string): void;
  cleanup(): void;
}

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_EMAIL_IP_MAX = 5;
const DEFAULT_IP_MAX = 20;

export function createLoginRateLimiter(options?: {
  windowMs?: number;
  maxPerEmailIp?: number;
  maxPerIp?: number;
}): LoginRateLimiter {
  const windowMs = options?.windowMs ?? DEFAULT_WINDOW_MS;
  const maxPerEmailIp = options?.maxPerEmailIp ?? DEFAULT_EMAIL_IP_MAX;
  const maxPerIp = options?.maxPerIp ?? DEFAULT_IP_MAX;

  const emailIpFailures = new Map<string, number[]>();
  const ipFailures = new Map<string, number[]>();

  function pruneList(list: number[] | undefined, now: number): number[] {
    if (!list || list.length === 0) return [];
    const cutoff = now - windowMs;
    return list.filter((ts) => ts > cutoff);
  }

  function retryAfterFrom(timestamps: number[], maxAllowed: number, now: number): number {
    if (timestamps.length < maxAllowed) return 0;
    const oldestRelevant = timestamps[timestamps.length - maxAllowed];
    const remainingMs = oldestRelevant + windowMs - now;
    return Math.max(1, Math.ceil(remainingMs / 1000));
  }

  function cleanup(): void {
    const now = Date.now();
    for (const [k, list] of emailIpFailures.entries()) {
      const pruned = pruneList(list, now);
      if (pruned.length === 0) emailIpFailures.delete(k);
      else emailIpFailures.set(k, pruned);
    }
    for (const [k, list] of ipFailures.entries()) {
      const pruned = pruneList(list, now);
      if (pruned.length === 0) ipFailures.delete(k);
      else ipFailures.set(k, pruned);
    }
  }

  function makeEmailIpKey(email: string, ip: string): string {
    return `${String(email || '').trim().toLowerCase()}|${String(ip || 'unknown').trim()}`;
  }

  function makeIpKey(ip: string): string {
    return String(ip || 'unknown').trim() || 'unknown';
  }

  return {
    check(email: string, ip: string): LoginRateLimitResult {
      const now = Date.now();
      const eKey = makeEmailIpKey(email, ip);
      const iKey = makeIpKey(ip);
      const eList = pruneList(emailIpFailures.get(eKey), now);
      const iList = pruneList(ipFailures.get(iKey), now);
      if (eList.length > 0) emailIpFailures.set(eKey, eList);
      else emailIpFailures.delete(eKey);
      if (iList.length > 0) ipFailures.set(iKey, iList);
      else ipFailures.delete(iKey);

      const ipRetry = retryAfterFrom(iList, maxPerIp, now);
      if (ipRetry > 0) {
        return { allowed: false, retryAfterSeconds: ipRetry, scope: 'ip' };
      }
      const emailRetry = retryAfterFrom(eList, maxPerEmailIp, now);
      if (emailRetry > 0) {
        return { allowed: false, retryAfterSeconds: emailRetry, scope: 'email_ip' };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },
    recordFailure(email: string, ip: string): LoginRateLimitResult {
      cleanup();
      const now = Date.now();
      const eKey = makeEmailIpKey(email, ip);
      const iKey = makeIpKey(ip);
      const eList = pruneList(emailIpFailures.get(eKey), now);
      const iList = pruneList(ipFailures.get(iKey), now);
      eList.push(now);
      iList.push(now);
      emailIpFailures.set(eKey, eList);
      ipFailures.set(iKey, iList);

      const ipRetry = retryAfterFrom(iList, maxPerIp, now);
      if (ipRetry > 0) {
        return { allowed: false, retryAfterSeconds: ipRetry, scope: 'ip' };
      }
      const emailRetry = retryAfterFrom(eList, maxPerEmailIp, now);
      if (emailRetry > 0) {
        return { allowed: false, retryAfterSeconds: emailRetry, scope: 'email_ip' };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },
    clearEmailForIp(email: string, ip: string): void {
      emailIpFailures.delete(makeEmailIpKey(email, ip));
    },
    cleanup,
  };
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/**
 * Validates an outbound webhook URL syntactically and resolves DNS records to
 * block hostnames pointing at loopback, private, link-local, or metadata IPs.
 * Returns the validated resolved addresses so callers can pin outbound sockets
 * and eliminate DNS rebinding / TOCTOU races.
 */
export async function validateWebhookUrlWithDns(
  rawUrl: string,
  options?: { allowLocalInDev?: boolean; skipDns?: boolean }
): Promise<{
  valid: boolean;
  url?: URL;
  resolvedAddresses?: ResolvedAddress[];
  error?: string;
}> {
  const base = validateExternalWebhookUrl(rawUrl, options?.allowLocalInDev ?? false);
  if (!base.valid || !base.url) {
    return base;
  }
  if (options?.skipDns) {
    return base;
  }
  const hostname = base.url.hostname.replace(/^\[|\]$/g, '');
  if (isPrivateOrLoopbackHost(hostname)) {
    return {
      valid: false,
      error: 'Loopback, private, and link-local addresses are blocked.',
    };
  }
  try {
    const resolved = await dns.promises.lookup(hostname, { all: true, verbatim: true });
    if (!resolved || resolved.length === 0) {
      return { valid: false, error: 'Webhook hostname could not be resolved.' };
    }
    const safeAddresses: ResolvedAddress[] = [];
    for (const record of resolved) {
      if (isPrivateOrLoopbackHost(record.address)) {
        return {
          valid: false,
          error: 'Webhook hostname resolves to a private, loopback, or link-local IP address.',
        };
      }
      safeAddresses.push({
        address: record.address,
        family: record.family === 6 ? 6 : 4,
      });
    }
    return { ...base, resolvedAddresses: safeAddresses };
  } catch {
    return { valid: false, error: 'Webhook hostname DNS resolution failed.' };
  }
}

const SERVER_ALLOWED_HTML_TAGS = [
  'a',
  'b',
  'blockquote',
  'br',
  'div',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'hr',
  'i',
  'li',
  'ol',
  'p',
  's',
  'span',
  'strike',
  'strong',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
];

const SERVER_NON_TEXT_TAGS = [
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'template',
  'noscript',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'meta',
  'link',
  'base',
];

const SAFE_CSS_VALUE_RE = /^(?!.*(?:url\s*\(|expression\s*\(|javascript:|vbscript:|behavior:|@import)).+$/i;

const SERVER_ALLOWED_STYLES: sanitizeHtml.IOptions['allowedStyles'] = {
  '*': {
    color: [SAFE_CSS_VALUE_RE],
    'background-color': [SAFE_CSS_VALUE_RE],
    'font-weight': [SAFE_CSS_VALUE_RE],
    'font-style': [SAFE_CSS_VALUE_RE],
    'font-size': [SAFE_CSS_VALUE_RE],
    'font-family': [SAFE_CSS_VALUE_RE],
    'text-align': [/^(?:left|center|right|justify)$/i],
    'text-decoration': [SAFE_CSS_VALUE_RE],
    'line-height': [SAFE_CSS_VALUE_RE],
  },
};

function normalizeSafeRel(rawRel: string | undefined): string {
  if (!rawRel) return '';
  return rawRel
    .toLowerCase()
    .split(/\s+/)
    .filter((r) => r === 'noopener' || r === 'noreferrer' || r === 'nofollow')
    .join(' ');
}

function normalizeBoundedSpan(rawVal: string | undefined): string | undefined {
  if (!rawVal) return undefined;
  const n = Number.parseInt(rawVal, 10);
  if (!Number.isFinite(n) || n < 1 || n > 100) return undefined;
  return String(n);
}

/**
 * Parser-based allowlist HTML sanitizer (powered by sanitize-html / htmlparser2)
 * for email template storage on the server. Strips dangerous elements and their
 * content, inline event handlers, unsafe URL schemes (including entity-obfuscated
 * javascript:/vbscript:/data: links), SVG/math/iframe/embedded content, and unsafe
 * CSS declarations while preserving legitimate email formatting.
 */
export function sanitizeScriptHtmlAllowlist(raw: string, maxLength = 100_000): string {
  if (!raw || typeof raw !== 'string') return '';
  const input = raw.slice(0, maxLength);

  const cleaned = sanitizeHtml(input, {
    allowedTags: SERVER_ALLOWED_HTML_TAGS,
    allowedAttributes: {
      a: ['href', 'title', 'target', 'rel', 'style'],
      td: ['colspan', 'rowspan', 'align', 'style', 'title'],
      th: ['colspan', 'rowspan', 'align', 'style', 'title'],
      table: ['align', 'style', 'title'],
      p: ['align', 'style', 'title'],
      div: ['align', 'style', 'title'],
      h1: ['align', 'style', 'title'],
      h2: ['align', 'style', 'title'],
      h3: ['align', 'style', 'title'],
      h4: ['align', 'style', 'title'],
      '*': ['style', 'title'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: {
      a: ['http', 'https', 'mailto'],
    },
    allowProtocolRelative: false,
    allowedStyles: SERVER_ALLOWED_STYLES,
    disallowedTagsMode: 'discard',
    nonTextTags: SERVER_NON_TEXT_TAGS,
    parseStyleAttributes: true,
    transformTags: {
      a: (_tagName, attribs) => {
        const next: sanitizeHtml.Attributes = {};
        if (attribs.href) next.href = attribs.href;
        if (attribs.title) next.title = attribs.title.slice(0, 200);
        if (attribs.style) next.style = attribs.style;
        const target = (attribs.target || '').trim().toLowerCase();
        if (target === '_blank') {
          next.target = '_blank';
          next.rel = 'noopener noreferrer';
        } else if (target === '_self') {
          next.target = '_self';
          const safeRel = normalizeSafeRel(attribs.rel);
          if (safeRel) next.rel = safeRel;
        } else {
          const safeRel = normalizeSafeRel(attribs.rel);
          if (safeRel) next.rel = safeRel;
        }
        return { tagName: 'a', attribs: next };
      },
      '*': (tagName, attribs) => {
        const next: sanitizeHtml.Attributes = { ...attribs };
        if (next.title) next.title = next.title.slice(0, 200);
        if (next.align) {
          const align = next.align.trim().toLowerCase();
          if (align === 'left' || align === 'center' || align === 'right' || align === 'justify') {
            next.align = align;
          } else {
            delete next.align;
          }
        }
        if (next.colspan !== undefined) {
          const cs = normalizeBoundedSpan(next.colspan);
          if (cs) next.colspan = cs;
          else delete next.colspan;
        }
        if (next.rowspan !== undefined) {
          const rs = normalizeBoundedSpan(next.rowspan);
          if (rs) next.rowspan = rs;
          else delete next.rowspan;
        }
        return { tagName, attribs: next };
      },
    },
  });

  return cleaned.slice(0, maxLength);
}

const SIMPLE_EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/**
 * Counts how many distinct recipient email addresses are present in a cell value
 * (handling comma- or semicolon-separated lists) for accurate quota estimation.
 */
export function countEmailRecipients(rawCellValue: string): number {
  const trimmed = String(rawCellValue || '').trim();
  if (!trimmed) return 0;
  const parts = trimmed
    .split(/[,;\n]+/)
    .map((part) => {
      const angle = part.match(/<([^>]+)>/);
      return (angle ? angle[1] : part).trim();
    })
    .filter(Boolean);
  const validEmails = new Set(
    parts.filter((p) => SIMPLE_EMAIL_RE.test(p)).map((p) => p.toLowerCase())
  );
  if (validEmails.size > 0) return validEmails.size;
  return 1;
}
