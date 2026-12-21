/**
 * Background service worker for LedgerOps Gmail Pipelines (v2.1.1 — Hardened HMAC Signed).
 * Strictly validates deployed Apps Script /exec URLs, signs every request with HMAC-SHA256,
 * timestamp, and one-time nonce, and returns structured error codes without exposing tokens.
 */

const ALLOWED_HOST = 'script.google.com';
const EXEC_PATH_RE = /^(?:\/a\/macros\/[A-Za-z0-9.-]+)?\/macros\/s\/[A-Za-z0-9_-]{10,}\/exec$/;
const REQUEST_TIMEOUT_MS = 30000;
const MIN_TOKEN_LENGTH = 24;

function validateUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Web App URL is required.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid Web App URL format.');
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== ALLOWED_HOST) {
    throw new Error('Web App URL must start with https://script.google.com/');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Web App URL must not contain credentials, query parameters, or fragments.');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new Error('Web App URL must use the standard HTTPS port.');
  }
  if (!EXEC_PATH_RE.test(parsed.pathname)) {
    throw new Error('Web App URL must end with /macros/s/<deploymentId>/exec (not the editor URL).');
  }
  return `https://script.google.com${parsed.pathname}`;
}

function bytesToHex(buffer) {
  const bytes = new Uint8Array(buffer);
  const out = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[i].toString(16).padStart(2, '0');
  }
  return out.join('');
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text || ''));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(digest);
}

async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(String(message)));
  return bytesToHex(sig);
}

function makeNonce() {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function redactSecret(msg, secret) {
  let clean = String(msg || '').slice(0, 500);
  if (secret && secret.length >= 6) {
    clean = clean.split(secret).join('[REDACTED]');
  }
  return clean.replace(/\b[0-9a-f]{40,}\b/gi, '[REDACTED_HEX]');
}

async function buildSignedEnvelope(token, action, payloadObj) {
  const ts = String(Date.now());
  const nonce = makeNonce();
  const payloadJson = JSON.stringify(payloadObj && typeof payloadObj === 'object' ? payloadObj : {});
  const bodyHash = await sha256Hex(payloadJson);
  const canonical = `${action}\n${ts}\n${nonce}\n${bodyHash}`;
  const sig = await hmacSha256Hex(token, canonical);
  return { action, ts, nonce, payloadJson, sig };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== 'GAS_REQUEST') {
    return false;
  }

  (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const token = String(message.token || '').trim();

    try {
      const url = validateUrl(message.url);
      const action = String(message.action || 'ping').trim();
      if (!token || token.length < MIN_TOKEN_LENGTH || /\s/.test(token)) {
        const err = new Error(
          `SECRET_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters with no whitespace.`
        );
        err.code = 'TOKEN_TOO_SHORT';
        throw err;
      }

      const envelope = await buildSignedEnvelope(token, action, message.payload || {});

      // text/plain avoids CORS preflight redirects on Google Apps Script Web Apps
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify(envelope),
        redirect: 'follow',
        signal: controller.signal,
      });

      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      const text = await response.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        const err = new Error(
          contentType.includes('text/html') || text.trim().startsWith('<')
            ? 'Apps Script returned HTML instead of JSON. Verify deployment is "Execute as: Me", "Who has access: Anyone", and you used the /exec URL.'
            : `Apps Script HTTP error (${response.status}).`
        );
        err.code = 'NON_JSON_RESPONSE';
        throw err;
      }

      const isOk = Boolean(data && data.ok !== false);
      sendResponse({
        ok: isOk,
        status: response.status,
        code: !isOk && data && data.code ? String(data.code) : undefined,
        data,
        error: !isOk ? redactSecret((data && data.error) || 'Apps Script returned an error.', token) : undefined,
      });
    } catch (err) {
      const isAbort = err && err.name === 'AbortError';
      sendResponse({
        ok: false,
        code: isAbort ? 'TIMEOUT' : (err && err.code ? String(err.code) : 'NETWORK_ERROR'),
        error: isAbort
          ? 'Request timed out after 30s. If scheduling a campaign, wait and refresh Campaigns before retrying to avoid duplicates.'
          : redactSecret(err && err.message ? err.message : String(err), token),
      });
    } finally {
      clearTimeout(timer);
    }
  })();

  return true;
});
