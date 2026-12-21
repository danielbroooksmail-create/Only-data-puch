import http from 'node:http';
import https from 'node:https';
import { decryptSecret } from './credentials.ts';
import { recordIntegrationAudit } from './event-log.ts';
import type {
  IntegrationStateStore,
  InternalIntegrationEvent,
  WebhookSubscriptionRecord,
} from './types.ts';
import { computeHmacSignature } from './validation.ts';
import { validateWebhookUrlWithDns, type ResolvedAddress } from '../../server/security.ts';

export interface OutboundDeliveryResult {
  subscriptionId: string;
  delivered: boolean;
  attempts: number;
  statusCode?: number;
  error?: string;
}

const RETRY_DELAYS_MS = [250, 750, 1750];
const MAX_REDIRECT_HOPS = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface PinnedHttpResponse {
  status: number;
  ok: boolean;
  location?: string;
}

export function sendPinnedRequest(
  targetUrl: URL,
  pinnedAddresses: ResolvedAddress[],
  options: { method: string; headers: Record<string, string>; body?: string; timeoutMs: number }
): Promise<PinnedHttpResponse> {
  return new Promise((resolve, reject) => {
    const primary = pinnedAddresses[0];
    if (!primary) {
      reject(new Error('Blocked webhook delivery: no validated IP address available.'));
      return;
    }
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const hostname = targetUrl.hostname.replace(/^\[|\]$/g, '');
    const bodyText = options.body ?? '';
    const hasBody = bodyText.length > 0 && options.method !== 'GET' && options.method !== 'HEAD';
    const requestHeaders: Record<string, string> = {
      ...options.headers,
      Host: targetUrl.host,
    };
    if (hasBody) {
      requestHeaders['Content-Length'] = String(Buffer.byteLength(bodyText, 'utf8'));
    } else {
      delete requestHeaders['Content-Length'];
      delete requestHeaders['content-length'];
    }
    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname,
        port: targetUrl.port ? Number(targetUrl.port) : isHttps ? 443 : 80,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: options.method,
        headers: requestHeaders,
        servername: isHttps ? hostname : undefined,
        lookup: (_host, opts, cb) => {
          const reqFamily =
            typeof opts === 'number'
              ? opts
              : typeof opts === 'object' && opts && (opts.family === 4 || opts.family === 6)
                ? opts.family
                : 0;
          const matches =
            reqFamily === 4 || reqFamily === 6
              ? pinnedAddresses.filter((r) => r.family === reqFamily)
              : pinnedAddresses;
          const list = matches.length > 0 ? matches : pinnedAddresses;
          if (typeof opts === 'object' && opts && opts.all) {
            cb(null, list.map((r) => ({ address: r.address, family: r.family })));
          } else {
            const chosen = list[0];
            cb(null, chosen.address, chosen.family);
          }
        },
        timeout: options.timeoutMs,
      },
      (res) => {
        // Drain response body so socket closes cleanly
        res.resume();
        const status = res.statusCode ?? 0;
        const locationHeader = res.headers.location;
        resolve({
          status,
          ok: status >= 200 && status < 300,
          location: typeof locationHeader === 'string' ? locationHeader : undefined,
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Webhook delivery timed out.'));
    });
    req.on('error', reject);
    if (hasBody) {
      req.write(bodyText);
    }
    req.end();
  });
}

export async function fetchWithValidatedRedirects(
  initialUrl: URL,
  initialAddresses: ResolvedAddress[],
  options: { method: string; headers: Record<string, string>; body: string; timeoutMs: number },
  validateUrlFn: typeof validateWebhookUrlWithDns = validateWebhookUrlWithDns
): Promise<PinnedHttpResponse> {
  let currentUrl = initialUrl;
  let currentAddresses = initialAddresses;
  let currentMethod = options.method;
  let currentBody: string | undefined = options.body;
  let currentHeaders: Record<string, string> = { ...options.headers };
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const res = await sendPinnedRequest(currentUrl, currentAddresses, {
      method: currentMethod,
      headers: currentHeaders,
      body: currentBody,
      timeoutMs: options.timeoutMs,
    });
    if (res.status >= 300 && res.status < 400) {
      if (!res.location) {
        return res;
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error('Blocked webhook redirect: too many redirects.');
      }
      let nextRaw: string;
      try {
        nextRaw = new URL(res.location, currentUrl).toString();
      } catch {
        throw new Error('Blocked webhook redirect: malformed Location header.');
      }
      const nextCheck = await validateUrlFn(nextRaw, { allowLocalInDev: false });
      if (!nextCheck.valid || !nextCheck.url || !nextCheck.resolvedAddresses?.length) {
        throw new Error(`Blocked webhook redirect (${nextCheck.error ?? 'unsafe target'}).`);
      }
      if (nextCheck.url.origin !== currentUrl.origin) {
        delete currentHeaders['X-LedgerOps-Signature'];
        delete currentHeaders['X-LedgerOps-Timestamp'];
      }
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        currentMethod = 'GET';
        currentBody = undefined;
        delete currentHeaders['Content-Type'];
        delete currentHeaders['content-type'];
      }
      currentUrl = nextCheck.url;
      currentAddresses = nextCheck.resolvedAddresses;
      continue;
    }
    return res;
  }
  throw new Error('Blocked webhook redirect: exceeded maximum hops.');
}

export async function postSignedWebhookWithRetry(
  store: IntegrationStateStore,
  subscription: WebhookSubscriptionRecord,
  event: InternalIntegrationEvent,
  persist: () => void
): Promise<OutboundDeliveryResult> {
  const urlCheck = await validateWebhookUrlWithDns(subscription.targetUrl, {
    allowLocalInDev: false,
  });
  if (!urlCheck.valid || !urlCheck.url || !urlCheck.resolvedAddresses?.length) {
    subscription.failureCount += 1;
    recordIntegrationAudit(store, {
      provider: subscription.provider,
      action: 'webhook.delivery_blocked',
      status: 'error',
      message: `Blocked outbound webhook delivery (${urlCheck.error ?? 'invalid URL'}).`,
    });
    persist();
    return {
      subscriptionId: subscription.id,
      delivered: false,
      attempts: 0,
      error: urlCheck.error ?? 'Invalid webhook URL.',
    };
  }

  const bodyString = JSON.stringify({
    id: event.id,
    event: event.event,
    source: event.source,
    siteId: event.siteId,
    timestamp: event.timestamp,
    data: event.data,
  });

  const secret = subscription.encryptedSigningSecret
    ? decryptSecret(subscription.encryptedSigningSecret)
    : null;

  let lastError = 'Delivery failed';
  let lastStatus: number | undefined;

  for (let attempt = 1; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    const ts = String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'LedgerOps-Integrations/1.0',
      'X-LedgerOps-Event': event.event,
      'X-LedgerOps-Timestamp': ts,
    };
    if (secret) {
      headers['X-LedgerOps-Signature'] = `sha256=${computeHmacSignature(secret, ts, bodyString)}`;
    }

    try {
      const res = await fetchWithValidatedRedirects(
        urlCheck.url,
        urlCheck.resolvedAddresses,
        {
          method: 'POST',
          headers,
          body: bodyString,
          timeoutMs: 6000,
        }
      );
      lastStatus = res.status;

      if (res.ok) {
        subscription.lastDeliveredAt = new Date().toISOString();
        subscription.failureCount = 0;
        persist();
        return {
          subscriptionId: subscription.id,
          delivered: true,
          attempts: attempt,
          statusCode: res.status,
        };
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Network error';
    }

    if (attempt < RETRY_DELAYS_MS.length) {
      await sleep(RETRY_DELAYS_MS[attempt - 1]);
    }
  }

  subscription.failureCount += 1;
  recordIntegrationAudit(store, {
    provider: subscription.provider,
    action: 'webhook.delivery_failed',
    status: 'error',
    message: `Webhook delivery failed after ${RETRY_DELAYS_MS.length} attempts (${lastError}).`,
  });
  persist();

  return {
    subscriptionId: subscription.id,
    delivered: false,
    attempts: RETRY_DELAYS_MS.length,
    statusCode: lastStatus,
    error: lastError,
  };
}
