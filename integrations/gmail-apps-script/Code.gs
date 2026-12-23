/**
 * LedgerOps Gmail Mailer — Standalone Google Apps Script Backend (v2.1.1 — Reliability, Security & Data-Integrity Patch)
 *
 * Security & Reliability Architecture in v2.1.1:
 *   1. Durable Atomic Auth & Replay Guard: Signed POST-only requests (doGet disabled), HMAC-SHA256,
 *      5-minute timestamp window, ScriptLock-guarded durable nonce claim (Nonces sheet + CacheService
 *      fast path, zero unlocked cache fallback), 24+ char SECRET_TOKEN, optional READ_ONLY_TOKEN, and
 *      best-effort brute-force lockout (validly signed replays do NOT increment auth_fail_count).
 *   2. Per-Campaign Durable Pause/Cancel Controls: Each campaign intent is stored in its own
 *      ScriptProperties key (PENDING_CTRL_<campaignId>) so concurrent pause/cancel calls for different
 *      campaigns never overwrite each other and reconciliation never erases a newer intent.
 *      Combined lock waits stay well below the 30-second client timeout.
 *   3. Post-Flush Final Send Check: Immediately after SpreadsheetApp.flush() and right before
 *      GmailApp.sendEmail(), re-reconciles pending controls and re-checks live campaign/queue status.
 *      Note: Once GmailApp.sendEmail() begins execution, Gmail submission cannot be retracted.
 *   4. Payload-Bound Campaign Idempotency & Age-Based Retention: Requests sheet binds clientRequestId
 *      to a deterministic SHA-256 payloadHash (returning REQUEST_ID_CONFLICT on mismatch), refuses to
 *      silently re-create on corrupt/truncated JSON, recovers stale IN_PROGRESS requests safely,
 *      prunes by age (default 30 days), and falls back to Campaigns col 24.
 *   5. Partial Queue Write & Orphan Recovery: Interrupted writeMatrixChunked_ cancels already-written
 *      rows so FAILED_CREATE never strands recipients as PENDING; orphaned CREATING campaigns are
 *      automatically recovered and cancelled before sending.
 *   6. Pipeline Locking & Custom-Column Preservation: ScriptLock guards all pipeline mutations;
 *      append mode preserves omitted custom columns on matching _rowId; Date/number values are
 *      normalized before equality checks.
 *   7. Quota Cooldown & Bounded Retries: Enforces quotaResumeAfter (col 25), narrows isQuotaError_,
 *      caps retries (col 26, MAX_QUOTA_RETRIES = 12), and avoids overwriting unrelated lastError values.
 *   8. Symmetric Formula Protection: Reversible apostrophe-doubling preserves intentional leading
 *      apostrophes and + / - email addresses across every sheet write/read path and Gmail send.
 *   9. Safe Trigger Replacement: Creates the replacement trigger BEFORE deleting old triggers.
 *  10. Hardened Sent Mail Reconciliation: Strips repeated Re:/Fwd:/Fw: prefixes, narrows match window,
 *      verifies sender identity when available, and flags MAX_RECONCILE_THREADS ceiling as AMBIGUOUS.
 *  11. Deduplication Scope: Defaults to 'pipeline' (matching v2.1) with explicit opt-in 'account'.
 */

var SCRIPT_VERSION = '2.1.1';

var SHEET_NAMES = {
  PIPELINES: 'Pipelines',
  CAMPAIGNS: 'Campaigns',
  QUEUE: 'SendQueue',
  LOGS: 'ActivityLog',
  REQUESTS: 'Requests',
  NONCES: 'Nonces',
  ARCHIVE: 'SendQueueArchive',
};

var MAX_RUN_MS = 255000; // ~4.25 min safety buffer before Apps Script's 6-min hard limit
var LONG_DELAY_THRESHOLD_SEC = 45; // <=45s sleeps inside run; >45s chains trigger (per campaign)
var WRITE_CHUNK_SIZE = 500;
var TRIGGER_HANDLER = 'processSendQueue';

var MIN_TOKEN_LENGTH = 24;
var MAX_CLOCK_SKEW_MS = 5 * 60 * 1000; // 5 minutes
var NONCE_TTL_SEC = 900; // 15 minutes (2x clock skew + 5m safety buffer)
var NONCE_RETENTION_MS = 20 * 60 * 1000; // 20 minutes for durable Nonces sheet pruning
var NONCE_PRUNE_THRESHOLD = 250;
var AUTH_LOCK_TIMEOUT_MS = 3000; // 3s nonce lock wait
var ACTION_LOCK_TIMEOUT_MS = 9000; // 9s action lock wait (combined max ~12s, safely under 30s client timeout)
var MAX_AUTH_FAILURES = 10;
var AUTH_LOCKOUT_SEC = 15 * 60; // 15 minutes
var STALE_SENDING_MS = 10 * 60 * 1000; // 10 minutes
var STALE_IN_PROGRESS_MS = 10 * 60 * 1000; // 10 minutes
var DEFAULT_QUOTA_RETRY_MINUTES = 60;
var MAX_QUOTA_RETRIES = 12;
var DEFAULT_REQUEST_RETENTION_DAYS = 30;
var RECONCILE_WINDOW_BEFORE_MS = 2 * 60 * 1000;
var DEFAULT_RECONCILE_WINDOW_AFTER_MINUTES = 30;
var MAX_RECONCILE_THREADS = 100;
var RECONCILE_PAGE_SIZE = 25;
var MAX_ROWS_PER_REQUEST = 5000;
var MAX_SUBJECT_LENGTH = 250;
var MAX_SENDER_NAME_LENGTH = 120;
var MAX_BODY_LENGTH = 200000;
var MAX_CAMPAIGN_NAME_LENGTH = 140;

var PROP_LAST_TRIGGER_META = 'LAST_TRIGGER_META_JSON';
var PROP_PENDING_CONTROLS = 'PENDING_CONTROLS_JSON'; // Legacy read-only fallback
var PENDING_CTRL_PREFIX = 'PENDING_CTRL_';
var PROP_QUOTA_RETRY_MINUTES = 'QUOTA_RETRY_MINUTES';
var PROP_REQUEST_RETENTION_DAYS = 'REQUEST_RETENTION_DAYS';
var PROP_RECONCILE_WINDOW_AFTER_MINUTES = 'RECONCILE_WINDOW_AFTER_MINUTES';

var READ_ONLY_ACTIONS = {
  ping: true,
  getDashboardSnapshot: true,
  listPipelines: true,
  getPipeline: true,
  listCampaigns: true,
  getCampaignLogs: true,
  pullSyncResults: true,
};

var ALLOWED_ACTIONS = {
  ping: true,
  getDashboardSnapshot: true,
  listPipelines: true,
  getPipeline: true,
  upsertPipeline: true,
  deletePipeline: true,
  updatePipelineRow: true,
  addPipelineRow: true,
  deletePipelineRow: true,
  scheduleCampaign: true,
  listCampaigns: true,
  getCampaignLogs: true,
  pauseCampaign: true,
  resumeCampaign: true,
  cancelCampaign: true,
  deleteCampaign: true,
  retryFailed: true,
  reconcileUnknown: true,
  runQueueNow: true,
  pullSyncResults: true,
};

var FORMULA_GUARD_RE = /^[\s\u00A0]*[=+\-@\t\r]/;
var ESCAPED_GUARD_RE = /^'+[\s\u00A0]*[=+\-@\t\r]/;

// ---------------------------------------------------------------------------
// Web App Entry Points (Signed POST Only)
// ---------------------------------------------------------------------------

function doGet() {
  return jsonResponse_({
    ok: false,
    code: 'GET_DISABLED',
    error: 'GET requests are disabled. Use HMAC-SHA256 signed POST requests.',
    version: SCRIPT_VERSION,
  });
}

function doPost(e) {
  var envelope = null;
  try {
    var raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '';
    if (!raw || raw.length > 5 * 1024 * 1024) {
      return jsonResponse_({ ok: false, code: 'INVALID_BODY', error: 'Invalid or oversized request body.' });
    }
    envelope = JSON.parse(raw);
  } catch (err) {
    return jsonResponse_({ ok: false, code: 'INVALID_JSON', error: 'Invalid JSON body.' });
  }
  return handleRequest_(envelope);
}

function handleRequest_(envelope) {
  try {
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      return jsonResponse_({ ok: false, code: 'INVALID_ENVELOPE', error: 'Invalid request envelope.' });
    }

    var action = String(envelope.action || '').trim();
    if (!ALLOWED_ACTIONS[action]) {
      return jsonResponse_({ ok: false, code: 'DISALLOWED_ACTION', error: 'Unknown or disallowed action.' });
    }

    var authResult = verifyRequestAuth_(envelope, action);
    if (!authResult.ok) {
      return jsonResponse_({ ok: false, code: authResult.code || 'UNAUTHORIZED', error: authResult.error });
    }

    var payload = {};
    if (typeof envelope.payloadJson === 'string' && envelope.payloadJson.length > 0) {
      try {
        var parsedPayload = JSON.parse(envelope.payloadJson);
        if (parsedPayload && typeof parsedPayload === 'object' && !Array.isArray(parsedPayload)) {
          payload = parsedPayload;
        } else {
          return jsonResponse_({ ok: false, code: 'INVALID_PAYLOAD', error: 'payloadJson must decode to a JSON object.' });
        }
      } catch (_) {
        return jsonResponse_({ ok: false, code: 'INVALID_PAYLOAD', error: 'Malformed payloadJson.' });
      }
    }

    // If pause/cancel passed HMAC verification while ScriptLock was busy, bypass non-atomic nonce
    // fallback and route directly into the separate idempotent per-campaign control store.
    if (authResult.controlIntentOnly) {
      var ctrlCid = String(payload.campaignId || '').trim();
      var ctrlStatus = action === 'cancelCampaign' ? 'CANCELLED' : 'PAUSED';
      if (!ctrlCid) {
        return jsonResponse_({ ok: false, error: 'campaignId is required.' });
      }
      savePendingControl_(ctrlCid, ctrlStatus);
      setCampaignControlStamp_(ctrlCid, ctrlStatus);
      return jsonResponse_({
        ok: false,
        code: 'LOCK_TIMEOUT_QUEUED_INTENT',
        campaignId: ctrlCid,
        status: ctrlStatus,
        pendingSync: true,
        error: 'Campaign queue is currently busy. Your ' + ctrlStatus + ' intent has been durably queued and will be applied automatically before the next send.',
      });
    }

    var ss = getOrCreateSpreadsheet_();

    switch (action) {
      case 'ping':
        return jsonResponse_(buildPingResult_(ss, authResult.scope));

      case 'getDashboardSnapshot':
        return jsonResponse_(buildDashboardSnapshot_(ss, authResult.scope));

      case 'listPipelines':
        return jsonResponse_({ ok: true, pipelines: listPipelines_(ss) });

      case 'getPipeline':
        return jsonResponse_(getPipeline_(ss, String(payload.pipelineId || '')));

      case 'upsertPipeline':
        return jsonResponse_(upsertPipeline_(ss, payload));

      case 'deletePipeline':
        return jsonResponse_(deletePipeline_(ss, String(payload.pipelineId || ''), payload.force === true));

      case 'updatePipelineRow':
        return jsonResponse_(updatePipelineRow_(ss, payload));

      case 'addPipelineRow':
        return jsonResponse_(addPipelineRow_(ss, payload));

      case 'deletePipelineRow':
        return jsonResponse_(deletePipelineRow_(ss, payload));

      case 'scheduleCampaign':
        return jsonResponse_(scheduleCampaign_(ss, payload));

      case 'listCampaigns':
        return jsonResponse_({
          ok: true,
          version: SCRIPT_VERSION,
          campaigns: listCampaigns_(ss),
          remainingQuota: safeRemainingQuota_(),
          activeTriggers: countQueueTriggers_(),
          triggerTiming: getTriggerMeta_(),
        });

      case 'getCampaignLogs':
        return jsonResponse_(getCampaignLogs_(ss, String(payload.campaignId || '')));

      case 'pauseCampaign':
        return jsonResponse_(setCampaignStatusLocked_(ss, String(payload.campaignId || ''), 'PAUSED', ''));

      case 'resumeCampaign':
        return jsonResponse_(resumeCampaignLocked_(ss, String(payload.campaignId || '')));

      case 'cancelCampaign':
        return jsonResponse_(cancelCampaignLocked_(ss, String(payload.campaignId || '')));

      case 'deleteCampaign':
        return jsonResponse_(deleteCampaignLocked_(ss, String(payload.campaignId || '')));

      case 'retryFailed':
        return jsonResponse_(retryFailedCampaignItemsLocked_(
          ss,
          String(payload.campaignId || ''),
          payload.includeUnknown === true
        ));

      case 'reconcileUnknown':
        return jsonResponse_(reconcileUnknownItemsLocked_(ss, String(payload.campaignId || '')));

      case 'runQueueNow':
        var runRes = processSendQueue();
        return jsonResponse_({ ok: true, result: runRes });

      case 'pullSyncResults':
        return jsonResponse_(pullSyncResults_(ss, String(payload.pipelineId || '')));

      default:
        return jsonResponse_({ ok: false, code: 'UNKNOWN_ACTION', error: 'Unknown action.' });
    }
  } catch (err) {
    var msg = redactSecretMessage_(String(err && err.message ? err.message : err));
    try {
      logActivity_(getOrCreateSpreadsheet_(), 'ERROR', 'handleRequest', msg);
    } catch (_) {}
    return jsonResponse_({ ok: false, code: 'INTERNAL_ERROR', error: msg });
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ---------------------------------------------------------------------------
// Security: Atomic HMAC-SHA256 Signing, Durable Replay Protection & Lockout
// ---------------------------------------------------------------------------

function bytesToHex_(bytes) {
  var hex = [];
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex.push((b < 16 ? '0' : '') + b.toString(16));
  }
  return hex.join('');
}

function sha256Hex_(input) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(input || ''), Utilities.Charset.UTF_8);
  return bytesToHex_(digest);
}

function hmacSha256Hex_(secret, message) {
  var sigBytes = Utilities.computeHmacSha256Signature(
    String(message || ''),
    String(secret || ''),
    Utilities.Charset.UTF_8
  );
  return bytesToHex_(sigBytes);
}

function timingSafeEqual_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (!sa || !sb || sa.length !== sb.length) return false;
  var mismatch = 0;
  for (var i = 0; i < sa.length; i++) {
    mismatch |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return mismatch === 0;
}

function redactSecretMessage_(message) {
  var clean = String(message || '').slice(0, 600);
  try {
    var props = PropertiesService.getScriptProperties();
    var sec = String(props.getProperty('SECRET_TOKEN') || '').trim();
    var ro = String(props.getProperty('READ_ONLY_TOKEN') || '').trim();
    if (sec && sec.length >= 6) clean = clean.split(sec).join('[REDACTED]');
    if (ro && ro.length >= 6) clean = clean.split(ro).join('[REDACTED]');
  } catch (_) {}
  return clean.replace(/\b[0-9a-f]{40,}\b/gi, '[REDACTED_HEX]');
}

function buildCanonicalString_(action, tsStr, nonce, payloadJson) {
  return String(action || '') + '\n' + String(tsStr || '') + '\n' + String(nonce || '') + '\n' + sha256Hex_(String(payloadJson || '{}'));
}

function verifyHmacSignature_(secret, action, tsStr, nonce, payloadJson, providedSigHex) {
  if (!secret || secret.length < MIN_TOKEN_LENGTH) return false;
  var sig = String(providedSigHex || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sig)) return false;
  var canonical = buildCanonicalString_(action, tsStr, nonce, payloadJson);
  var expected = hmacSha256Hex_(secret, canonical);
  return timingSafeEqual_(expected, sig);
}

/**
 * Best-effort brute-force failure counter.
 * Note: Called only for invalid/malformed/expired auth attempts (never for validly signed replays).
 * Uses a brief non-blocking ScriptLock attempt when available; falls back to best-effort cache update
 * because Google Apps Script has no lock-free atomic INCR primitive in CacheService.
 */
function recordAuthFailure_(cache) {
  var lock = null;
  var held = false;
  try {
    lock = LockService.getScriptLock();
    held = lock.tryLock(500);
  } catch (_) {
    held = false;
  }
  try {
    var count = Number(cache.get('auth_fail_count') || 0) + 1;
    if (count >= MAX_AUTH_FAILURES) {
      cache.put('auth_lock_until', String(Date.now() + AUTH_LOCKOUT_SEC * 1000), AUTH_LOCKOUT_SEC);
      cache.put('auth_fail_count', '0', AUTH_LOCKOUT_SEC);
      try {
        var ss = getOrCreateSpreadsheet_();
        logActivity_(ss, 'WARN', 'authLockout', 'Too many failed auth attempts. Temporarily locked for 15 minutes.');
      } catch (_) {}
    } else {
      cache.put('auth_fail_count', String(count), AUTH_LOCKOUT_SEC);
    }
  } catch (_) {} finally {
    if (held && lock) {
      try { lock.releaseLock(); } catch (_) {}
    }
  }
}

/**
 * Durably checks and claims a nonce inside the caller's ScriptLock.
 * Uses CacheService as a fast path and the Nonces sheet as durable backing storage
 * so early cache eviction cannot permit replay inside the timestamp window.
 */
function claimNonceDurable_(cache, nonceKey, action) {
  var nowMs = Date.now();
  var expiresAtMs = nowMs + NONCE_RETENTION_MS;

  if (cache.get(nonceKey)) {
    return { ok: false, replay: true };
  }

  var ss = getOrCreateSpreadsheet_();
  var nSheet = ensureSheetWithHeaders_(ss, SHEET_NAMES.NONCES, [
    'nonceKey', 'expiresAtMs', 'action', 'createdAt'
  ]);

  var lastRow = nSheet.getLastRow();
  var existingRows = [];
  if (lastRow >= 2) {
    existingRows = nSheet.getRange(2, 1, lastRow - 1, 4).getValues();
    for (var i = existingRows.length - 1; i >= 0; i--) {
      var rowKey = String(existingRows[i][0] || '');
      var rowExp = Number(existingRows[i][1] || 0);
      if (rowKey === nonceKey && (!rowExp || rowExp > nowMs)) {
        try { cache.put(nonceKey, '1', NONCE_TTL_SEC); } catch (_) {}
        return { ok: false, replay: true };
      }
    }
  }

  var newRow = [nonceKey, String(expiresAtMs), safeTextCell_(action), new Date(nowMs).toISOString()];
  if (existingRows.length >= NONCE_PRUNE_THRESHOLD) {
    var kept = [];
    for (var k = 0; k < existingRows.length; k++) {
      var expMs = Number(existingRows[k][1] || 0);
      if (expMs > nowMs) {
        kept.push([String(existingRows[k][0] || ''), String(expMs), String(existingRows[k][2] || ''), String(existingRows[k][3] || '')]);
      }
    }
    kept.push(newRow);
    nSheet.clearContents();
    var hRange = nSheet.getRange(1, 1, 1, 4);
    hRange.setNumberFormat('@');
    hRange.setValues([['nonceKey', 'expiresAtMs', 'action', 'createdAt']]);
    nSheet.setFrozenRows(1);
    writeMatrixChunked_(nSheet, 2, 1, kept, true);
  } else {
    var nextRow = nSheet.getLastRow() + 1;
    var r = nSheet.getRange(nextRow, 1, 1, 4);
    r.setNumberFormat('@');
    r.setValues([newRow]);
  }

  try {
    cache.put(nonceKey, '1', NONCE_TTL_SEC);
  } catch (_) {}
  return { ok: true };
}

function verifyRequestAuth_(envelope, action) {
  var props = PropertiesService.getScriptProperties();
  var secretToken = String(props.getProperty('SECRET_TOKEN') || '').trim();
  var readOnlyToken = String(props.getProperty('READ_ONLY_TOKEN') || '').trim();

  if (!secretToken) {
    return { ok: false, code: 'TOKEN_MISSING', error: 'SECRET_TOKEN is not set in Project Settings -> Script Properties.' };
  }
  if (secretToken.length < MIN_TOKEN_LENGTH) {
    return {
      ok: false,
      code: 'TOKEN_TOO_SHORT',
      error: 'SECRET_TOKEN is too weak. Set a random secret of at least ' + MIN_TOKEN_LENGTH + ' characters in Script Properties.',
    };
  }

  var cache = CacheService.getScriptCache();
  var lockUntil = Number(cache.get('auth_lock_until') || 0);
  if (lockUntil > Date.now()) {
    var waitSec = Math.ceil((lockUntil - Date.now()) / 1000);
    return { ok: false, code: 'RATE_LIMITED', error: 'Too many failed attempts. Retry in ' + waitSec + 's.' };
  }

  var tsStr = String(envelope.ts || '').trim();
  var nonce = String(envelope.nonce || '').trim();
  var sig = String(envelope.sig || '').trim().toLowerCase();
  var payloadJson = typeof envelope.payloadJson === 'string' ? envelope.payloadJson : '{}';

  if (!/^\d{13}$/.test(tsStr) || nonce.length < 12 || nonce.length > 128 || !/^[0-9a-f]{64}$/.test(sig)) {
    recordAuthFailure_(cache);
    return { ok: false, code: 'UNAUTHORIZED', error: 'Unauthorized: signed HMAC request required (update Chrome Extension & LedgerOps).' };
  }

  var tsMs = Number(tsStr);
  if (!isFinite(tsMs) || Math.abs(Date.now() - tsMs) > MAX_CLOCK_SKEW_MS) {
    recordAuthFailure_(cache);
    return { ok: false, code: 'TIMESTAMP_EXPIRED', error: 'Request timestamp expired or clock skew > 5 minutes.' };
  }

  // Verify HMAC signature before acquiring lock to claim nonce (prevents unauthenticated lock pressure)
  var matchedScope = '';
  if (verifyHmacSignature_(secretToken, action, tsStr, nonce, payloadJson, sig)) {
    matchedScope = 'full';
  } else if (
    readOnlyToken &&
    readOnlyToken.length >= MIN_TOKEN_LENGTH &&
    READ_ONLY_ACTIONS[action] &&
    verifyHmacSignature_(readOnlyToken, action, tsStr, nonce, payloadJson, sig)
  ) {
    matchedScope = 'read';
  }

  if (!matchedScope) {
    recordAuthFailure_(cache);
    return { ok: false, code: 'INVALID_SIGNATURE', error: 'Unauthorized: invalid signature or insufficient token scope.' };
  }

  // Atomic durable nonce check-and-claim inside ScriptLock. No non-atomic cache fallback.
  var nonceKey = 'n_' + sha256Hex_(nonce).slice(0, 40);
  var nonceLock = LockService.getScriptLock();
  var isControlAction = (action === 'pauseCampaign' || action === 'cancelCampaign') && matchedScope === 'full';
  var acquired = nonceLock.tryLock(AUTH_LOCK_TIMEOUT_MS);
  if (!acquired) {
    // Pause/cancel remain reliable via their separate idempotent per-campaign control mechanism.
    if (isControlAction) {
      return { ok: true, scope: matchedScope, controlIntentOnly: true };
    }
    // Fail closed when durable nonce claim cannot be guaranteed.
    return {
      ok: false,
      code: 'LOCK_TIMEOUT',
      error: 'Server is busy verifying requests. Please retry safely in a few seconds.',
    };
  }
  try {
    var claim = claimNonceDurable_(cache, nonceKey, action);
    if (!claim.ok) {
      // Validly signed replay MUST NOT increment auth_fail_count (avoids false lockouts).
      return { ok: false, code: 'REPLAY_DETECTED', error: 'Replay rejected: request nonce was already used.' };
    }
  } finally {
    nonceLock.releaseLock();
  }

  return { ok: true, scope: matchedScope };
}

// ---------------------------------------------------------------------------
// Input Validation, Symmetric Formula Protection & HTML Safety Helpers
// ---------------------------------------------------------------------------

function parseBoundedInt_(value, fallback, min, max, fieldName) {
  if (value === undefined || value === null || value === '') {
    return { ok: true, value: fallback };
  }
  if (typeof value === 'boolean') {
    return { ok: false, error: fieldName + ' must be a whole number between ' + min + ' and ' + max + '.' };
  }
  var num = Number(value);
  if (!isFinite(num) || Math.floor(num) !== num) {
    return { ok: false, error: fieldName + ' must be a whole number between ' + min + ' and ' + max + '.' };
  }
  if (num < min || num > max) {
    return { ok: false, error: fieldName + ' must be between ' + min + ' and ' + max + '.' };
  }
  return { ok: true, value: num };
}

function stripHeaderControls_(value, maxLen) {
  return String(value || '')
    .replace(/[\r\n\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Symmetric spreadsheet formula-injection protection.
 * Prefixes values starting with =, +, -, @, tab, or CR (even after leading whitespace)
 * with a leading apostrophe, AND doubles any existing leading apostrophe before a formula
 * prefix so intentional values like "'=foo" round-trip losslessly via unprotectEmailText_().
 */
function safeTextCell_(val) {
  if (val === undefined || val === null) return '';
  var s = String(val);
  if (FORMULA_GUARD_RE.test(s) || ESCAPED_GUARD_RE.test(s)) {
    return "'" + s;
  }
  return s;
}

/**
 * Exact inverse of safeTextCell_() for reading formula-guarded text values back from Sheets
 * (email bodies, subjects, recipients, replyTo, headers, request IDs, etc.).
 */
function unprotectEmailText_(val) {
  var s = String(val === undefined || val === null ? '' : val);
  if (ESCAPED_GUARD_RE.test(s)) {
    return s.slice(1);
  }
  return s;
}

function escapeHtml_(val) {
  return String(val === undefined || val === null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmail_(email) {
  var clean = String(email || '').trim();
  if (!clean || clean.length > 254 || /[\s\r\n<>(),;:"'[\]\\]/.test(clean)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean);
}

function extractEmailsFromHeader_(header) {
  var s = String(header || '');
  var matches = s.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g) || [];
  var out = [];
  for (var i = 0; i < matches.length; i++) {
    var clean = matches[i].toLowerCase().trim();
    if (out.indexOf(clean) === -1) out.push(clean);
  }
  return out;
}

function normalizeSubjectForMatch_(subject) {
  var s = String(subject || '').replace(/\s+/g, ' ').trim();
  var prefixRe = /^(re|fwd|fw)\s*:\s*/i;
  var guard = 0;
  while (prefixRe.test(s) && guard < 20) {
    s = s.replace(prefixRe, '').trim();
    guard++;
  }
  return s.toLowerCase();
}

function parseStrictIsoDate_(raw, fieldName) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: false, error: fieldName + ' is required.' };
  }
  var s = String(raw).trim();
  var d = new Date(s);
  if (isNaN(d.getTime())) {
    return { ok: false, error: fieldName + ' is not a valid date/time.' };
  }
  return { ok: true, date: d };
}

/**
 * Narrow quota/rate-limit error classifier.
 * Avoids misclassifying permanent message/recipient errors (e.g. "attachment size limit exceeded",
 * "invalid email", "recipient address rejected") as retryable quota pauses.
 */
function isQuotaError_(err) {
  var msg = String(err && err.message ? err.message : err).toLowerCase();
  if (
    msg.indexOf('invalid email') !== -1 ||
    msg.indexOf('invalid recipient') !== -1 ||
    msg.indexOf('address rejected') !== -1 ||
    msg.indexOf('attachment') !== -1 ||
    msg.indexOf('message too large') !== -1 ||
    msg.indexOf('size limit') !== -1 ||
    msg.indexOf('body too large') !== -1 ||
    msg.indexOf('subject too long') !== -1 ||
    msg.indexOf('permission') !== -1 ||
    msg.indexOf('authorization') !== -1
  ) {
    return false;
  }
  return (
    msg.indexOf('service invoked too many times') !== -1 ||
    msg.indexOf('too many times for one day') !== -1 ||
    msg.indexOf('too many recipients') !== -1 ||
    msg.indexOf('exceeded the daily quota') !== -1 ||
    msg.indexOf('daily sending limit') !== -1 ||
    msg.indexOf('daily mail quota') !== -1 ||
    msg.indexOf('quota exceeded') !== -1 ||
    msg.indexOf('user-rate limit') !== -1 ||
    msg.indexOf('rate limit exceeded') !== -1 ||
    msg.indexOf('sending limit reached') !== -1 ||
    (msg.indexOf('mail') !== -1 && msg.indexOf('quota') !== -1)
  );
}

function getQuotaRetryMinutes_() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(PROP_QUOTA_RETRY_MINUTES);
    var parsed = Number(raw);
    if (isFinite(parsed) && parsed >= 15 && parsed <= 1440) {
      return Math.round(parsed);
    }
  } catch (_) {}
  return DEFAULT_QUOTA_RETRY_MINUTES;
}

function getRequestRetentionDays_() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(PROP_REQUEST_RETENTION_DAYS);
    var parsed = Number(raw);
    if (isFinite(parsed) && parsed >= 7 && parsed <= 365) {
      return Math.round(parsed);
    }
  } catch (_) {}
  return DEFAULT_REQUEST_RETENTION_DAYS;
}

function getReconcileWindowAfterMs_() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(PROP_RECONCILE_WINDOW_AFTER_MINUTES);
    var parsed = Number(raw);
    if (isFinite(parsed) && parsed >= 5 && parsed <= 1440) {
      return Math.round(parsed) * 60 * 1000;
    }
  } catch (_) {}
  return DEFAULT_RECONCILE_WINDOW_AFTER_MINUTES * 60 * 1000;
}

function appendRowPlainText_(sheet, rowValues) {
  var nextRow = sheet.getLastRow() + 1;
  var r = sheet.getRange(nextRow, 1, 1, rowValues.length);
  r.setNumberFormat('@');
  r.setValues([rowValues]);
  return nextRow;
}

// ---------------------------------------------------------------------------
// Per-Campaign Durable Pending Controls & Trigger Metadata
// ---------------------------------------------------------------------------

function setCampaignControlStamp_(campaignId, status) {
  try {
    var cache = CacheService.getScriptCache();
    var existing = cache.get('cst_' + campaignId) || '';
    // Never downgrade a CANCELLED stamp to PAUSED
    if (existing === 'CANCELLED' && status === 'PAUSED') return;
    cache.put('cst_' + campaignId, String(status), 6 * 3600);
  } catch (_) {}
}

function getCampaignControlStamp_(campaignId) {
  try {
    return CacheService.getScriptCache().get('cst_' + campaignId) || '';
  } catch (_) {
    return '';
  }
}

function pendingControlKey_(campaignId) {
  return PENDING_CTRL_PREFIX + String(campaignId || '').trim();
}

function deletePropertySafe_(props, key) {
  if (typeof props.deleteProperty === 'function') {
    props.deleteProperty(key);
  } else {
    props.setProperty(key, '');
  }
}

/**
 * Reads all per-campaign PENDING_CTRL_<campaignId> keys (plus any legacy v2.1 map entries).
 */
function getPendingControls_() {
  var result = {};
  try {
    var props = PropertiesService.getScriptProperties();
    // Legacy map read-only compatibility
    var legacyRaw = props.getProperty(PROP_PENDING_CONTROLS);
    if (legacyRaw) {
      var legacy = JSON.parse(legacyRaw);
      if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
        Object.keys(legacy).forEach(function (cid) {
          if (legacy[cid] && legacy[cid].action) {
            result[cid] = legacy[cid];
          }
        });
      }
    }
    var allProps = typeof props.getProperties === 'function' ? props.getProperties() : null;
    if (allProps && typeof allProps === 'object') {
      Object.keys(allProps).forEach(function (k) {
        if (k.indexOf(PENDING_CTRL_PREFIX) !== 0) return;
        var raw = allProps[k];
        if (!raw) return;
        var cid = k.slice(PENDING_CTRL_PREFIX.length);
        try {
          var parsed = JSON.parse(raw);
          if (parsed && parsed.action) {
            var existing = result[cid];
            if (!existing || existing.action !== 'CANCELLED' || parsed.action === 'CANCELLED') {
              result[cid] = parsed;
            }
          }
        } catch (_) {}
      });
    } else if (typeof props.getKeys === 'function') {
      var keys = props.getKeys();
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        if (key.indexOf(PENDING_CTRL_PREFIX) !== 0) continue;
        var val = props.getProperty(key);
        if (!val) continue;
        var cid2 = key.slice(PENDING_CTRL_PREFIX.length);
        try {
          var parsed2 = JSON.parse(val);
          if (parsed2 && parsed2.action) result[cid2] = parsed2;
        } catch (_) {}
      }
    }
  } catch (_) {}
  return result;
}

/**
 * Atomically writes or clears a single campaign's pending control key.
 * Different campaigns write distinct property keys so concurrent commands cannot overwrite each other.
 * CANCELLED always takes precedence over PAUSED.
 */
function savePendingControl_(campaignId, action) {
  var cid = String(campaignId || '').trim();
  if (!cid) return;
  var props = PropertiesService.getScriptProperties();
  var key = pendingControlKey_(cid);
  if (!action) {
    deletePropertySafe_(props, key);
    return;
  }
  var upper = String(action).toUpperCase();
  if (upper === 'PAUSED') {
    var curRaw = props.getProperty(key);
    if (curRaw) {
      try {
        var cur = JSON.parse(curRaw);
        if (cur && String(cur.action).toUpperCase() === 'CANCELLED') {
          return;
        }
      } catch (_) {}
    }
  }
  var record = {
    action: upper,
    requestedAt: new Date().toISOString(),
    intentId: String(Date.now()) + '_' + Math.floor(Math.random() * 1000000),
  };
  props.setProperty(key, JSON.stringify(record));
}

/**
 * Reconciles durable per-campaign pendingControl intents into the Sheet.
 * Caller MUST hold ScriptLock.
 * Uses compare-before-delete on each key so an intent written concurrently during a lock-timeout
 * bypass is never erased before it has been applied.
 */
function reconcilePendingControlsInternal_(ss) {
  var props = PropertiesService.getScriptProperties();
  var map = getPendingControls_();
  var ids = Object.keys(map);
  if (ids.length === 0) return 0;
  var applied = 0;
  for (var i = 0; i < ids.length; i++) {
    var cid = ids[i];
    var key = pendingControlKey_(cid);
    var rawBefore = props.getProperty(key);
    var intent = map[cid];
    if (rawBefore) {
      try {
        intent = JSON.parse(rawBefore);
      } catch (_) {
        intent = null;
      }
    }
    if (!intent || !intent.action) {
      if (rawBefore && props.getProperty(key) === rawBefore) {
        deletePropertySafe_(props, key);
      }
      continue;
    }
    var desired = String(intent.action).toUpperCase();
    var row = findCampaignRow_(ss, cid);
    if (row !== -1) {
      if (desired === 'CANCELLED') {
        cancelCampaignNoLock_(ss, cid);
        applied++;
      } else if (desired === 'PAUSED') {
        setCampaignStatusInternal_(ss, cid, 'PAUSED', '', false);
        applied++;
      }
    }
    // Only clear the property key if no newer intent replaced it during application
    if (rawBefore && props.getProperty(key) === rawBefore) {
      deletePropertySafe_(props, key);
    }
  }
  // Clear legacy shared map only if it was present and consumed
  if (props.getProperty(PROP_PENDING_CONTROLS)) {
    deletePropertySafe_(props, PROP_PENDING_CONTROLS);
  }
  return applied;
}

function setTriggerMeta_(meta) {
  try {
    PropertiesService.getScriptProperties().setProperty(PROP_LAST_TRIGGER_META, JSON.stringify(meta || {}));
  } catch (_) {}
}

function getTriggerMeta_() {
  var note = 'Apps Script triggers typically run within ±1–5 minutes of the target time (exact-second delivery is not guaranteed).';
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(PROP_LAST_TRIGGER_META);
    var parsed = raw ? JSON.parse(raw) : {};
    return {
      scheduledForAt: parsed.scheduledForAt || '',
      lastTriggeredAt: parsed.lastTriggeredAt || '',
      driftSeconds: typeof parsed.driftSeconds === 'number' ? parsed.driftSeconds : null,
      precisionNote: note,
    };
  } catch (_) {
    return {
      scheduledForAt: '',
      lastTriggeredAt: '',
      driftSeconds: null,
      precisionNote: note,
    };
  }
}

// ---------------------------------------------------------------------------
// Workspace & Sheet Initialization (Auto-Upgrades v1.x / v2.0 / v2.1 Sheets)
// ---------------------------------------------------------------------------

function setupWorkspace() {
  var ss = getOrCreateSpreadsheet_();
  Logger.log('Workspace ready! Script v' + SCRIPT_VERSION);
  Logger.log('Sheet URL: ' + ss.getUrl());
  Logger.log('Account: ' + safeEffectiveEmail_());
  Logger.log('Remaining daily quota: ' + safeRemainingQuota_());
}

function getOrCreateSpreadsheet_() {
  var props = PropertiesService.getScriptProperties();
  var sheetId = props.getProperty('SHEET_ID');
  var ss = null;

  if (sheetId) {
    try {
      ss = SpreadsheetApp.openById(sheetId);
    } catch (_) {
      ss = null;
    }
  }

  if (!ss) {
    var email = safeEffectiveEmail_() || 'Account';
    ss = SpreadsheetApp.create('LedgerOps Mailer — ' + email);
    props.setProperty('SHEET_ID', ss.getId());
    ensureCoreSheets_(ss);
    logActivity_(ss, 'INFO', 'init', 'Created LedgerOps Mailer v' + SCRIPT_VERSION + ' spreadsheet for ' + email);
    var def = ss.getSheetByName('Sheet1');
    if (def && ss.getSheets().length > 1) {
      ss.deleteSheet(def);
    }
  } else {
    ensureCoreSheets_(ss);
  }

  return ss;
}

function ensureCoreSheets_(ss) {
  ensureSheetWithHeaders_(ss, SHEET_NAMES.PIPELINES, [
    'pipelineId', 'name', 'description', 'headersJson', 'rowCount', 'updatedAt'
  ]);
  var cSheet = ensureSheetWithHeaders_(ss, SHEET_NAMES.CAMPAIGNS, [
    'campaignId', 'name', 'pipelineId', 'pipelineName', 'emailColumn',
    'subjectTemplate', 'bodyTemplate', 'isHtml', 'senderName', 'replyTo',
    'startAt', 'delaySeconds', 'maxEmails', 'totalQueued', 'sentCount',
    'failedCount', 'status', 'createdAt', 'updatedAt', 'lastError',
    'nextEligibleAt', 'timezone', 'pendingControl', 'clientRequestId',
    'quotaResumeAfter', 'quotaRetries'
  ]);
  // Seamless upgrade for v1.x / v2.0 / v2.1 Campaigns sheets
  var cExtraHeaders = ['nextEligibleAt', 'timezone', 'pendingControl', 'clientRequestId', 'quotaResumeAfter', 'quotaRetries'];
  if (cSheet.getLastColumn() < 26) {
    for (var ci = 0; ci < cExtraHeaders.length; ci++) {
      var colIdx = 21 + ci;
      if (cSheet.getLastColumn() < colIdx || !String(cSheet.getRange(1, colIdx).getValue() || '').trim()) {
        cSheet.getRange(1, colIdx).setValue(cExtraHeaders[ci]);
      }
    }
  }

  var qSheet = ensureSheetWithHeaders_(ss, SHEET_NAMES.QUEUE, [
    'queueId', 'campaignId', 'pipelineId', 'rowId', 'recipient',
    'subject', 'body', 'isHtml', 'senderName', 'replyTo',
    'status', 'scheduledAt', 'sentAt', 'attempts', 'error', 'sendingStartedAt',
    'reconcileStatus', 'cc', 'bcc'
  ]);
  if (qSheet.getLastColumn() < 16) {
    qSheet.getRange(1, 16).setValue('sendingStartedAt');
  }
  if (qSheet.getLastColumn() < 17) {
    qSheet.getRange(1, 17).setValue('reconcileStatus');
  }
  if (qSheet.getLastColumn() < 18) {
    qSheet.getRange(1, 18).setValue('cc');
  }
  if (qSheet.getLastColumn() < 19) {
    qSheet.getRange(1, 19).setValue('bcc');
  }

  ensureSheetWithHeaders_(ss, SHEET_NAMES.LOGS, [
    'timestamp', 'level', 'action', 'details'
  ]);

  var rSheet = ensureSheetWithHeaders_(ss, SHEET_NAMES.REQUESTS, [
    'requestId', 'action', 'status', 'responseJson', 'createdAt', 'updatedAt', 'payloadHash'
  ]);
  if (rSheet.getLastColumn() < 7) {
    rSheet.getRange(1, 7).setValue('payloadHash');
  }

  ensureSheetWithHeaders_(ss, SHEET_NAMES.NONCES, [
    'nonceKey', 'expiresAtMs', 'action', 'createdAt'
  ]);
}

function ensureSheetWithHeaders_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0) {
    var r = sheet.getRange(1, 1, 1, headers.length);
    r.setNumberFormat('@');
    r.setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function writeMatrixChunked_(sheet, startRow, startCol, matrix, forcePlainText) {
  if (!matrix || matrix.length === 0) return;
  var cols = matrix[0].length;
  for (var i = 0; i < matrix.length; i += WRITE_CHUNK_SIZE) {
    var chunk = matrix.slice(i, i + WRITE_CHUNK_SIZE);
    var range = sheet.getRange(startRow + i, startCol, chunk.length, cols);
    if (forcePlainText) {
      range.setNumberFormat('@');
    }
    range.setValues(chunk);
  }
}

function safeEffectiveEmail_() {
  try {
    return Session.getEffectiveUser().getEmail() || '';
  } catch (_) {
    return '';
  }
}

function safeRemainingQuota_() {
  try {
    return MailApp.getRemainingDailyQuota();
  } catch (_) {
    return 0;
  }
}

function logActivity_(ss, level, action, details) {
  try {
    var sheet = ss.getSheetByName(SHEET_NAMES.LOGS);
    if (!sheet) return;
    appendRowPlainText_(sheet, [
      new Date().toISOString(),
      String(level || 'INFO'),
      safeTextCell_(String(action || '')),
      safeTextCell_(redactSecretMessage_(String(details || '')).slice(0, 1500)),
    ]);
    var total = sheet.getLastRow();
    if (total > 550) {
      sheet.deleteRows(2, total - 501);
    }
  } catch (_) {}
}

// ---------------------------------------------------------------------------
// Idempotency Request Log (Payload-Bound SHA-256 & Age-Based Retention)
// ---------------------------------------------------------------------------

function computeCampaignPayloadHash_(normalized) {
  var rowsCanon = [];
  var rows = Array.isArray(normalized.rows) ? normalized.rows : [];
  for (var i = 0; i < rows.length; i++) {
    var rowItem = rows[i] || {};
    var cells = rowItem.cells && typeof rowItem.cells === 'object' ? rowItem.cells : rowItem;
    var sortedKeys = Object.keys(cells || {}).sort();
    var cellPairs = [];
    for (var k = 0; k < sortedKeys.length; k++) {
      cellPairs.push([sortedKeys[k], String(cells[sortedKeys[k]] === undefined || cells[sortedKeys[k]] === null ? '' : cells[sortedKeys[k]])]);
    }
    rowsCanon.push([String(rowItem.id || ''), cellPairs]);
  }
  var canonical = JSON.stringify({
    name: normalized.name,
    pipelineId: normalized.pipelineId,
    emailColumn: normalized.emailColumn,
    subjectTemplate: normalized.subjectTemplate,
    bodyTemplate: normalized.bodyTemplate,
    isHtml: normalized.isHtml,
    senderName: normalized.senderName,
    replyTo: normalized.replyTo,
    timezone: normalized.timezone,
    delaySeconds: normalized.delaySeconds,
    maxEmails: normalized.maxEmails,
    startAtIso: normalized.startAtIso,
    skipAlreadySent: normalized.skipAlreadySent,
    dedupeScope: normalized.dedupeScope,
    rows: rowsCanon,
  });
  return sha256Hex_(canonical);
}

function findRequestRecord_(ss, requestId) {
  var cleanId = String(requestId || '').trim();
  if (!cleanId) return null;
  var rSheet = ss.getSheetByName(SHEET_NAMES.REQUESTS);
  if (!rSheet || rSheet.getLastRow() < 2) return null;
  var cols = Math.min(7, Math.max(6, rSheet.getLastColumn()));
  var vals = rSheet.getRange(2, 1, rSheet.getLastRow() - 1, cols).getValues();
  for (var i = vals.length - 1; i >= 0; i--) {
    var storedId = unprotectEmailText_(vals[i][0]).trim();
    if (storedId === cleanId) {
      return {
        rowIdx: i + 2,
        requestId: storedId,
        action: unprotectEmailText_(vals[i][1]),
        status: String(vals[i][2] || ''),
        responseJson: String(vals[i][3] || ''),
        createdAt: String(vals[i][4] || ''),
        updatedAt: String(vals[i][5] || ''),
        payloadHash: String(vals[i][6] || ''),
      };
    }
  }
  return null;
}

function saveRequestRecord_(ss, requestId, action, status, responseObj, payloadHash, existingRowIdx) {
  var cleanId = String(requestId || '').trim();
  if (!cleanId) return -1;
  var rSheet = ss.getSheetByName(SHEET_NAMES.REQUESTS);
  if (!rSheet) return -1;
  var nowIso = new Date().toISOString();
  var respJson = '';
  if (responseObj) {
    var serialized = JSON.stringify(responseObj);
    // Never silently truncate responseJson into invalid JSON; store marker object if oversized
    respJson = serialized.length <= 45000
      ? serialized
      : JSON.stringify({
          ok: responseObj.ok,
          campaignId: responseObj.campaignId,
          queued: responseObj.queued,
          truncated: true,
        });
  }
  var rowIdx = existingRowIdx && existingRowIdx >= 2 ? existingRowIdx : -1;
  if (rowIdx === -1) {
    var existing = findRequestRecord_(ss, cleanId);
    if (existing) rowIdx = existing.rowIdx;
  }
  if (rowIdx !== -1) {
    var updRange = rSheet.getRange(rowIdx, 3, 1, 5);
    updRange.setNumberFormat('@');
    updRange.setValues([[status, respJson, String(rSheet.getRange(rowIdx, 5).getValue() || nowIso), nowIso, String(payloadHash || '')]]);
    return rowIdx;
  }
  var insertedRow = appendRowPlainText_(rSheet, [
    safeTextCell_(cleanId),
    safeTextCell_(action),
    status,
    respJson,
    nowIso,
    nowIso,
    String(payloadHash || ''),
  ]);
  pruneExpiredRequests_(rSheet);
  return insertedRow;
}

/**
 * Age-based Requests retention (default 30 days).
 * Preserves records within retention window regardless of row count; Campaigns col 24 acts as
 * the permanent duplicate-prevention fallback for any request pruned after expiration.
 */
function pruneExpiredRequests_(rSheet) {
  try {
    var lastRow = rSheet.getLastRow();
    if (lastRow < 50) return;
    var cutoffMs = Date.now() - getRequestRetentionDays_() * 24 * 60 * 60 * 1000;
    var cols = Math.min(7, Math.max(6, rSheet.getLastColumn()));
    var vals = rSheet.getRange(2, 1, lastRow - 1, cols).getValues();
    var keep = [];
    var removed = 0;
    for (var i = 0; i < vals.length; i++) {
      var tsRaw = vals[i][5] || vals[i][4];
      var tsMs = tsRaw ? new Date(tsRaw).getTime() : 0;
      var st = String(vals[i][2] || '');
      // Never prune active IN_PROGRESS entries
      if (st === 'IN_PROGRESS' || !tsMs || isNaN(tsMs) || tsMs >= cutoffMs) {
        var row = [];
        for (var c = 0; c < 7; c++) row.push(c < vals[i].length ? vals[i][c] : '');
        keep.push(row);
      } else {
        removed++;
      }
    }
    if (removed > 0) {
      rSheet.clearContents();
      var hRange = rSheet.getRange(1, 1, 1, 7);
      hRange.setNumberFormat('@');
      hRange.setValues([['requestId', 'action', 'status', 'responseJson', 'createdAt', 'updatedAt', 'payloadHash']]);
      rSheet.setFrozenRows(1);
      writeMatrixChunked_(rSheet, 2, 1, keep, true);
    }
  } catch (_) {}
}

function findCampaignByRequestId_(ss, clientRequestId) {
  var cleanId = String(clientRequestId || '').trim();
  if (!cleanId) return null;
  var cSheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
  if (!cSheet || cSheet.getLastRow() < 2) return null;
  var cols = Math.min(26, Math.max(24, cSheet.getLastColumn()));
  var vals = cSheet.getRange(2, 1, cSheet.getLastRow() - 1, cols).getValues();
  for (var i = vals.length - 1; i >= 0; i--) {
    var stored = unprotectEmailText_(vals[i][23]).trim();
    if (stored && stored === cleanId) {
      return { rowIdx: i + 2, data: vals[i] };
    }
  }
  return null;
}

function buildRecoveredCampaignResponse_(ss, campRow) {
  var data = campRow.data;
  var cid = String(data[0] || '');
  return {
    ok: true,
    version: SCRIPT_VERSION,
    campaignId: cid,
    clientRequestId: unprotectEmailText_(data[23]) || undefined,
    queued: Number(data[13] || 0),
    startAt: String(data[10] || ''),
    timezone: unprotectEmailText_(data[21] || 'UTC') || 'UTC',
    delaySeconds: Number(data[11] || 30),
    status: String(data[16] || 'SCHEDULED'),
    deduplicated: true,
    recoveredFromCampaign: true,
    remainingQuota: safeRemainingQuota_(),
    triggerTiming: getTriggerMeta_(),
    sheetUrl: ss.getUrl(),
  };
}

/**
 * Cancels any partially written queue rows for a failed/orphaned campaign so recipients
 * are never stranded as PENDING and cannot send automatically or block retries.
 */
function cancelPartialQueueRows_(queueSheet, campaignId, reason) {
  if (!queueSheet || queueSheet.getLastRow() < 2) return 0;
  var qCols = Math.min(17, Math.max(16, queueSheet.getLastColumn()));
  var vals = queueSheet.getRange(2, 1, queueSheet.getLastRow() - 1, qCols).getValues();
  var cancelled = 0;
  var safeReason = safeTextCell_(reason || 'Campaign creation failed before completion.');
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][1]) === campaignId && (String(vals[i][10]) === 'PENDING' || String(vals[i][10]) === 'SENDING')) {
      vals[i][10] = 'CANCELLED';
      vals[i][14] = safeReason;
      cancelled++;
    }
  }
  if (cancelled > 0) {
    queueSheet.getRange(2, 11, vals.length, 7).setValues(
      vals.map(function (r) {
        return [r[10], r[11], r[12], r[13], r[14], r[15], r[16] || ''];
      })
    );
    SpreadsheetApp.flush();
  }
  return cancelled;
}

/**
 * Detects orphaned CREATING campaigns older than STALE_IN_PROGRESS_MS, cancels any partial
 * queue rows so they never auto-send, and marks the campaign FAILED_CREATE.
 * Caller MUST hold ScriptLock.
 */
function recoverOrphanedCreatingCampaigns_(ss) {
  var cSheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
  if (!cSheet || cSheet.getLastRow() < 2) return 0;
  var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
  var cols = Math.min(26, Math.max(24, cSheet.getLastColumn()));
  var cVals = cSheet.getRange(2, 1, cSheet.getLastRow() - 1, cols).getValues();
  var now = Date.now();
  var recovered = 0;

  for (var i = 0; i < cVals.length; i++) {
    if (String(cVals[i][16]) !== 'CREATING') continue;
    var tsRaw = cVals[i][18] || cVals[i][17];
    var tsMs = tsRaw ? new Date(tsRaw).getTime() : 0;
    if (tsMs && isFinite(tsMs) && (now - tsMs) < STALE_IN_PROGRESS_MS) continue;

    var cid = String(cVals[i][0] || '');
    var cancelled = cancelPartialQueueRows_(
      qSheet,
      cid,
      'Cancelled orphaned partial campaign creation before sending.'
    );
    var errMsg = 'Orphaned CREATING campaign recovered after interrupted execution (' + cancelled + ' partial queue row(s) cancelled).';
    cSheet.getRange(i + 2, 17).setValue('FAILED_CREATE');
    cSheet.getRange(i + 2, 19).setValue(new Date(now).toISOString());
    cSheet.getRange(i + 2, 20).setValue(safeTextCell_(errMsg));
    setCampaignControlStamp_(cid, 'CANCELLED');

    var reqId = unprotectEmailText_(cVals[i][23]).trim();
    if (reqId) {
      var prevReq = findRequestRecord_(ss, reqId);
      if (prevReq && prevReq.status === 'IN_PROGRESS') {
        saveRequestRecord_(ss, reqId, 'scheduleCampaign', 'FAILED', { ok: false, code: 'PARTIAL_CREATE_RECOVERED', campaignId: cid, error: errMsg }, prevReq.payloadHash, prevReq.rowIdx);
      }
    }
    logActivity_(ss, 'WARN', 'recoverOrphan', cid + ' — ' + errMsg);
    recovered++;
  }
  if (recovered > 0) {
    SpreadsheetApp.flush();
  }
  return recovered;
}

// ---------------------------------------------------------------------------
// Snapshot & Ping
// ---------------------------------------------------------------------------

function buildPingResult_(ss, scope) {
  return {
    ok: true,
    version: SCRIPT_VERSION,
    scope: scope || 'full',
    email: safeEffectiveEmail_(),
    sheetId: ss.getId(),
    sheetName: ss.getName ? ss.getName() : '',
    sheetUrl: ss.getUrl(),
    remainingQuota: safeRemainingQuota_(),
    activeTriggers: countQueueTriggers_(),
    triggerTiming: getTriggerMeta_(),
    pendingControlCount: Object.keys(getPendingControls_()).length,
    serverTime: new Date().toISOString(),
  };
}

function buildDashboardSnapshot_(ss, scope) {
  var ping = buildPingResult_(ss, scope);
  var pipelines = listPipelines_(ss);
  var campaigns = listCampaigns_(ss);
  var logsSheet = ss.getSheetByName(SHEET_NAMES.LOGS);
  var recentLogs = [];
  if (logsSheet && logsSheet.getLastRow() > 1) {
    var startRow = Math.max(2, logsSheet.getLastRow() - 39);
    var numRows = logsSheet.getLastRow() - startRow + 1;
    var vals = logsSheet.getRange(startRow, 1, numRows, 4).getValues();
    for (var i = vals.length - 1; i >= 0; i--) {
      recentLogs.push({
        timestamp: String(vals[i][0] || ''),
        level: String(vals[i][1] || 'INFO'),
        action: unprotectEmailText_(vals[i][2] || ''),
        details: unprotectEmailText_(vals[i][3] || ''),
      });
    }
  }
  return {
    ok: true,
    version: ping.version,
    scope: ping.scope,
    email: ping.email,
    sheetId: ping.sheetId,
    sheetName: ping.sheetName,
    sheetUrl: ping.sheetUrl,
    remainingQuota: ping.remainingQuota,
    activeTriggers: ping.activeTriggers,
    triggerTiming: ping.triggerTiming,
    pendingControlCount: ping.pendingControlCount,
    serverTime: ping.serverTime,
    pipelines: pipelines,
    campaigns: campaigns,
    recentLogs: recentLogs,
  };
}

// ---------------------------------------------------------------------------
// Pipeline Storage (Locked, Custom-Column-Safe _rowId Sync)
// ---------------------------------------------------------------------------

function sanitizePipelineId_(id) {
  var clean = String(id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').slice(0, 48);
  return clean || ('pipe-' + Date.now());
}

function pipelineTabName_(pipelineId) {
  return ('P_' + sanitizePipelineId_(pipelineId)).slice(0, 95);
}

function listPipelines_(ss) {
  var indexSheet = ss.getSheetByName(SHEET_NAMES.PIPELINES);
  if (!indexSheet || indexSheet.getLastRow() < 2) return [];
  var values = indexSheet.getRange(2, 1, indexSheet.getLastRow() - 1, 6).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    if (!r[0]) continue;
    var headers = [];
    try {
      headers = JSON.parse(String(r[3] || '[]'));
    } catch (_) {
      headers = [];
    }
    var cleanId = unprotectEmailText_(r[0]);
    out.push({
      id: cleanId,
      name: unprotectEmailText_(r[1] || cleanId),
      description: unprotectEmailText_(r[2] || ''),
      headers: Array.isArray(headers) ? headers.map(unprotectEmailText_) : [],
      rowCount: Number(r[4] || 0),
      updatedAt: String(r[5] || ''),
    });
  }
  return out;
}

function findPipelineIndexRow_(indexSheet, pipelineId) {
  if (!indexSheet || indexSheet.getLastRow() < 2) return -1;
  var ids = indexSheet.getRange(2, 1, indexSheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (unprotectEmailText_(ids[i][0]) === pipelineId) return i + 2;
  }
  return -1;
}

function getPipeline_(ss, pipelineId) {
  var id = sanitizePipelineId_(pipelineId);
  var indexSheet = ss.getSheetByName(SHEET_NAMES.PIPELINES);
  var idxRow = findPipelineIndexRow_(indexSheet, id);
  if (idxRow === -1) {
    return { ok: false, code: 'NOT_FOUND', error: 'Pipeline not found: ' + id };
  }
  var meta = indexSheet.getRange(idxRow, 1, 1, 6).getValues()[0];
  var headers = [];
  try {
    headers = JSON.parse(String(meta[3] || '[]'));
    if (Array.isArray(headers)) headers = headers.map(unprotectEmailText_);
  } catch (_) {}

  var tab = ss.getSheetByName(pipelineTabName_(id));
  var rows = [];
  if (tab && tab.getLastRow() >= 2) {
    var numCols = Math.max(1, tab.getLastColumn());
    var allVals = tab.getRange(1, 1, tab.getLastRow(), numCols).getValues();
    var sheetHeaders = allVals[0].map(function (h) { return unprotectEmailText_(String(h || '').trim()); });
    var dataHeaders = [];
    var colIndexes = [];
    var rowIdIdx = -1;
    for (var c = 0; c < sheetHeaders.length; c++) {
      if (sheetHeaders[c] === '_rowId') {
        rowIdIdx = c;
      } else if (sheetHeaders[c]) {
        dataHeaders.push(sheetHeaders[c]);
        colIndexes.push(c);
      }
    }
    if (dataHeaders.length > 0) {
      headers = dataHeaders;
    }
    for (var r = 1; r < allVals.length; r++) {
      var rawRow = allVals[r];
      var cells = {};
      var hasAny = false;
      for (var k = 0; k < colIndexes.length; k++) {
        var val = unprotectEmailText_(formatCellValue_(rawRow[colIndexes[k]]));
        cells[dataHeaders[k]] = val;
        if (val !== '') hasAny = true;
      }
      var rowId = rowIdIdx >= 0 && rawRow[rowIdIdx]
        ? unprotectEmailText_(String(rawRow[rowIdIdx]))
        : ('r_' + r);
      if (hasAny || (rowIdIdx >= 0 && rawRow[rowIdIdx])) {
        rows.push({ id: rowId, cells: cells });
      }
    }
  }

  return {
    ok: true,
    pipeline: {
      id: id,
      name: unprotectEmailText_(meta[1] || id),
      description: unprotectEmailText_(meta[2] || ''),
      headers: headers,
      rowCount: rows.length,
      updatedAt: String(meta[5] || ''),
      rows: rows,
    },
  };
}

function formatCellValue_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    return Utilities.formatDate(v, Session.getScriptTimeZone() || 'UTC', 'yyyy-MM-dd');
  }
  return String(v);
}

function normalizeCellForCompare_(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    return formatCellValue_(v);
  }
  var s = unprotectEmailText_(String(v));
  if (typeof v === 'number' && isFinite(v)) {
    return String(v);
  }
  return s;
}

function rowsAreEqual_(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (normalizeCellForCompare_(a[i]) !== normalizeCellForCompare_(b[i])) {
      return false;
    }
  }
  return true;
}

function withScriptLock_(timeoutMs, fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(timeoutMs)) {
    return {
      ok: false,
      code: 'LOCK_TIMEOUT',
      error: 'Spreadsheet is busy processing another operation. Please retry safely in a few seconds.',
    };
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function upsertPipeline_(ss, payload) {
  return withScriptLock_(ACTION_LOCK_TIMEOUT_MS, function () {
    return upsertPipelineNoLock_(ss, payload);
  });
}

function upsertPipelineNoLock_(ss, payload) {
  var id = sanitizePipelineId_(payload.pipelineId || payload.id || payload.name);
  var rawName = stripHeaderControls_(payload.name || id, 120);
  var name = safeTextCell_(rawName);
  var rawDescription = String(payload.description || '').trim().slice(0, 500);
  var description = safeTextCell_(rawDescription);
  var modeRaw = String(payload.mode || 'replace').toLowerCase();
  if (modeRaw !== 'replace' && modeRaw !== 'append') {
    return { ok: false, code: 'INVALID_MODE', error: 'mode must be "replace" or "append".' };
  }
  var mode = modeRaw;

  var rawHeaders = Array.isArray(payload.headers) ? payload.headers : [];
  var headers = [];
  var seen = {};
  for (var i = 0; i < rawHeaders.length; i++) {
    var h = stripHeaderControls_(rawHeaders[i], 80);
    if (!h || h === '_rowId' || seen[h]) continue;
    seen[h] = true;
    headers.push(h);
  }

  var incomingRows = Array.isArray(payload.rows) ? payload.rows : [];
  if (incomingRows.length > MAX_ROWS_PER_REQUEST) {
    return { ok: false, code: 'TOO_MANY_ROWS', error: 'Too many rows (max ' + MAX_ROWS_PER_REQUEST + ' per request).' };
  }
  if (headers.length === 0 && incomingRows.length > 0) {
    var first = incomingRows[0];
    var obj = first && first.cells ? first.cells : first;
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      headers = Object.keys(obj).filter(function (k) { return k && k !== '_rowId'; }).map(function (k) {
        return stripHeaderControls_(k, 80);
      }).filter(Boolean);
    }
  }

  var tabName = pipelineTabName_(id);
  var tab = ss.getSheetByName(tabName);
  if (!tab) {
    tab = ss.insertSheet(tabName);
  }

  var syncStats = { inserted: 0, updated: 0, skipped: 0, deleted: 0 };
  var fullHeaders = ['_rowId'].concat(headers.map(safeTextCell_));

  if (mode === 'replace' || tab.getLastRow() === 0) {
    var prevCount = Math.max(0, tab.getLastRow() - 1);
    var rowMatrix = [];
    for (var r = 0; r < incomingRows.length; r++) {
      var src = incomingRows[r];
      var rowVals = [];
      if (Array.isArray(src)) {
        rowVals.push(safeTextCell_('r_' + Date.now() + '_' + r));
        for (var c = 0; c < headers.length; c++) {
          rowVals.push(safeTextCell_(src[c]));
        }
      } else if (src && typeof src === 'object') {
        var cells = src.cells && typeof src.cells === 'object' ? src.cells : src;
        var rid = String(src.id || cells._rowId || ('r_' + Date.now() + '_' + r));
        rowVals.push(safeTextCell_(rid));
        for (var c2 = 0; c2 < headers.length; c2++) {
          rowVals.push(safeTextCell_(cells[headers[c2]]));
        }
      }
      rowMatrix.push(rowVals);
    }
    tab.clearContents();
    var headerRange = tab.getRange(1, 1, 1, fullHeaders.length);
    headerRange.setNumberFormat('@');
    headerRange.setValues([fullHeaders]);
    tab.setFrozenRows(1);
    writeMatrixChunked_(tab, 2, 1, rowMatrix, true);
    syncStats.inserted = rowMatrix.length;
    syncStats.deleted = Math.max(0, prevCount - rowMatrix.length);
  } else {
    // _rowId-aware append/merge: preserves existing custom-column values omitted in incoming records
    var existingCols = Math.max(1, tab.getLastColumn());
    var existingAll = tab.getRange(1, 1, tab.getLastRow(), existingCols).getValues();
    var existingHeaders = existingAll[0].map(function (x) { return unprotectEmailText_(String(x || '').trim()); });
    var hasRowIdCol = existingHeaders.indexOf('_rowId') !== -1;
    if (!hasRowIdCol) {
      existingHeaders.unshift('_rowId');
      for (var er = 1; er < existingAll.length; er++) {
        existingAll[er].unshift('r_legacy_' + er);
      }
    }
    var merged = existingHeaders.slice();
    for (var hi = 0; hi < headers.length; hi++) {
      if (merged.indexOf(headers[hi]) === -1) {
        merged.push(headers[hi]);
      }
    }
    var idColIdx = merged.indexOf('_rowId');
    var dataRows = [];
    var rowIdToIdx = {};
    for (var dr = 1; dr < existingAll.length; dr++) {
      var padded = [];
      for (var mc = 0; mc < merged.length; mc++) {
        padded.push(mc < existingAll[dr].length ? existingAll[dr][mc] : '');
      }
      var existingId = unprotectEmailText_(String(padded[idColIdx] || '')).trim();
      if (existingId) rowIdToIdx[existingId] = dataRows.length;
      dataRows.push(padded);
    }

    for (var ar = 0; ar < incomingRows.length; ar++) {
      var asrc = incomingRows[ar];
      var acells = (asrc && asrc.cells && typeof asrc.cells === 'object') ? asrc.cells : (asrc || {});
      var incomingId = String((asrc && asrc.id) || acells._rowId || '').trim();
      var safeId = incomingId ? safeTextCell_(incomingId) : safeTextCell_('r_' + Date.now() + '_' + ar);
      var hasMatch = Boolean(incomingId && Object.prototype.hasOwnProperty.call(rowIdToIdx, incomingId));
      var targetIdx = hasMatch ? rowIdToIdx[incomingId] : -1;
      var existingRow = hasMatch ? dataRows[targetIdx] : null;
      var nextRow = [];

      for (var mc2 = 0; mc2 < merged.length; mc2++) {
        var mh = merged[mc2];
        if (mh === '_rowId') {
          nextRow.push(safeId);
        } else if (Array.isArray(asrc)) {
          var hpos = headers.indexOf(mh);
          if (hpos >= 0) {
            nextRow.push(safeTextCell_(asrc[hpos]));
          } else {
            nextRow.push(hasMatch ? existingRow[mc2] : '');
          }
        } else if (Object.prototype.hasOwnProperty.call(acells, mh)) {
          nextRow.push(safeTextCell_(acells[mh]));
        } else {
          // Preserve existing custom column cell when incoming record omits this field
          nextRow.push(hasMatch ? existingRow[mc2] : '');
        }
      }

      if (hasMatch) {
        if (rowsAreEqual_(existingRow, nextRow)) {
          syncStats.skipped++;
        } else {
          dataRows[targetIdx] = nextRow;
          syncStats.updated++;
        }
      } else {
        if (incomingId) rowIdToIdx[incomingId] = dataRows.length;
        dataRows.push(nextRow);
        syncStats.inserted++;
      }
    }

    tab.clearContents();
    var mergedHeaderRange = tab.getRange(1, 1, 1, merged.length);
    mergedHeaderRange.setNumberFormat('@');
    mergedHeaderRange.setValues([merged.map(safeTextCell_)]);
    tab.setFrozenRows(1);
    writeMatrixChunked_(tab, 2, 1, dataRows, true);
    headers = merged.filter(function (x) { return x !== '_rowId'; });
  }

  var finalRowCount = Math.max(0, tab.getLastRow() - 1);
  var nowIso = new Date().toISOString();
  var indexSheet = ss.getSheetByName(SHEET_NAMES.PIPELINES);
  var idxRow = findPipelineIndexRow_(indexSheet, id);
  var metaRow = [safeTextCell_(id), name, description, JSON.stringify(headers), finalRowCount, nowIso];
  if (idxRow === -1) {
    appendRowPlainText_(indexSheet, metaRow);
  } else {
    var mRange = indexSheet.getRange(idxRow, 1, 1, 6);
    mRange.setNumberFormat('@');
    mRange.setValues([metaRow]);
  }
  SpreadsheetApp.flush();
  logActivity_(
    ss,
    'INFO',
    'upsertPipeline',
    rawName + ' (' + mode + ', +' + syncStats.inserted + ' ~' + syncStats.updated + ' =' + syncStats.skipped + ' -' + syncStats.deleted + ', total ' + finalRowCount + ')'
  );

  return {
    ok: true,
    version: SCRIPT_VERSION,
    email: safeEffectiveEmail_(),
    pipeline: {
      id: id,
      name: rawName,
      description: rawDescription,
      headers: headers,
      rowCount: finalRowCount,
      updatedAt: nowIso,
    },
    syncStats: syncStats,
    sheetUrl: ss.getUrl(),
  };
}

function getActiveCampaignsForPipeline_(ss, pipelineId) {
  var cSheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
  if (!cSheet || cSheet.getLastRow() < 2) return [];
  var vals = cSheet.getRange(2, 1, cSheet.getLastRow() - 1, 17).getValues();
  var active = [];
  for (var i = 0; i < vals.length; i++) {
    var pid = String(vals[i][2] || '');
    var st = String(vals[i][16] || '');
    if (pid === pipelineId && (st === 'SCHEDULED' || st === 'RUNNING' || st === 'PAUSED_QUOTA' || st === 'CREATING')) {
      active.push({ id: String(vals[i][0]), name: unprotectEmailText_(vals[i][1]), status: st });
    }
  }
  return active;
}

function deletePipeline_(ss, pipelineId, force) {
  return withScriptLock_(ACTION_LOCK_TIMEOUT_MS, function () {
    return deletePipelineNoLock_(ss, pipelineId, force);
  });
}

function deletePipelineNoLock_(ss, pipelineId, force) {
  var id = sanitizePipelineId_(pipelineId);
  var activeCampaigns = getActiveCampaignsForPipeline_(ss, id);
  if (activeCampaigns.length > 0 && !force) {
    return {
      ok: false,
      code: 'PIPELINE_HAS_ACTIVE_CAMPAIGNS',
      error: 'Cannot delete pipeline while ' + activeCampaigns.length + ' active campaign(s) reference it. Pause or cancel them first, or confirm force delete.',
      activeCampaigns: activeCampaigns,
    };
  }
  var indexSheet = ss.getSheetByName(SHEET_NAMES.PIPELINES);
  var idxRow = findPipelineIndexRow_(indexSheet, id);
  if (idxRow !== -1) {
    indexSheet.deleteRow(idxRow);
  }
  var tab = ss.getSheetByName(pipelineTabName_(id));
  if (tab && ss.getSheets().length > 1) {
    ss.deleteSheet(tab);
  }
  logActivity_(ss, 'INFO', 'deletePipeline', id + (force ? ' (forced)' : ''));
  return { ok: true, deletedId: id };
}

function updatePipelineRow_(ss, payload) {
  return withScriptLock_(ACTION_LOCK_TIMEOUT_MS, function () {
    return updatePipelineRowNoLock_(ss, payload);
  });
}

function updatePipelineRowNoLock_(ss, payload) {
  var id = sanitizePipelineId_(payload.pipelineId);
  var rowId = String(payload.rowId || '').trim();
  if (!rowId) return { ok: false, error: 'rowId is required.' };
  var updates = payload.cells;
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    return { ok: false, error: 'cells object is required.' };
  }
  var tab = ss.getSheetByName(pipelineTabName_(id));
  if (!tab || tab.getLastRow() < 2) {
    return { ok: false, error: 'Pipeline not found or empty.' };
  }
  var numCols = tab.getLastColumn();
  var headers = tab.getRange(1, 1, 1, numCols).getValues()[0].map(function (h) { return unprotectEmailText_(String(h || '').trim()); });
  var idCol = headers.indexOf('_rowId');
  if (idCol === -1) return { ok: false, error: 'Missing _rowId column.' };
  var ids = tab.getRange(2, idCol + 1, tab.getLastRow() - 1, 1).getValues();
  var targetSheetRow = -1;
  for (var i = 0; i < ids.length; i++) {
    if (unprotectEmailText_(String(ids[i][0])) === rowId) {
      targetSheetRow = i + 2;
      break;
    }
  }
  if (targetSheetRow === -1) {
    return { ok: false, error: 'Row not found: ' + rowId };
  }
  var rowRange = tab.getRange(targetSheetRow, 1, 1, numCols);
  var rowVals = rowRange.getValues()[0];
  Object.keys(updates).forEach(function (key) {
    var colIdx = headers.indexOf(key);
    if (colIdx !== -1 && key !== '_rowId') {
      rowVals[colIdx] = safeTextCell_(updates[key]);
    }
  });
  rowRange.setNumberFormat('@');
  rowRange.setValues([rowVals]);
  updatePipelineTimestamp_(ss, id, tab.getLastRow() - 1);
  return { ok: true, rowId: rowId };
}

function addPipelineRow_(ss, payload) {
  return withScriptLock_(ACTION_LOCK_TIMEOUT_MS, function () {
    return addPipelineRowNoLock_(ss, payload);
  });
}

function addPipelineRowNoLock_(ss, payload) {
  var id = sanitizePipelineId_(payload.pipelineId);
  var cells = (payload.cells && typeof payload.cells === 'object' && !Array.isArray(payload.cells)) ? payload.cells : {};
  var tab = ss.getSheetByName(pipelineTabName_(id));
  if (!tab) return { ok: false, error: 'Pipeline not found.' };
  var numCols = Math.max(1, tab.getLastColumn());
  var headers = tab.getRange(1, 1, 1, numCols).getValues()[0].map(function (h) { return unprotectEmailText_(String(h || '').trim()); });
  var rowId = String(payload.rowId || ('r_' + Date.now() + '_' + Math.floor(Math.random() * 1000)));
  var rowVals = headers.map(function (h) {
    if (h === '_rowId') return safeTextCell_(rowId);
    return safeTextCell_(cells[h]);
  });
  var nextRow = appendRowPlainText_(tab, rowVals);
  updatePipelineTimestamp_(ss, id, Math.max(0, nextRow - 1));
  return { ok: true, rowId: rowId };
}

function deletePipelineRow_(ss, payload) {
  return withScriptLock_(ACTION_LOCK_TIMEOUT_MS, function () {
    return deletePipelineRowNoLock_(ss, payload);
  });
}

function deletePipelineRowNoLock_(ss, payload) {
  var id = sanitizePipelineId_(payload.pipelineId);
  var rowId = String(payload.rowId || '').trim();
  if (!rowId) return { ok: false, error: 'rowId is required.' };
  var tab = ss.getSheetByName(pipelineTabName_(id));
  if (!tab || tab.getLastRow() < 2) return { ok: false, error: 'Pipeline not found.' };
  var numCols = tab.getLastColumn();
  var headers = tab.getRange(1, 1, 1, numCols).getValues()[0].map(function (h) { return unprotectEmailText_(String(h || '').trim()); });
  var idCol = headers.indexOf('_rowId');
  if (idCol === -1) return { ok: false, error: 'Missing _rowId column.' };
  var ids = tab.getRange(2, idCol + 1, tab.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (unprotectEmailText_(String(ids[i][0])) === rowId) {
      tab.deleteRow(i + 2);
      updatePipelineTimestamp_(ss, id, Math.max(0, tab.getLastRow() - 1));
      return { ok: true, deletedRowId: rowId };
    }
  }
  return { ok: false, error: 'Row not found.' };
}

function updatePipelineTimestamp_(ss, pipelineId, rowCount) {
  var indexSheet = ss.getSheetByName(SHEET_NAMES.PIPELINES);
  var idxRow = findPipelineIndexRow_(indexSheet, pipelineId);
  if (idxRow !== -1) {
    indexSheet.getRange(idxRow, 5, 1, 2).setValues([[rowCount, new Date().toISOString()]]);
  }
}

// ---------------------------------------------------------------------------
// Personalization, HTML Safety & Idempotent Campaign Scheduling
// ---------------------------------------------------------------------------

function normalizeTokenKey_(key) {
  return String(key || '').trim().toLowerCase().replace(/[\s_\-]+/g, '_');
}

function applyVariables_(template, rowObj, options) {
  var text = String(template || '');
  var htmlEscape = Boolean(options && options.htmlEscape);
  var normMap = {};
  Object.keys(rowObj || {}).forEach(function (k) {
    normMap[normalizeTokenKey_(k)] = rowObj[k];
  });
  var unresolvedSet = {};
  var unresolvedList = [];
  var rendered = text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, function (_, rawKey) {
    var key = String(rawKey || '').trim();
    var value;
    var found = false;
    if (rowObj && Object.prototype.hasOwnProperty.call(rowObj, key)) {
      value = rowObj[key];
      found = true;
    } else {
      var nk = normalizeTokenKey_(key);
      if (Object.prototype.hasOwnProperty.call(normMap, nk)) {
        value = normMap[nk];
        found = true;
      }
    }
    if (!found) {
      if (!unresolvedSet[key]) {
        unresolvedSet[key] = true;
        unresolvedList.push(key);
      }
      return '';
    }
    var strVal = value === null || value === undefined ? '' : String(value);
    return htmlEscape ? escapeHtml_(strVal) : strVal;
  });
  return { text: rendered, unresolved: unresolvedList };
}

/**
 * Cross-campaign duplicate guard.
 * Default scope is 'pipeline' (matching v2.1 behavior); callers may pass dedupeScope: 'account'
 * to deduplicate across all pipelines on this account.
 * Includes PENDING, SENDING, SENT, and UNKNOWN_VERIFY (excludes FAILED and CANCELLED).
 */
function getAlreadySentRecipientsForPipeline_(queueSheet, pipelineId, dedupeScope) {
  var blockedSet = {};
  if (!queueSheet || queueSheet.getLastRow() < 2) return blockedSet;
  var accountWide = String(dedupeScope || 'pipeline').toLowerCase() === 'account';
  var vals = queueSheet.getRange(2, 1, queueSheet.getLastRow() - 1, 11).getValues();
  for (var i = 0; i < vals.length; i++) {
    var st = String(vals[i][10]);
    if (
      (accountWide || String(vals[i][2]) === pipelineId) &&
      (st === 'PENDING' || st === 'SENT' || st === 'SENDING' || st === 'UNKNOWN_VERIFY')
    ) {
      var rec = unprotectEmailText_(vals[i][4] || '').trim().toLowerCase();
      if (rec) blockedSet[rec] = true;
    }
  }
  return blockedSet;
}

function scheduleCampaign_(ss, payload) {
  var clientRequestId = String(payload.clientRequestId || '').trim().slice(0, 128);
  var name = stripHeaderControls_(payload.name || 'Untitled Campaign', MAX_CAMPAIGN_NAME_LENGTH) || 'Untitled Campaign';
  var pipelineId = sanitizePipelineId_(payload.pipelineId || '');
  var pipelineName = stripHeaderControls_(payload.pipelineName || pipelineId, 120);
  var emailColumn = stripHeaderControls_(payload.emailColumn || '', 80);
  var ccColumn = stripHeaderControls_(payload.ccColumn || '', 80);
  var bccColumn = stripHeaderControls_(payload.bccColumn || '', 80);
  var ccTemplate = stripHeaderControls_(payload.ccTemplate || payload.cc || '', 1000);
  var bccTemplate = stripHeaderControls_(payload.bccTemplate || payload.bcc || '', 1000);
  var subjectTemplate = stripHeaderControls_(payload.subjectTemplate || '', MAX_SUBJECT_LENGTH);
  var bodyTemplate = String(payload.bodyTemplate || '');
  var isHtml = payload.isHtml === true;
  var senderName = stripHeaderControls_(payload.senderName || '', MAX_SENDER_NAME_LENGTH);
  var replyTo = String(payload.replyTo || '').trim();
  var timezone = stripHeaderControls_(payload.timezone || 'UTC', 64) || 'UTC';
  var skipAlreadySent = payload.skipAlreadySent !== false && payload.allowResendDuplicates !== true;
  var dedupeScope = String(payload.dedupeScope || 'pipeline').toLowerCase() === 'account' ? 'account' : 'pipeline';

  if (payload.isHtml !== undefined && typeof payload.isHtml !== 'boolean') {
    return { ok: false, code: 'VALIDATION_ERROR', error: 'isHtml must be true or false.' };
  }
  if (!subjectTemplate) {
    return { ok: false, code: 'VALIDATION_ERROR', error: 'Subject line is required.' };
  }
  if (!bodyTemplate.trim() || bodyTemplate.length > MAX_BODY_LENGTH) {
    return { ok: false, code: 'VALIDATION_ERROR', error: 'Email body is required and must be under 200,000 characters.' };
  }
  if (replyTo && !isValidEmail_(replyTo)) {
    return { ok: false, code: 'VALIDATION_ERROR', error: 'Reply-To email address is invalid.' };
  }

  var delayCheck = parseBoundedInt_(payload.delaySeconds, 30, 5, 86400, 'delaySeconds');
  if (!delayCheck.ok) return { ok: false, code: 'VALIDATION_ERROR', error: delayCheck.error };
  var delaySeconds = delayCheck.value;

  var maxCheck = parseBoundedInt_(payload.maxEmails, 50, 1, 5000, 'maxEmails');
  if (!maxCheck.ok) return { ok: false, code: 'VALIDATION_ERROR', error: maxCheck.error };
  var maxEmails = maxCheck.value;

  var startAtDate;
  if (payload.startAt !== undefined && payload.startAt !== null && String(payload.startAt).trim() !== '') {
    var dateCheck = parseStrictIsoDate_(payload.startAt, 'startAt');
    if (!dateCheck.ok) return { ok: false, code: 'VALIDATION_ERROR', error: dateCheck.error };
    startAtDate = dateCheck.date;
  } else {
    startAtDate = new Date();
  }
  if (startAtDate.getTime() < Date.now() - 24 * 60 * 60 * 1000) {
    return { ok: false, code: 'VALIDATION_ERROR', error: 'startAt cannot be more than 24 hours in the past.' };
  }
  if (startAtDate.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000) {
    return { ok: false, code: 'VALIDATION_ERROR', error: 'startAt cannot be more than 1 year in the future.' };
  }
  var startAtIso = startAtDate.toISOString();

  var rows = Array.isArray(payload.rows) ? payload.rows : [];
  if (rows.length === 0) {
    return { ok: false, code: 'VALIDATION_ERROR', error: 'No recipient rows provided to schedule.' };
  }
  if (rows.length > MAX_ROWS_PER_REQUEST) {
    return { ok: false, code: 'VALIDATION_ERROR', error: 'Too many candidate rows (max ' + MAX_ROWS_PER_REQUEST + ').' };
  }

  if (emailColumn) {
    var firstCells = rows[0] && rows[0].cells && typeof rows[0].cells === 'object' ? rows[0].cells : rows[0];
    if (!firstCells || !Object.prototype.hasOwnProperty.call(firstCells, emailColumn)) {
      return { ok: false, code: 'VALIDATION_ERROR', error: 'Selected emailColumn "' + emailColumn + '" does not exist in provided rows.' };
    }
  }

  var payloadHash = clientRequestId
    ? computeCampaignPayloadHash_({
        name: name,
        pipelineId: pipelineId,
        emailColumn: emailColumn,
        subjectTemplate: subjectTemplate,
        bodyTemplate: bodyTemplate,
        isHtml: isHtml,
        senderName: senderName,
        replyTo: replyTo,
        timezone: timezone,
        delaySeconds: delaySeconds,
        maxEmails: maxEmails,
        startAtIso: startAtIso,
        skipAlreadySent: skipAlreadySent,
        dedupeScope: dedupeScope,
        rows: rows,
      })
    : '';

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(ACTION_LOCK_TIMEOUT_MS)) {
    return { ok: false, code: 'LOCK_TIMEOUT', error: 'Queue is currently busy. Try scheduling again in a few seconds.' };
  }

  try {
    // Reconcile pending controls and recover any orphaned CREATING campaigns first
    reconcilePendingControlsInternal_(ss);
    recoverOrphanedCreatingCampaigns_(ss);

    var queueSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
    var reqRowIdx = -1;

    // Payload-bound idempotency check with Campaigns col 24 fallback
    if (clientRequestId) {
      var prevReq = findRequestRecord_(ss, clientRequestId);
      if (prevReq) {
        reqRowIdx = prevReq.rowIdx;
        if (prevReq.payloadHash && prevReq.payloadHash !== payloadHash) {
          return {
            ok: false,
            code: 'REQUEST_ID_CONFLICT',
            error: 'This clientRequestId was already used with different campaign parameters. Generate a new request ID.',
          };
        }
        if (prevReq.status === 'COMPLETED') {
          if (prevReq.responseJson) {
            try {
              var cached = JSON.parse(prevReq.responseJson);
              if (cached && typeof cached === 'object' && !cached.truncated) {
                cached.deduplicated = true;
                return cached;
              }
            } catch (_) {
              // Corrupt/truncated JSON: attempt safe campaign recovery instead of creating a duplicate
            }
          }
          var existingForCompleted = findCampaignByRequestId_(ss, clientRequestId);
          if (existingForCompleted) {
            return buildRecoveredCampaignResponse_(ss, existingForCompleted);
          }
          return {
            ok: false,
            code: 'REQUEST_RECORD_CORRUPT',
            error: 'Previous request record could not be parsed. Verify Campaigns before retrying with a new request ID.',
          };
        }
        if (prevReq.status === 'IN_PROGRESS') {
          var existingInProg = findCampaignByRequestId_(ss, clientRequestId);
          if (existingInProg) {
            var campStatus = String(existingInProg.data[16] || '');
            var campCid = String(existingInProg.data[0] || '');
            if (campStatus === 'SCHEDULED' || campStatus === 'RUNNING' || campStatus === 'COMPLETED' || campStatus === 'PAUSED' || campStatus === 'PAUSED_QUOTA' || campStatus === 'CANCELLED') {
              var recovered = buildRecoveredCampaignResponse_(ss, existingInProg);
              saveRequestRecord_(ss, clientRequestId, 'scheduleCampaign', 'COMPLETED', recovered, payloadHash, reqRowIdx);
              return recovered;
            }
            var inProgTs = existingInProg.data[18] || existingInProg.data[17];
            var inProgMs = inProgTs ? new Date(inProgTs).getTime() : 0;
            var isStale = !inProgMs || isNaN(inProgMs) || (Date.now() - inProgMs) >= STALE_IN_PROGRESS_MS;
            if (!isStale) {
              return {
                ok: false,
                code: 'REQUEST_IN_PROGRESS',
                error: 'This campaign request is already being processed. Refresh Campaigns before retrying.',
              };
            }
            // Stale CREATING or FAILED_CREATE: cancel partial queue rows and mark FAILED so retry is safe
            cancelPartialQueueRows_(queueSheet, campCid, 'Cancelled stale partial campaign before retry.');
            var cSheetRec = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
            cSheetRec.getRange(existingInProg.rowIdx, 17).setValue('FAILED_CREATE');
            cSheetRec.getRange(existingInProg.rowIdx, 20).setValue(safeTextCell_('Recovered stale IN_PROGRESS campaign; safe to retry.'));
            SpreadsheetApp.flush();
            saveRequestRecord_(ss, clientRequestId, 'scheduleCampaign', 'FAILED', { ok: false, code: 'PARTIAL_CREATE_RECOVERED', campaignId: campCid }, payloadHash, reqRowIdx);
            return {
              ok: false,
              code: 'PARTIAL_CREATE_RECOVERED',
              campaignId: campCid,
              error: 'Previous interrupted campaign creation was safely cleaned up (no emails sent). Retry now to schedule cleanly.',
            };
          }
          // No campaign row was created for IN_PROGRESS entry: only recover if stale
          var reqTsRaw = prevReq.updatedAt || prevReq.createdAt;
          var reqMs = reqTsRaw ? new Date(reqTsRaw).getTime() : 0;
          if (reqMs && isFinite(reqMs) && (Date.now() - reqMs) < STALE_IN_PROGRESS_MS) {
            return {
              ok: false,
              code: 'REQUEST_IN_PROGRESS',
              error: 'This campaign request is already being processed. Refresh Campaigns before retrying.',
            };
          }
          // Stale IN_PROGRESS with zero campaign row -> safe to continue creation
        }
      } else {
        // Fallback when Requests row was pruned by age retention: check Campaigns col 24
        var fallbackCamp = findCampaignByRequestId_(ss, clientRequestId);
        if (fallbackCamp) {
          return buildRecoveredCampaignResponse_(ss, fallbackCamp);
        }
      }
    }

    var alreadyBlocked = skipAlreadySent ? getAlreadySentRecipientsForPipeline_(queueSheet, pipelineId, dedupeScope) : {};
    var seenInBatch = {};

    var campaignId = 'cmp_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
    var queueRows = [];
    var skippedInvalid = 0;
    var skippedDuplicate = 0;
    var unresolvedSet = {};
    var unresolvedVariables = [];

    for (var i = 0; i < rows.length && queueRows.length < maxEmails; i++) {
      var rowItem = rows[i] || {};
      var cells = rowItem.cells && typeof rowItem.cells === 'object' ? rowItem.cells : rowItem;
      var recipient = String(emailColumn ? (cells[emailColumn] || '') : (rowItem.recipient || '')).trim();
      var recLower = recipient.toLowerCase();
      if (!isValidEmail_(recipient)) {
        skippedInvalid++;
        continue;
      }
      if (seenInBatch[recLower] || alreadyBlocked[recLower]) {
        skippedDuplicate++;
        continue;
      }
      seenInBatch[recLower] = true;

      var subjRes = applyVariables_(subjectTemplate, cells, { htmlEscape: false });
      var bodyRes = applyVariables_(bodyTemplate, cells, { htmlEscape: isHtml });
      var combinedUnresolved = subjRes.unresolved.concat(bodyRes.unresolved);
      for (var u = 0; u < combinedUnresolved.length; u++) {
        if (!unresolvedSet[combinedUnresolved[u]]) {
          unresolvedSet[combinedUnresolved[u]] = true;
          unresolvedVariables.push(combinedUnresolved[u]);
        }
      }

      var renderedSubject = stripHeaderControls_(subjRes.text, MAX_SUBJECT_LENGTH);
      var renderedBody = safeTextCell_(bodyRes.text);
      var ccParts = [];
      if (ccTemplate) {
        ccParts.push(applyVariables_(ccTemplate, cells, { htmlEscape: false }).text);
      }
      if (ccColumn && cells[ccColumn] !== undefined && cells[ccColumn] !== null) {
        ccParts.push(String(cells[ccColumn]));
      }
      var bccParts = [];
      if (bccTemplate) {
        bccParts.push(applyVariables_(bccTemplate, cells, { htmlEscape: false }).text);
      }
      if (bccColumn && cells[bccColumn] !== undefined && cells[bccColumn] !== null) {
        bccParts.push(String(cells[bccColumn]));
      }
      var renderedCc = normalizeEmailList_(ccParts.join(','));
      var renderedBcc = normalizeEmailList_(bccParts.join(','));
      var queueId = 'q_' + campaignId + '_' + (queueRows.length + 1);
      var rowId = String(rowItem.id || cells._rowId || ('r_' + i));
      var itemTime = new Date(startAtDate.getTime() + queueRows.length * delaySeconds * 1000);
      queueRows.push([
        queueId, campaignId, pipelineId, safeTextCell_(rowId), safeTextCell_(recipient),
        safeTextCell_(renderedSubject), renderedBody, isHtml, safeTextCell_(senderName), safeTextCell_(replyTo),
        'PENDING', itemTime.toISOString(), '', 0, '', '', '',
        safeTextCell_(renderedCc), safeTextCell_(renderedBcc)
      ]);
    }

    if (queueRows.length === 0) {
      return {
        ok: false,
        code: 'NO_ELIGIBLE_RECIPIENTS',
        error: 'No eligible email addresses found (skipped ' + skippedInvalid + ' invalid, ' + skippedDuplicate + ' already queued/sent/in-flight/duplicate).',
      };
    }

    if (clientRequestId) {
      reqRowIdx = saveRequestRecord_(ss, clientRequestId, 'scheduleCampaign', 'IN_PROGRESS', null, payloadHash, reqRowIdx);
    }

    // Two-phase transactional campaign creation: CREATING -> write queue -> SCHEDULED
    var nowIso = new Date().toISOString();
    var campaignsSheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
    var campRowIdx = appendRowPlainText_(campaignsSheet, [
      campaignId, safeTextCell_(name), pipelineId, safeTextCell_(pipelineName), safeTextCell_(emailColumn),
      safeTextCell_(subjectTemplate), safeTextCell_(bodyTemplate), isHtml, safeTextCell_(senderName), safeTextCell_(replyTo),
      startAtIso, String(delaySeconds), String(maxEmails), String(queueRows.length), '0',
      '0', 'CREATING', nowIso, nowIso, '',
      startAtIso, safeTextCell_(timezone), '', safeTextCell_(clientRequestId),
      '', '0'
    ]);
    SpreadsheetApp.flush();

    try {
      writeMatrixChunked_(queueSheet, queueSheet.getLastRow() + 1, 1, queueRows, true);
      campaignsSheet.getRange(campRowIdx, 17).setValue('SCHEDULED');
      campaignsSheet.getRange(campRowIdx, 19).setValue(new Date().toISOString());
      setCampaignControlStamp_(campaignId, 'SCHEDULED');
      SpreadsheetApp.flush();
    } catch (writeErr) {
      var errText = redactSecretMessage_(String(writeErr && writeErr.message ? writeErr.message : writeErr));
      // Clean up any partially written queue rows so FAILED_CREATE never strands recipients as PENDING
      var cleaned = 0;
      try {
        cleaned = cancelPartialQueueRows_(queueSheet, campaignId, 'Queue write interrupted: ' + errText.slice(0, 140));
      } catch (_) {}
      campaignsSheet.getRange(campRowIdx, 17).setValue('FAILED_CREATE');
      campaignsSheet.getRange(campRowIdx, 19).setValue(new Date().toISOString());
      campaignsSheet.getRange(campRowIdx, 20).setValue(safeTextCell_(errText + (cleaned ? ' (' + cleaned + ' partial row(s) cancelled).' : '')));
      setCampaignControlStamp_(campaignId, 'CANCELLED');
      try { SpreadsheetApp.flush(); } catch (_) {}
      if (clientRequestId) {
        saveRequestRecord_(ss, clientRequestId, 'scheduleCampaign', 'FAILED', {
          ok: false,
          code: 'PARTIAL_CREATE_FAILED',
          campaignId: campaignId,
          cancelledPartialRows: cleaned,
          error: 'Queue write interrupted.',
        }, payloadHash, reqRowIdx);
      }
      logActivity_(ss, 'ERROR', 'scheduleCampaign', campaignId + ' FAILED_CREATE — ' + errText + ' (cancelled ' + cleaned + ' partial rows)');
      return {
        ok: false,
        code: 'PARTIAL_CREATE_FAILED',
        campaignId: campaignId,
        cancelledPartialRows: cleaned,
        error: 'Campaign queue write failed mid-way. Partial rows were cancelled safely so recipients are not blocked; retry to create cleanly.',
      };
    }

    scheduleNextTrigger_(ss);
    logActivity_(
      ss,
      'INFO',
      'scheduleCampaign',
      name + ' — queued ' + queueRows.length + ' (skipped ' + skippedInvalid + ' invalid, ' + skippedDuplicate + ' dup/queued/sent, scope=' + dedupeScope + '), start ' + startAtIso + ' (' + timezone + '), delay ' + delaySeconds + 's'
    );

    var response = {
      ok: true,
      version: SCRIPT_VERSION,
      campaignId: campaignId,
      clientRequestId: clientRequestId || undefined,
      dedupeScope: dedupeScope,
      queued: queueRows.length,
      skippedInvalid: skippedInvalid,
      skippedDuplicate: skippedDuplicate,
      unresolvedVariables: unresolvedVariables,
      startAt: startAtIso,
      timezone: timezone,
      delaySeconds: delaySeconds,
      remainingQuota: safeRemainingQuota_(),
      triggerTiming: getTriggerMeta_(),
      sheetUrl: ss.getUrl(),
    };
    if (clientRequestId) {
      saveRequestRecord_(ss, clientRequestId, 'scheduleCampaign', 'COMPLETED', response, payloadHash, reqRowIdx);
    }
    return response;
  } finally {
    lock.releaseLock();
  }
}

function promoteStaleSendingRows_(qSheet, qVals) {
  if (!qSheet || !qVals || qVals.length === 0) return 0;
  var now = Date.now();
  var dirty = false;
  var promoted = 0;
  for (var i = 0; i < qVals.length; i++) {
    if (String(qVals[i][10]) === 'SENDING') {
      var startedRaw = qVals[i][15];
      var startedMs = startedRaw ? new Date(startedRaw).getTime() : 0;
      if (!startedMs || isNaN(startedMs) || (now - startedMs) > STALE_SENDING_MS) {
        qVals[i][10] = 'UNKNOWN_VERIFY';
        qVals[i][14] = 'Run interrupted before confirming SENT. Verify in Sent Mail before resending to prevent duplicates.';
        dirty = true;
        promoted++;
      }
    }
  }
  if (dirty) {
    qSheet.getRange(2, 11, qVals.length, 7).setValues(
      qVals.map(function (r) {
        return [r[10], r[11], r[12], r[13], r[14], r[15], r[16] || ''];
      })
    );
    SpreadsheetApp.flush();
  }
  return promoted;
}

function listCampaigns_(ss) {
  var sheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
  if (!sheet || sheet.getLastRow() < 2) return [];

  var sendingByCamp = {};
  var unknownByCamp = {};
  var pendingByCamp = {};
  var sentByCamp = {};
  var failedByCamp = {};
  var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
  if (qSheet && qSheet.getLastRow() >= 2) {
    var qCols = Math.min(17, Math.max(16, qSheet.getLastColumn()));
    var qVals = qSheet.getRange(2, 1, qSheet.getLastRow() - 1, qCols).getValues();
    var now = Date.now();
    for (var q = 0; q < qVals.length; q++) {
      var cidKey = String(qVals[q][1]);
      var qst = String(qVals[q][10]);
      if (qst === 'SENT') {
        sentByCamp[cidKey] = (sentByCamp[cidKey] || 0) + 1;
      } else if (qst === 'FAILED') {
        failedByCamp[cidKey] = (failedByCamp[cidKey] || 0) + 1;
      } else if (qst === 'PENDING') {
        pendingByCamp[cidKey] = (pendingByCamp[cidKey] || 0) + 1;
      } else if (qst === 'UNKNOWN_VERIFY') {
        unknownByCamp[cidKey] = (unknownByCamp[cidKey] || 0) + 1;
      } else if (qst === 'SENDING') {
        var sMs = qVals[q][15] ? new Date(qVals[q][15]).getTime() : 0;
        if (!sMs || isNaN(sMs) || (now - sMs) > STALE_SENDING_MS) {
          unknownByCamp[cidKey] = (unknownByCamp[cidKey] || 0) + 1;
        } else {
          sendingByCamp[cidKey] = (sendingByCamp[cidKey] || 0) + 1;
        }
      }
    }
  }

  var pendingMap = getPendingControls_();
  var cCols = Math.min(26, Math.max(20, sheet.getLastColumn()));
  var vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, cCols).getValues();
  var out = [];
  for (var i = vals.length - 1; i >= 0; i--) {
    var r = vals[i];
    if (!r[0]) continue;
    var cid = String(r[0]);
    var total = Number(r[13] || 0);
    var sent = sentByCamp[cid] !== undefined ? sentByCamp[cid] : Number(r[14] || 0);
    var failed = failedByCamp[cid] !== undefined ? failedByCamp[cid] : Number(r[15] || 0);
    var pending = pendingByCamp[cid] || 0;
    var sending = sendingByCamp[cid] || 0;
    var unknownCount = unknownByCamp[cid] || 0;
    var pendingIntent = (pendingMap[cid] && pendingMap[cid].action) || String(r[22] || '');
    out.push({
      id: cid,
      name: unprotectEmailText_(r[1] || ''),
      pipelineId: String(r[2] || ''),
      pipelineName: unprotectEmailText_(r[3] || ''),
      emailColumn: unprotectEmailText_(r[4] || ''),
      subjectTemplate: unprotectEmailText_(r[5] || ''),
      isHtml: r[7] === true || String(r[7]).toLowerCase() === 'true',
      startAt: String(r[10] || ''),
      delaySeconds: Number(r[11] || 30),
      maxEmails: Number(r[12] || 0),
      totalQueued: total,
      sentCount: sent,
      failedCount: failed,
      pendingCount: pending,
      sendingCount: sending,
      stuckCount: unknownCount,
      unknownCount: unknownCount,
      status: String(r[16] || 'SCHEDULED'),
      createdAt: String(r[17] || ''),
      updatedAt: String(r[18] || ''),
      lastError: unprotectEmailText_(r[19] || ''),
      nextEligibleAt: String(r[20] || ''),
      timezone: unprotectEmailText_(r[21] || 'UTC') || 'UTC',
      pendingControl: pendingIntent,
      quotaResumeAfter: String(r[24] || ''),
      quotaRetries: Number(r[25] || 0),
    });
  }
  return out;
}

function getCampaignLogs_(ss, campaignId) {
  var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
  if (!qSheet || qSheet.getLastRow() < 2) {
    return { ok: true, items: [] };
  }
  var qCols = Math.min(19, Math.max(16, qSheet.getLastColumn()));
  var vals = qSheet.getRange(2, 1, qSheet.getLastRow() - 1, qCols).getValues();
  var now = Date.now();
  var items = [];
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (campaignId && String(r[1]) !== campaignId) continue;
    var st = String(r[10]);
    if (st === 'SENDING') {
      var sMs = r[15] ? new Date(r[15]).getTime() : 0;
      if (!sMs || isNaN(sMs) || (now - sMs) > STALE_SENDING_MS) {
        st = 'UNKNOWN_VERIFY';
      }
    }
    items.push({
      queueId: String(r[0]),
      campaignId: String(r[1]),
      pipelineId: String(r[2]),
      rowId: unprotectEmailText_(r[3]),
      recipient: unprotectEmailText_(r[4]),
      subject: unprotectEmailText_(r[5]),
      status: st,
      scheduledAt: String(r[11]),
      sentAt: String(r[12]),
      attempts: Number(r[13] || 0),
      error: unprotectEmailText_(r[14] || ''),
      sendingStartedAt: String(r[15] || ''),
      reconcileStatus: String(r[16] || ''),
      cc: unprotectEmailText_(r[17] || ''),
      bcc: unprotectEmailText_(r[18] || ''),
    });
  }
  return { ok: true, items: items };
}

function findCampaignRow_(ss, campaignId) {
  var sheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
  if (!sheet || sheet.getLastRow() < 2) return -1;
  var ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === campaignId) return i + 2;
  }
  return -1;
}

function setCampaignStatusLocked_(ss, campaignId, status, errorMsg) {
  if (!campaignId) return { ok: false, error: 'campaignId is required.' };
  // Durably persist per-campaign intent first? Only queue on lock timeout so normal path stays clean.
  setCampaignControlStamp_(campaignId, status);

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(ACTION_LOCK_TIMEOUT_MS)) {
    savePendingControl_(campaignId, status);
    return {
      ok: false,
      code: 'LOCK_TIMEOUT_QUEUED_INTENT',
      campaignId: campaignId,
      status: status,
      pendingSync: true,
      error: 'Campaign queue is busy sending an email. Your ' + status + ' intent has been queued durably and will be applied automatically before the next send.',
    };
  }
  try {
    reconcilePendingControlsInternal_(ss);
    savePendingControl_(campaignId, '');
    return setCampaignStatusInternal_(ss, campaignId, status, errorMsg, true);
  } finally {
    lock.releaseLock();
  }
}

function setCampaignStatusInternal_(ss, campaignId, status, errorMsg, reschedule) {
  var row = findCampaignRow_(ss, campaignId);
  if (row === -1) return { ok: false, code: 'NOT_FOUND', error: 'Campaign not found.' };
  var sheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
  var currentStatus = String(sheet.getRange(row, 17).getValue() || '');
  // Never un-cancel a cancelled campaign via pause
  if (currentStatus === 'CANCELLED' && status === 'PAUSED') {
    return { ok: true, campaignId: campaignId, status: 'CANCELLED' };
  }
  sheet.getRange(row, 17).setValue(status);
  sheet.getRange(row, 19).setValue(new Date().toISOString());
  if (errorMsg !== undefined) {
    sheet.getRange(row, 20).setValue(safeTextCell_(errorMsg));
  }
  sheet.getRange(row, 23).setValue('');
  if (status === 'SCHEDULED') {
    sheet.getRange(row, 25).setValue('');
    sheet.getRange(row, 26).setValue('0');
  }
  setCampaignControlStamp_(campaignId, status);
  SpreadsheetApp.flush();
  if (reschedule !== false) {
    scheduleNextTrigger_(ss);
  }
  logActivity_(ss, 'INFO', 'setCampaignStatus', campaignId + ' -> ' + status);
  return { ok: true, campaignId: campaignId, status: status };
}

function resumeCampaignLocked_(ss, campaignId) {
  if (!campaignId) return { ok: false, error: 'campaignId is required.' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(ACTION_LOCK_TIMEOUT_MS)) {
    return { ok: false, code: 'LOCK_TIMEOUT', error: 'Queue is busy. Please try resuming again in a few seconds.' };
  }
  try {
    reconcilePendingControlsInternal_(ss);
    savePendingControl_(campaignId, '');
    return setCampaignStatusInternal_(ss, campaignId, 'SCHEDULED', '', true);
  } finally {
    lock.releaseLock();
  }
}

function cancelCampaignNoLock_(ss, campaignId) {
  var row = findCampaignRow_(ss, campaignId);
  if (row === -1) return { ok: false, code: 'NOT_FOUND', error: 'Campaign not found.' };
  var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
  var cancelledItems = 0;
  if (qSheet && qSheet.getLastRow() >= 2) {
    var vals = qSheet.getRange(2, 1, qSheet.getLastRow() - 1, 17).getValues();
    var dirty = false;
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][1]) === campaignId && String(vals[i][10]) === 'PENDING') {
        vals[i][10] = 'CANCELLED';
        cancelledItems++;
        dirty = true;
      }
    }
    if (dirty) {
      qSheet.getRange(2, 11, vals.length, 7).setValues(
        vals.map(function (r) {
          return [r[10], r[11], r[12], r[13], r[14], r[15], r[16] || ''];
        })
      );
    }
  }
  var res = setCampaignStatusInternal_(ss, campaignId, 'CANCELLED', '', true);
  res.cancelledPending = cancelledItems;
  return res;
}

function cancelCampaignLocked_(ss, campaignId) {
  if (!campaignId) return { ok: false, error: 'campaignId is required.' };
  setCampaignControlStamp_(campaignId, 'CANCELLED');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(ACTION_LOCK_TIMEOUT_MS)) {
    savePendingControl_(campaignId, 'CANCELLED');
    return {
      ok: false,
      code: 'LOCK_TIMEOUT_QUEUED_INTENT',
      campaignId: campaignId,
      status: 'CANCELLED',
      pendingSync: true,
      error: 'Campaign queue is currently busy. Your CANCEL intent has been durably queued and will halt any remaining unsent items before sending. Note: emails already handed to Gmail cannot be retracted.',
    };
  }
  try {
    reconcilePendingControlsInternal_(ss);
    savePendingControl_(campaignId, '');
    return cancelCampaignNoLock_(ss, campaignId);
  } finally {
    lock.releaseLock();
  }
}

function normalizeEmailList_(raw) {
  var parts = String(raw || '').split(/[,;\n\r]+/);
  var seen = {};
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var em = parts[i].trim();
    if (!em || !isValidEmail_(em)) continue;
    var key = em.toLowerCase();
    if (seen[key]) continue;
    seen[key] = true;
    out.push(em);
  }
  return out.join(',');
}

function deleteCampaignLocked_(ss, campaignId) {
  if (!campaignId) return { ok: false, error: 'campaignId is required.' };
  setCampaignControlStamp_(campaignId, 'CANCELLED');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(ACTION_LOCK_TIMEOUT_MS)) {
    return {
      ok: false,
      code: 'LOCK_TIMEOUT',
      error: 'Campaign queue is currently busy. Please wait a few seconds and try deleting again.',
    };
  }
  try {
    reconcilePendingControlsInternal_(ss);
    savePendingControl_(campaignId, '');
    var cSheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
    var campRow = findCampaignRow_(ss, campaignId);
    if (campRow === -1) {
      return { ok: false, code: 'NOT_FOUND', error: 'Campaign not found.' };
    }

    var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
    var removedQueueRows = 0;
    if (qSheet && qSheet.getLastRow() >= 2) {
      var qCols = Math.min(19, Math.max(17, qSheet.getLastColumn()));
      var qVals = qSheet.getRange(2, 1, qSheet.getLastRow() - 1, qCols).getValues();
      var keep = [];
      for (var i = 0; i < qVals.length; i++) {
        var row = qVals[i];
        while (row.length < 19) row.push('');
        if (String(row[1]) === campaignId) {
          removedQueueRows++;
        } else {
          keep.push(row);
        }
      }
      if (removedQueueRows > 0) {
        qSheet.clearContents();
        var hRange = qSheet.getRange(1, 1, 1, 19);
        hRange.setNumberFormat('@');
        hRange.setValues([[
          'queueId', 'campaignId', 'pipelineId', 'rowId', 'recipient',
          'subject', 'body', 'isHtml', 'senderName', 'replyTo',
          'status', 'scheduledAt', 'sentAt', 'attempts', 'error', 'sendingStartedAt',
          'reconcileStatus', 'cc', 'bcc'
        ]]);
        qSheet.setFrozenRows(1);
        if (keep.length > 0) {
          writeMatrixChunked_(qSheet, 2, 1, keep, true);
        }
      }
    }

    cSheet.deleteRow(campRow);
    try {
      PropertiesService.getScriptProperties().deleteProperty(PENDING_CTRL_PREFIX + campaignId);
    } catch (_) {}
    SpreadsheetApp.flush();
    scheduleNextTrigger_(ss);
    logActivity_(ss, 'INFO', 'deleteCampaign', campaignId + ' (removed ' + removedQueueRows + ' queue rows)');
    return { ok: true, deletedId: campaignId, removedQueueRows: removedQueueRows };
  } finally {
    lock.releaseLock();
  }
}

function escapeGmailSearchQuote_(val) {
  return String(val || '').replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Hardened Sent-Mail reconciliation with bounded pagination.
 * - Unprotects formula-guarded recipient/subject values before searching.
 * - Strips repeated Re:/Fwd:/Fw: prefixes.
 * - Uses a narrower match window (default [-2m, +30m]).
 * - Verifies sender identity when available.
 * - Treats reaching MAX_RECONCILE_THREADS as incomplete evidence -> AMBIGUOUS (never CONFIRMED_SENT).
 */
function reconcileUnknownItemsLocked_(ss, campaignId) {
  if (!campaignId) return { ok: false, error: 'campaignId is required.' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(ACTION_LOCK_TIMEOUT_MS)) {
    return { ok: false, code: 'LOCK_TIMEOUT', error: 'Queue is busy. Try verifying again in a few seconds.' };
  }
  try {
    var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
    if (!qSheet || qSheet.getLastRow() < 2) {
      return { ok: true, confirmedSent: 0, ambiguous: 0, notFound: 0, stillUnknown: 0 };
    }
    var vals = qSheet.getRange(2, 1, qSheet.getLastRow() - 1, 17).getValues();
    promoteStaleSendingRows_(qSheet, vals);

    var effectiveEmail = safeEffectiveEmail_().trim().toLowerCase();
    var windowAfterMs = getReconcileWindowAfterMs_();
    var confirmedSent = 0;
    var ambiguous = 0;
    var notFound = 0;
    var dirty = false;

    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][1]) !== campaignId) continue;
      if (String(vals[i][10]) !== 'UNKNOWN_VERIFY') continue;

      var recipient = unprotectEmailText_(vals[i][4] || '').trim().toLowerCase();
      var subjectRaw = unprotectEmailText_(vals[i][5] || '');
      var subjectNorm = normalizeSubjectForMatch_(subjectRaw);
      var subjectSearch = escapeGmailSearchQuote_(subjectRaw);
      var startedMs = vals[i][15] ? new Date(vals[i][15]).getTime() : 0;
      var windowStart = startedMs ? (startedMs - RECONCILE_WINDOW_BEFORE_MS) : 0;
      var windowEnd = startedMs ? (startedMs + windowAfterMs) : (Date.now() + 60000);

      var query = 'in:sent to:' + recipient + (subjectSearch ? ' subject:"' + subjectSearch.slice(0, 80) + '"' : '') + ' newer_than:14d';
      var matches = [];
      var hitCeiling = false;

      try {
        for (var start = 0; start < MAX_RECONCILE_THREADS; start += RECONCILE_PAGE_SIZE) {
          var threads = GmailApp.search(query, start, RECONCILE_PAGE_SIZE);
          if (!threads || threads.length === 0) break;
          for (var t = 0; t < threads.length; t++) {
            var msgs = threads[t].getMessages();
            for (var m = 0; m < msgs.length; m++) {
              var msgDate = msgs[m].getDate().getTime();
              if (windowStart && msgDate < windowStart) continue;
              if (msgDate > windowEnd) continue;
              if (effectiveEmail && typeof msgs[m].getFrom === 'function') {
                var fromAddrs = extractEmailsFromHeader_(msgs[m].getFrom());
                if (fromAddrs.length > 0 && fromAddrs.indexOf(effectiveEmail) === -1) continue;
              }
              var toAddrs = extractEmailsFromHeader_(msgs[m].getTo());
              if (toAddrs.indexOf(recipient) === -1) continue;
              var msgSubjNorm = normalizeSubjectForMatch_(msgs[m].getSubject());
              if (subjectNorm && msgSubjNorm !== subjectNorm) continue;
              matches.push(new Date(msgDate).toISOString());
            }
          }
          if (threads.length < RECONCILE_PAGE_SIZE) break;
          if (start + RECONCILE_PAGE_SIZE >= MAX_RECONCILE_THREADS) {
            hitCeiling = true;
          }
        }
      } catch (searchErr) {
        return {
          ok: false,
          code: 'GMAIL_SEARCH_ERROR',
          error: 'Could not search Sent Mail (re-authorize script with gmail.readonly scope in appsscript.json): ' + redactSecretMessage_(String(searchErr && searchErr.message ? searchErr.message : searchErr)),
        };
      }

      if (hitCeiling) {
        vals[i][14] = 'Sent Mail search reached ' + MAX_RECONCILE_THREADS + '-thread safety ceiling (' + matches.length + ' match(es) inspected). Evidence is incomplete — manual verification required before resending.';
        vals[i][16] = 'AMBIGUOUS';
        ambiguous++;
        dirty = true;
      } else if (matches.length === 1) {
        vals[i][10] = 'SENT';
        vals[i][12] = matches[0];
        vals[i][14] = 'Confirmed in Gmail Sent Mail (exact sender/recipient, normalized subject & narrow time window; duplicate prevented).';
        vals[i][16] = 'CONFIRMED_SENT';
        confirmedSent++;
        dirty = true;
      } else if (matches.length > 1) {
        vals[i][14] = 'Multiple matching messages (' + matches.length + ') found in Sent Mail. Manual review required before resending.';
        vals[i][16] = 'AMBIGUOUS';
        ambiguous++;
        dirty = true;
      } else {
        vals[i][16] = 'NOT_FOUND';
        notFound++;
        dirty = true;
      }
    }

    if (dirty) {
      qSheet.getRange(2, 11, vals.length, 7).setValues(
        vals.map(function (r) {
          return [r[10], r[11], r[12], r[13], r[14], r[15], r[16] || ''];
        })
      );
      recalcCampaignCounts_(ss, campaignId, vals);
      SpreadsheetApp.flush();
    }

    var stillUnknown = ambiguous + notFound;
    logActivity_(
      ss,
      'INFO',
      'reconcileUnknown',
      campaignId + ' — CONFIRMED_SENT: ' + confirmedSent + ', AMBIGUOUS: ' + ambiguous + ', NOT_FOUND: ' + notFound
    );
    return {
      ok: true,
      confirmedSent: confirmedSent,
      ambiguous: ambiguous,
      notFound: notFound,
      stillUnknown: stillUnknown,
    };
  } finally {
    lock.releaseLock();
  }
}

function recalcCampaignCounts_(ss, campaignId, qVals) {
  var row = findCampaignRow_(ss, campaignId);
  if (row === -1) return;
  var sent = 0;
  var failed = 0;
  for (var j = 0; j < qVals.length; j++) {
    if (String(qVals[j][1]) !== campaignId) continue;
    var st = String(qVals[j][10]);
    if (st === 'SENT') sent++;
    if (st === 'FAILED') failed++;
  }
  var cSheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
  cSheet.getRange(row, 15, 1, 2).setValues([[sent, failed]]);
  cSheet.getRange(row, 19).setValue(new Date().toISOString());
}

function retryFailedCampaignItemsLocked_(ss, campaignId, includeUnknown) {
  if (!campaignId) return { ok: false, error: 'campaignId is required.' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(ACTION_LOCK_TIMEOUT_MS)) {
    return { ok: false, code: 'LOCK_TIMEOUT', error: 'Queue is busy. Try retrying again in a few seconds.' };
  }
  try {
    reconcilePendingControlsInternal_(ss);
    var row = findCampaignRow_(ss, campaignId);
    if (row === -1) return { ok: false, error: 'Campaign not found.' };
    var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
    if (!qSheet || qSheet.getLastRow() < 2) {
      return { ok: false, error: 'Queue is empty.' };
    }
    var vals = qSheet.getRange(2, 1, qSheet.getLastRow() - 1, 17).getValues();
    promoteStaleSendingRows_(qSheet, vals);

    var requeued = 0;
    var nowMs = Date.now();
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][1]) !== campaignId) continue;
      var st = String(vals[i][10]);
      if (st === 'FAILED' || (includeUnknown === true && st === 'UNKNOWN_VERIFY')) {
        vals[i][10] = 'PENDING';
        vals[i][11] = new Date(nowMs + requeued * 30000).toISOString();
        vals[i][14] = '';
        vals[i][15] = '';
        vals[i][16] = '';
        requeued++;
      }
    }
    if (requeued === 0) {
      return { ok: false, error: 'No eligible failed items to retry.' };
    }
    qSheet.getRange(2, 11, vals.length, 7).setValues(
      vals.map(function (r) {
        return [r[10], r[11], r[12], r[13], r[14], r[15], r[16] || ''];
      })
    );

    recalcCampaignCounts_(ss, campaignId, vals);
    var cSheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
    cSheet.getRange(row, 17).setValue('SCHEDULED');
    cSheet.getRange(row, 19, 1, 2).setValues([[new Date().toISOString(), '']]);
    cSheet.getRange(row, 21).setValue(new Date(nowMs).toISOString());
    cSheet.getRange(row, 23).setValue('');
    cSheet.getRange(row, 25).setValue('');
    cSheet.getRange(row, 26).setValue('0');
    setCampaignControlStamp_(campaignId, 'SCHEDULED');
    savePendingControl_(campaignId, '');
    SpreadsheetApp.flush();
    scheduleNextTrigger_(ss);
    logActivity_(ss, 'INFO', 'retryFailed', campaignId + ' — requeued ' + requeued + ' item(s) (includeUnknown=' + Boolean(includeUnknown) + ')');
    return { ok: true, requeued: requeued };
  } finally {
    lock.releaseLock();
  }
}

function pullSyncResults_(ss, pipelineId) {
  var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
  if (!qSheet || qSheet.getLastRow() < 2) {
    return {
      ok: true,
      version: SCRIPT_VERSION,
      email: safeEffectiveEmail_(),
      remainingQuota: safeRemainingQuota_(),
      sheetUrl: ss.getUrl(),
      results: [],
    };
  }
  var qCols = Math.min(17, Math.max(16, qSheet.getLastColumn()));
  var vals = qSheet.getRange(2, 1, qSheet.getLastRow() - 1, qCols).getValues();
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    var r = vals[i];
    if (pipelineId && String(r[2]) !== sanitizePipelineId_(pipelineId)) continue;
    var st = String(r[10]);
    if (st === 'SENT' || st === 'FAILED' || st === 'UNKNOWN_VERIFY') {
      out.push({
        campaignId: String(r[1]),
        pipelineId: String(r[2]),
        rowId: unprotectEmailText_(r[3]),
        recipient: unprotectEmailText_(r[4]),
        status: st,
        sentAt: String(r[12]),
        error: unprotectEmailText_(r[14] || ''),
        reconcileStatus: String(r[16] || ''),
      });
    }
  }
  return {
    ok: true,
    version: SCRIPT_VERSION,
    email: safeEffectiveEmail_(),
    remainingQuota: safeRemainingQuota_(),
    sheetUrl: ss.getUrl(),
    results: out,
  };
}

// ---------------------------------------------------------------------------
// Durable Fair Multi-Campaign Scheduler + Pause/Cancel-Safe Sender
// ---------------------------------------------------------------------------

function getCampaignQuotaResumeMs_(campData) {
  var raw = campData[24] || campData[20];
  if (!raw) return 0;
  var ms = new Date(raw).getTime();
  return isNaN(ms) ? 0 : ms;
}

function selectNextEligibleItem_(qVals, cMap, nowMs) {
  var chosenIdx = -1;
  var chosenEffectiveAt = Infinity;
  for (var qi = 0; qi < qVals.length; qi++) {
    var qr = qVals[qi];
    if (String(qr[10]) !== 'PENDING') continue;
    var cid = String(qr[1]);
    var camp = cMap[cid];
    if (!camp) continue;
    var cst = String(camp.data[16]);
    var stamp = getCampaignControlStamp_(cid);
    if (stamp === 'PAUSED' || stamp === 'CANCELLED') continue;
    if (cst !== 'SCHEDULED' && cst !== 'RUNNING' && cst !== 'PAUSED_QUOTA') continue;

    // Enforce quotaResumeAfter cooldown strictly for PAUSED_QUOTA campaigns
    var quotaResumeMs = 0;
    if (cst === 'PAUSED_QUOTA') {
      quotaResumeMs = getCampaignQuotaResumeMs_(camp.data);
      if (quotaResumeMs > nowMs) {
        continue;
      }
    }

    var schedMs = new Date(qr[11]).getTime();
    if (isNaN(schedMs)) schedMs = nowMs;
    var cooldownRaw = camp.data[20];
    var campCooldownMs = cooldownRaw ? new Date(cooldownRaw).getTime() : 0;
    if (isNaN(campCooldownMs)) campCooldownMs = 0;
    var effectiveAt = Math.max(schedMs, campCooldownMs, quotaResumeMs);

    if (effectiveAt < chosenEffectiveAt) {
      chosenEffectiveAt = effectiveAt;
      chosenIdx = qi;
    }
  }
  return { idx: chosenIdx, effectiveAt: chosenEffectiveAt };
}

function hasAnyPendingForActiveCampaigns_(qVals, cMap) {
  for (var i = 0; i < qVals.length; i++) {
    if (String(qVals[i][10]) !== 'PENDING') continue;
    var camp = cMap[String(qVals[i][1])];
    if (!camp) continue;
    var st = String(camp.data[16]);
    var stamp = getCampaignControlStamp_(String(qVals[i][1]));
    if (stamp === 'PAUSED' || stamp === 'CANCELLED') continue;
    if (st === 'SCHEDULED' || st === 'RUNNING' || st === 'PAUSED_QUOTA') return true;
  }
  return false;
}

function pauseAllActiveForQuota_(ss, cSheet, cMap, qVals, reason, sourceCampaignId) {
  var retryMin = getQuotaRetryMinutes_();
  var nowMs = Date.now();
  var nowIso = new Date(nowMs).toISOString();
  var resumeAtIso = new Date(nowMs + retryMin * 60 * 1000).toISOString();
  var note = reason + ' Next automatic retry check at ' + resumeAtIso + ' (~' + retryMin + ' min; Gmail resets quotas on a rolling 24h window).';

  var pendingByCamp = {};
  if (Array.isArray(qVals)) {
    for (var qi = 0; qi < qVals.length; qi++) {
      if (String(qVals[qi][10]) === 'PENDING') {
        pendingByCamp[String(qVals[qi][1])] = true;
      }
    }
  }

  Object.keys(cMap).forEach(function (key) {
    var st = String(cMap[key].data[16]);
    var isSource = sourceCampaignId && key === sourceCampaignId;
    var hasPending = !qVals || Boolean(pendingByCamp[key]);
    if ((st === 'SCHEDULED' || st === 'RUNNING') && (isSource || hasPending)) {
      var prevRetries = Number(cMap[key].data[25] || 0);
      var nextRetries = prevRetries + 1;
      cMap[key].data[16] = 'PAUSED_QUOTA';
      cMap[key].data[24] = resumeAtIso;
      cMap[key].data[25] = nextRetries;
      cSheet.getRange(cMap[key].rowIdx, 17).setValue('PAUSED_QUOTA');
      cSheet.getRange(cMap[key].rowIdx, 19).setValue(nowIso);
      // Only update lastError on campaigns that actually transitioned to PAUSED_QUOTA
      cSheet.getRange(cMap[key].rowIdx, 20).setValue(safeTextCell_(note));
      cSheet.getRange(cMap[key].rowIdx, 25).setValue(resumeAtIso);
      cSheet.getRange(cMap[key].rowIdx, 26).setValue(String(nextRetries));
    }
  });
  SpreadsheetApp.flush();
  replaceQueueTriggerAtTimestamp_(nowMs + retryMin * 60 * 1000);
  logActivity_(ss, 'WARN', 'quotaPause', note);
  return { retryMin: retryMin, quotaResumeAfter: resumeAtIso };
}

function processSendQueue() {
  var startMs = Date.now();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(ACTION_LOCK_TIMEOUT_MS)) {
    return { status: 'locked' };
  }

  var prevMeta = getTriggerMeta_();
  var driftSeconds = null;
  if (prevMeta.scheduledForAt) {
    var schedTarget = new Date(prevMeta.scheduledForAt).getTime();
    if (isFinite(schedTarget)) {
      driftSeconds = Math.round((startMs - schedTarget) / 1000);
    }
  }
  setTriggerMeta_({
    scheduledForAt: prevMeta.scheduledForAt || '',
    lastTriggeredAt: new Date(startMs).toISOString(),
    driftSeconds: driftSeconds,
  });

  var ss = getOrCreateSpreadsheet_();
  var sentThisRun = 0;
  var failedThisRun = 0;
  var skippedPausedThisRun = 0;

  try {
    // Reconcile durable pause/cancel intents and recover orphaned CREATING campaigns first
    reconcilePendingControlsInternal_(ss);
    recoverOrphanedCreatingCampaigns_(ss);

    var cSheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
    var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
    if (!cSheet || cSheet.getLastRow() < 2 || !qSheet || qSheet.getLastRow() < 2) {
      deleteQueueTriggers_();
      return { status: 'empty' };
    }

    var qColsRun = Math.min(19, Math.max(17, qSheet.getLastColumn()));
    var qVals = qSheet.getRange(2, 1, qSheet.getLastRow() - 1, qColsRun).getValues();
    promoteStaleSendingRows_(qSheet, qVals);

    var cCols = Math.min(26, Math.max(24, cSheet.getLastColumn()));
    var cVals = cSheet.getRange(2, 1, cSheet.getLastRow() - 1, cCols).getValues();
    var cMap = {};
    for (var ci = 0; ci < cVals.length; ci++) {
      var cid = String(cVals[ci][0]);
      if (cid) {
        while (cVals[ci].length < 26) cVals[ci].push('');
        cMap[cid] = { rowIdx: ci + 2, data: cVals[ci] };
      }
    }

    while (Date.now() - startMs < MAX_RUN_MS) {
      var pick = selectNextEligibleItem_(qVals, cMap, Date.now());
      if (pick.idx === -1) {
        // Avoid triggering quota pauses or creating unnecessary triggers when nothing is eligible
        break;
      }

      var remaining = safeRemainingQuota_();
      if (remaining <= 0) {
        if (!hasAnyPendingForActiveCampaigns_(qVals, cMap)) {
          break;
        }
        var qRes0 = pauseAllActiveForQuota_(ss, cSheet, cMap, qVals, 'Daily Gmail quota reported 0 remaining.', '');
        return {
          status: 'paused_quota',
          retryInMinutes: qRes0.retryMin,
          quotaResumeAfter: qRes0.quotaResumeAfter,
          sent: sentThisRun,
          failed: failedThisRun,
        };
      }

      var item = qVals[pick.idx];
      var itemCid = String(item[1]);
      var itemCamp = cMap[itemCid];
      var delaySec = Math.max(5, Math.min(86400, Number(itemCamp.data[11] || 30)));
      var waitMs = pick.effectiveAt - Date.now();

      if (waitMs > 0) {
        var timeLeft = MAX_RUN_MS - (Date.now() - startMs);
        if (waitMs <= LONG_DELAY_THRESHOLD_SEC * 1000 && waitMs < timeLeft - 15000) {
          Utilities.sleep(waitMs);
        } else {
          replaceQueueTriggerAtTimestamp_(Date.now() + Math.max(60000, waitMs));
          return {
            status: 'scheduled_next',
            waitMs: waitMs,
            sent: sentThisRun,
            failed: failedThisRun,
            driftSeconds: driftSeconds,
          };
        }
      }

      // Live pause/cancel check before claiming SENDING
      reconcilePendingControlsInternal_(ss);
      var qSheetRow = pick.idx + 2;
      var stampNow = getCampaignControlStamp_(itemCid);
      var liveCampStatus = String(cSheet.getRange(itemCamp.rowIdx, 17).getValue() || '');
      var liveQueueStatus = String(qSheet.getRange(qSheetRow, 11).getValue() || '');

      if (
        stampNow === 'PAUSED' ||
        stampNow === 'CANCELLED' ||
        (liveCampStatus !== 'SCHEDULED' && liveCampStatus !== 'RUNNING' && liveCampStatus !== 'PAUSED_QUOTA') ||
        liveQueueStatus !== 'PENDING'
      ) {
        itemCamp.data[16] = stampNow === 'PAUSED' || stampNow === 'CANCELLED' ? stampNow : liveCampStatus;
        item[10] = liveQueueStatus;
        skippedPausedThisRun++;
        continue;
      }

      // Claim row as SENDING + flush BEFORE calling GmailApp.sendEmail()
      var prevAttempts = Number(item[13] || 0);
      var prevCampStatus = liveCampStatus;
      var sendingStartedIso = new Date().toISOString();
      item[10] = 'SENDING';
      item[13] = prevAttempts + 1;
      item[15] = sendingStartedIso;
      qSheet.getRange(qSheetRow, 11).setValue('SENDING');
      qSheet.getRange(qSheetRow, 14).setValue(item[13]);
      qSheet.getRange(qSheetRow, 16).setValue(sendingStartedIso);
      if (liveCampStatus !== 'RUNNING') {
        itemCamp.data[16] = 'RUNNING';
        cSheet.getRange(itemCamp.rowIdx, 17).setValue('RUNNING');
        cSheet.getRange(itemCamp.rowIdx, 20).setValue('');
      }
      SpreadsheetApp.flush();

      // Post-flush final pause/cancel check immediately before GmailApp.sendEmail().
      // Minimizes the race window to the unavoidable submission call itself; once GmailApp.sendEmail()
      // is invoked, Gmail delivery cannot be retracted.
      reconcilePendingControlsInternal_(ss);
      var postStamp = getCampaignControlStamp_(itemCid);
      var postCampStatus = String(cSheet.getRange(itemCamp.rowIdx, 17).getValue() || '');
      var postQueueStatus = String(qSheet.getRange(qSheetRow, 11).getValue() || '');
      if (
        postStamp === 'PAUSED' ||
        postStamp === 'CANCELLED' ||
        postCampStatus === 'PAUSED' ||
        postCampStatus === 'CANCELLED' ||
        postQueueStatus !== 'SENDING'
      ) {
        var revertStatus = (postStamp === 'CANCELLED' || postCampStatus === 'CANCELLED' || postQueueStatus === 'CANCELLED')
          ? 'CANCELLED'
          : 'PENDING';
        item[10] = revertStatus;
        item[13] = prevAttempts;
        item[15] = '';
        qSheet.getRange(qSheetRow, 11, 1, 7).setValues([[revertStatus, item[11], '', prevAttempts, '', '', '']]);
        itemCamp.data[16] = (postStamp === 'PAUSED' || postStamp === 'CANCELLED') ? postStamp : (postCampStatus || prevCampStatus);
        if (postCampStatus !== 'PAUSED' && postCampStatus !== 'CANCELLED' && (postStamp === 'PAUSED' || postStamp === 'CANCELLED')) {
          cSheet.getRange(itemCamp.rowIdx, 17).setValue(postStamp);
        }
        SpreadsheetApp.flush();
        skippedPausedThisRun++;
        continue;
      }

      var recipient = unprotectEmailText_(item[4] || '').trim();
      var subject = stripHeaderControls_(unprotectEmailText_(item[5]), MAX_SUBJECT_LENGTH);
      var body = unprotectEmailText_(item[6]);
      var isHtml = item[7] === true || String(item[7]).toLowerCase() === 'true';
      var senderName = stripHeaderControls_(unprotectEmailText_(item[8]), MAX_SENDER_NAME_LENGTH);
      var replyTo = unprotectEmailText_(item[9] || '').trim();
      var ccList = normalizeEmailList_(unprotectEmailText_(item[17] || ''));
      var bccList = normalizeEmailList_(unprotectEmailText_(item[18] || ''));

      try {
        var opts = {};
        if (senderName) opts.name = senderName;
        if (replyTo && isValidEmail_(replyTo)) opts.replyTo = replyTo;
        if (ccList) opts.cc = ccList;
        if (bccList) opts.bcc = bccList;
        if (isHtml) {
          opts.htmlBody = body;
          var plainFallback = body.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, '');
          GmailApp.sendEmail(recipient, subject, plainFallback, opts);
        } else {
          GmailApp.sendEmail(recipient, subject, body, opts);
        }
        var sentIso = new Date().toISOString();
        var nextEligibleIso = new Date(Date.now() + delaySec * 1000).toISOString();
        itemCamp.data[20] = nextEligibleIso;
        itemCamp.data[24] = '';
        itemCamp.data[25] = 0;
        item[10] = 'SENT';
        item[12] = sentIso;
        item[14] = '';
        qSheet.getRange(qSheetRow, 11, 1, 7).setValues([['SENT', item[11], sentIso, item[13], '', sendingStartedIso, '']]);
        itemCamp.data[14] = Number(itemCamp.data[14] || 0) + 1;
        cSheet.getRange(itemCamp.rowIdx, 15).setValue(itemCamp.data[14]);
        cSheet.getRange(itemCamp.rowIdx, 21).setValue(nextEligibleIso);
        cSheet.getRange(itemCamp.rowIdx, 25).setValue('');
        cSheet.getRange(itemCamp.rowIdx, 26).setValue('0');
        sentThisRun++;
      } catch (sendErr) {
        var rawErrMsg = redactSecretMessage_(String(sendErr && sendErr.message ? sendErr.message : sendErr));
        var currentQuotaRetries = Number(itemCamp.data[25] || 0);
        if (isQuotaError_(sendErr) && currentQuotaRetries < MAX_QUOTA_RETRIES) {
          item[10] = 'PENDING';
          item[14] = rawErrMsg;
          item[15] = '';
          qSheet.getRange(qSheetRow, 11, 1, 7).setValues([['PENDING', item[11], '', item[13], safeTextCell_(rawErrMsg), '', '']]);
          var qResRt = pauseAllActiveForQuota_(
            ss,
            cSheet,
            cMap,
            qVals,
            'Gmail rejected send due to quota/rate limit: ' + rawErrMsg.slice(0, 140),
            itemCid
          );
          return {
            status: 'paused_quota',
            retryInMinutes: qResRt.retryMin,
            quotaResumeAfter: qResRt.quotaResumeAfter,
            sent: sentThisRun,
            failed: failedThisRun,
          };
        }
        var finalErrMsg = isQuotaError_(sendErr)
          ? 'Max quota retry attempts (' + MAX_QUOTA_RETRIES + ') reached: ' + rawErrMsg
          : rawErrMsg;
        var nextErrIso = new Date(Date.now() + delaySec * 1000).toISOString();
        itemCamp.data[20] = nextErrIso;
        item[10] = 'FAILED';
        item[14] = finalErrMsg;
        qSheet.getRange(qSheetRow, 11, 1, 7).setValues([['FAILED', item[11], '', item[13], safeTextCell_(finalErrMsg), sendingStartedIso, '']]);
        itemCamp.data[15] = Number(itemCamp.data[15] || 0) + 1;
        cSheet.getRange(itemCamp.rowIdx, 16).setValue(itemCamp.data[15]);
        cSheet.getRange(itemCamp.rowIdx, 20).setValue(safeTextCell_(finalErrMsg));
        cSheet.getRange(itemCamp.rowIdx, 21).setValue(nextErrIso);
        failedThisRun++;
        logActivity_(ss, 'ERROR', 'sendEmail', recipient + ' — ' + finalErrMsg);
      }

      cSheet.getRange(itemCamp.rowIdx, 19).setValue(new Date().toISOString());
      SpreadsheetApp.flush();
    }

    updateCompletedCampaigns_(cSheet, cMap, qVals);
    var nextScheduled = scheduleNextTrigger_(ss);
    logActivity_(
      ss,
      'INFO',
      'processSendQueue',
      'Run finished — sent: ' + sentThisRun + ', failed: ' + failedThisRun + ', halted: ' + skippedPausedThisRun + ', next: ' + nextScheduled + (driftSeconds !== null ? ' (drift ' + driftSeconds + 's)' : '')
    );
    return { status: nextScheduled, sent: sentThisRun, failed: failedThisRun, driftSeconds: driftSeconds };
  } finally {
    lock.releaseLock();
  }
}

function updateCompletedCampaigns_(cSheet, cMap, qVals) {
  var openByCamp = {};
  for (var i = 0; i < qVals.length; i++) {
    var st = String(qVals[i][10]);
    if (st === 'PENDING' || st === 'SENDING') {
      openByCamp[String(qVals[i][1])] = (openByCamp[String(qVals[i][1])] || 0) + 1;
    }
  }
  Object.keys(cMap).forEach(function (cid) {
    var camp = cMap[cid];
    var status = String(camp.data[16]);
    if ((status === 'SCHEDULED' || status === 'RUNNING' || status === 'PAUSED_QUOTA') && !openByCamp[cid]) {
      camp.data[16] = 'COMPLETED';
      cSheet.getRange(camp.rowIdx, 17).setValue('COMPLETED');
      cSheet.getRange(camp.rowIdx, 19).setValue(new Date().toISOString());
      setCampaignControlStamp_(cid, 'COMPLETED');
    }
  });
  SpreadsheetApp.flush();
}

function scheduleNextTrigger_(ss) {
  var cSheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
  var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
  if (!cSheet || cSheet.getLastRow() < 2 || !qSheet || qSheet.getLastRow() < 2) {
    deleteQueueTriggers_();
    return 'none';
  }
  var cCols = Math.min(26, Math.max(20, cSheet.getLastColumn()));
  var cVals = cSheet.getRange(2, 1, cSheet.getLastRow() - 1, cCols).getValues();
  var activeSet = {};
  var cooldownByCamp = {};
  var quotaResumeByCamp = {};
  var anyQuotaPaused = false;
  var anyNonQuotaActive = false;

  for (var ci = 0; ci < cVals.length; ci++) {
    var cid = String(cVals[ci][0]);
    var st = String(cVals[ci][16]);
    var stamp = getCampaignControlStamp_(cid);
    if (stamp === 'PAUSED' || stamp === 'CANCELLED') continue;
    var cdRaw = cVals[ci][20];
    var cdMs = cdRaw ? new Date(cdRaw).getTime() : 0;
    if (isFinite(cdMs)) cooldownByCamp[cid] = cdMs;
    if (st === 'SCHEDULED' || st === 'RUNNING') {
      activeSet[cid] = true;
      anyNonQuotaActive = true;
    } else if (st === 'PAUSED_QUOTA') {
      anyQuotaPaused = true;
      activeSet[cid] = true;
      var qrRaw = cVals[ci][24] || cVals[ci][20];
      var qrMs = qrRaw ? new Date(qrRaw).getTime() : 0;
      if (isFinite(qrMs)) quotaResumeByCamp[cid] = qrMs;
    }
  }

  var qVals = qSheet.getRange(2, 1, qSheet.getLastRow() - 1, 12).getValues();
  var earliest = Infinity;
  var nowMs = Date.now();
  for (var qi = 0; qi < qVals.length; qi++) {
    var qCid = String(qVals[qi][1]);
    if (String(qVals[qi][10]) === 'PENDING' && activeSet[qCid]) {
      var ts = new Date(qVals[qi][11]).getTime();
      if (isNaN(ts)) ts = nowMs;
      var effectiveAt = Math.max(ts, Number(cooldownByCamp[qCid] || 0), Number(quotaResumeByCamp[qCid] || 0));
      if (effectiveAt < earliest) earliest = effectiveAt;
    }
  }
  if (!isFinite(earliest)) {
    deleteQueueTriggers_();
    return 'completed';
  }
  if (anyQuotaPaused && !anyNonQuotaActive && earliest > nowMs) {
    var qTargetMs = Math.max(nowMs + 60000, earliest);
    replaceQueueTriggerAtTimestamp_(qTargetMs);
    return 'paused_quota';
  }
  var targetMs = Math.max(nowMs + 60000, earliest);
  replaceQueueTriggerAtTimestamp_(targetMs);
  return 'scheduled_in_' + Math.round((targetMs - nowMs) / 1000) + 's';
}

/**
 * Create-before-delete trigger replacement.
 * Existing triggers are preserved until the replacement trigger is successfully created,
 * preventing transient Google service failures from leaving the queue with zero triggers.
 */
function replaceQueueTriggerAtTimestamp_(targetMs) {
  var oldTriggers = [];
  try {
    var all = ScriptApp.getProjectTriggers();
    for (var i = 0; i < all.length; i++) {
      if (all[i].getHandlerFunction() === TRIGGER_HANDLER) {
        oldTriggers.push(all[i]);
      }
    }
  } catch (_) {}

  var now = Date.now();
  var safeTarget = Math.max(now + 60000, targetMs);
  var delayMs = safeTarget - now;
  var created = false;
  var lastErr = null;

  for (var attempt = 0; attempt < 2 && !created; attempt++) {
    try {
      if (delayMs > 60 * 60 * 1000) {
        ScriptApp.newTrigger(TRIGGER_HANDLER)
          .timeBased()
          .at(new Date(safeTarget))
          .create();
      } else {
        ScriptApp.newTrigger(TRIGGER_HANDLER)
          .timeBased()
          .after(Math.round(delayMs))
          .create();
      }
      created = true;
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        try { Utilities.sleep(250); } catch (_) {}
      }
    }
  }

  if (!created) {
    try {
      logActivity_(
        getOrCreateSpreadsheet_(),
        'ERROR',
        'replaceTrigger',
        'Failed to create replacement trigger (existing ' + oldTriggers.length + ' trigger(s) preserved): ' + redactSecretMessage_(String(lastErr && lastErr.message ? lastErr.message : lastErr))
      );
    } catch (_) {}
    return { ok: false, preservedTriggers: oldTriggers.length, error: String(lastErr && lastErr.message ? lastErr.message : lastErr) };
  }

  // Delete old triggers only after replacement succeeded
  for (var d = 0; d < oldTriggers.length; d++) {
    try {
      ScriptApp.deleteTrigger(oldTriggers[d]);
    } catch (_) {}
  }

  setTriggerMeta_({
    scheduledForAt: new Date(safeTarget).toISOString(),
    lastTriggeredAt: getTriggerMeta_().lastTriggeredAt || '',
    driftSeconds: getTriggerMeta_().driftSeconds,
  });
  return { ok: true, scheduledForAt: new Date(safeTarget).toISOString(), replacedCount: oldTriggers.length };
}

function deleteQueueTriggers_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === TRIGGER_HANDLER) {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
}

function countQueueTriggers_() {
  var triggers = ScriptApp.getProjectTriggers();
  var count = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === TRIGGER_HANDLER) {
      count++;
    }
  }
  return count;
}

/**
 * Manual/opt-in archival helper for historical SendQueue rows.
 * Only moves terminal rows (CANCELLED/FAILED) older than retentionDays for completed/cancelled/failed
 * campaigns. Never touches SENT (preserves duplicate protection), PENDING, SENDING, or UNKNOWN_VERIFY.
 */
function archiveOldQueueRows_(ss, retentionDays) {
  return withScriptLock_(ACTION_LOCK_TIMEOUT_MS, function () {
    var days = Math.max(30, Number(retentionDays) || 90);
    var cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
    var cSheet = ss.getSheetByName(SHEET_NAMES.CAMPAIGNS);
    var qSheet = ss.getSheetByName(SHEET_NAMES.QUEUE);
    if (!cSheet || !qSheet || qSheet.getLastRow() < 2) {
      return { ok: true, archived: 0 };
    }
    var activeCamps = {};
    if (cSheet.getLastRow() >= 2) {
      var cVals = cSheet.getRange(2, 1, cSheet.getLastRow() - 1, 17).getValues();
      for (var c = 0; c < cVals.length; c++) {
        var st = String(cVals[c][16]);
        if (st === 'CREATING' || st === 'SCHEDULED' || st === 'RUNNING' || st === 'PAUSED' || st === 'PAUSED_QUOTA') {
          activeCamps[String(cVals[c][0])] = true;
        }
      }
    }
    var qColsArch = Math.min(19, Math.max(17, qSheet.getLastColumn()));
    var qVals = qSheet.getRange(2, 1, qSheet.getLastRow() - 1, qColsArch).getValues();
    var keep = [];
    var toArchive = [];
    for (var i = 0; i < qVals.length; i++) {
      var row = qVals[i];
      while (row.length < 19) row.push('');
      var cid = String(row[1]);
      var qst = String(row[10]);
      var tsRaw = row[12] || row[11];
      var tsMs = tsRaw ? new Date(tsRaw).getTime() : 0;
      if (!activeCamps[cid] && (qst === 'CANCELLED' || qst === 'FAILED') && tsMs && tsMs < cutoffMs) {
        toArchive.push(row);
      } else {
        keep.push(row);
      }
    }
    if (toArchive.length === 0) {
      return { ok: true, archived: 0 };
    }
    var archiveSheet = ensureSheetWithHeaders_(ss, SHEET_NAMES.ARCHIVE, [
      'queueId', 'campaignId', 'pipelineId', 'rowId', 'recipient',
      'subject', 'body', 'isHtml', 'senderName', 'replyTo',
      'status', 'scheduledAt', 'sentAt', 'attempts', 'error', 'sendingStartedAt',
      'reconcileStatus', 'cc', 'bcc'
    ]);
    writeMatrixChunked_(archiveSheet, archiveSheet.getLastRow() + 1, 1, toArchive, true);
    qSheet.clearContents();
    var hRange = qSheet.getRange(1, 1, 1, 19);
    hRange.setNumberFormat('@');
    hRange.setValues([[
      'queueId', 'campaignId', 'pipelineId', 'rowId', 'recipient',
      'subject', 'body', 'isHtml', 'senderName', 'replyTo',
      'status', 'scheduledAt', 'sentAt', 'attempts', 'error', 'sendingStartedAt',
      'reconcileStatus', 'cc', 'bcc'
    ]]);
    qSheet.setFrozenRows(1);
    writeMatrixChunked_(qSheet, 2, 1, keep, true);
    SpreadsheetApp.flush();
    return { ok: true, archived: toArchive.length };
  });
}
