import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  buildSignedAppsScriptEnvelope,
  classifyAppsScriptError,
  createGmailAccountStore,
  GMAIL_SYNC_BUNDLE_VERSION,
  redactSensitiveText,
  validateAppsScriptToken,
  validateAppsScriptUrl,
} from '../server/gmailSync.ts';

const VALID_TOKEN = 'test_secret_token_32bytes_abcdef123456';
const VALID_RO_TOKEN = 'readonly_secret_token_32bytes_xyz78901';
const VALID_URL = 'https://script.google.com/macros/s/AKfycbxTestDeployment123456/exec';
const VALID_WS_URL = 'https://script.google.com/a/macros/example.com/macros/s/AKfycbxWorkspaceDeploy123/exec';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ---------------------------------------------------------------------------
// 1. Server Account Store & Validation Tests (server/gmailSync.ts)
// ---------------------------------------------------------------------------

test('validateAppsScriptUrl accepts valid /exec URLs and rejects unsafe or editor URLs', () => {
  assert.equal(validateAppsScriptUrl(VALID_URL), VALID_URL);
  assert.equal(validateAppsScriptUrl(`  ${VALID_WS_URL}  `), VALID_WS_URL);

  const badUrls = [
    '',
    'http://script.google.com/macros/s/AKfycbxTestDeployment123456/exec',
    'https://evil.example.com/macros/s/AKfycbxTestDeployment123456/exec',
    'https://script.google.com/home/projects/abc123/edit',
    'https://script.google.com/macros/s/AKfycbxTestDeployment123456/dev',
    'https://script.google.com/macros/s/short/exec',
    `${VALID_URL}?foo=bar`,
    `${VALID_URL}#hash`,
    'https://user:pass@script.google.com/macros/s/AKfycbxTestDeployment123456/exec',
    'https://script.google.com:8443/macros/s/AKfycbxTestDeployment123456/exec',
  ];
  for (const bad of badUrls) {
    assert.throws(() => validateAppsScriptUrl(bad), `Expected rejection for: ${bad}`);
  }
});

test('validateAppsScriptToken enforces length and rejects whitespace', () => {
  assert.equal(validateAppsScriptToken(VALID_TOKEN), VALID_TOKEN);
  assert.throws(() => validateAppsScriptToken('short'));
  assert.throws(() => validateAppsScriptToken('has space in token 12345678901234'));
  assert.throws(() => validateAppsScriptToken(''));
});

test('redactSensitiveText removes tokens and long hex strings', () => {
  const hex = 'a'.repeat(64);
  const redacted = redactSensitiveText(`Error token=${VALID_TOKEN} sig=${hex}`, [VALID_TOKEN]);
  assert.equal(redacted.includes(VALID_TOKEN), false);
  assert.equal(redacted.includes(hex), false);
  assert.equal(redacted.includes('[REDACTED]'), true);
});

test('buildSignedAppsScriptEnvelope produces verifiable HMAC-SHA256 signature', () => {
  const env = buildSignedAppsScriptEnvelope(
    VALID_TOKEN,
    'scheduleCampaign',
    { name: 'Test' },
    { clientRequestId: 'req_123' }
  );
  const decodedPayload = JSON.parse(env.payloadJson) as Record<string, unknown>;
  assert.equal(decodedPayload.clientRequestId, 'req_123');
  assert.match(env.ts, /^\d{13}$/);
  assert.ok(env.nonce.length >= 24);
  const bodyHash = crypto.createHash('sha256').update(env.payloadJson, 'utf8').digest('hex');
  const expectedSig = crypto
    .createHmac('sha256', VALID_TOKEN)
    .update(`${env.action}\n${env.ts}\n${env.nonce}\n${bodyHash}`, 'utf8')
    .digest('hex');
  assert.equal(env.sig, expectedSig);
});

test('classifyAppsScriptError categorizes auth, deployment, and network errors', () => {
  assert.equal(
    classifyAppsScriptError(new Error('Invalid signature'), { token: VALID_TOKEN }).status,
    'Authentication failed'
  );
  assert.equal(
    classifyAppsScriptError(new Error('Account mismatch: wrong email'), { rawCode: 'ACCOUNT_MISMATCH' }).status,
    'Deployment error'
  );
  assert.equal(
    classifyAppsScriptError(new Error('Request timed out'), { rawCode: 'TIMEOUT' }).status,
    'Network error'
  );
});

test('createGmailAccountStore encrypts tokens at rest and supports safe import/merge/export', () => {
  const tmp = makeTempDir('ledgerops-gmail-store-');
  const prevKey = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  process.env.INTEGRATIONS_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  try {
    const store = createGmailAccountStore(tmp);
    const created = store.createOrUpdate({
      email: 'Sales1@Gmail.com',
      url: VALID_URL,
      token: VALID_TOKEN,
      group: 'Team A',
      profile: 'Profile 1',
    });
    assert.equal(created.created, true);
    assert.equal(created.record.email, 'sales1@gmail.com');
    assert.equal(created.record.status, 'Not verified');
    assert.equal(created.record.hasToken, true);
    assert.equal(JSON.stringify(created.record).includes(VALID_TOKEN), false);

    // Raw file on disk must NOT contain plaintext SECRET_TOKEN
    const diskText = fs.readFileSync(store.filePath, 'utf8');
    assert.equal(diskText.includes(VALID_TOKEN), false);

    // Verification success marks Connected + reliable quota
    const verified = store.recordVerificationSuccess(created.record.id, {
      verifiedEmail: 'sales1@gmail.com',
      remainingQuota: 95,
      activeTriggers: 1,
      sheetUrl: 'https://docs.google.com/spreadsheets/d/abc',
      scriptVersion: '2.1',
    });
    assert.equal(verified?.status, 'Connected');
    assert.equal(verified?.lastQuota, 95);
    assert.equal(verified?.lastQuotaIsReliable, true);

    // Changing URL invalidates verification status
    const edited = store.updateMeta(created.record.id, { url: VALID_WS_URL });
    assert.equal(edited.status, 'Not verified');
    assert.equal(edited.lastQuotaIsReliable, false);

    // Disable sets Disabled
    const disabled = store.updateMeta(created.record.id, { enabled: false });
    assert.equal(disabled.status, 'Disabled');

    // Import skip never overwrites existing account
    const skipRes = store.importAccounts(
      [
        {
          email: 'sales1@gmail.com',
          url: VALID_URL,
          token: 'another_token_value_32bytes_1234567890',
          group: 'Overwritten',
        },
        {
          email: 'sales2@gmail.com',
          url: VALID_URL,
          token: VALID_TOKEN,
          group: 'Team B',
        },
      ],
      'skip'
    );
    assert.equal(skipRes.added, 1);
    assert.equal(skipRes.skipped, 1);
    assert.equal(store.getByEmail('sales1@gmail.com')?.url, VALID_WS_URL);
    assert.equal(store.getByEmail('sales1@gmail.com')?.group, 'Team A');

    // Merge updates metadata only without overwriting URL/token
    const mergeRes = store.importAccounts(
      [
        {
          email: 'sales1@gmail.com',
          url: VALID_URL,
          token: 'ignored_token_value_32bytes_1234567890',
          group: 'Merged Group',
        },
      ],
      'merge'
    );
    assert.equal(mergeRes.updated, 1);
    assert.equal(store.getByEmail('sales1@gmail.com')?.group, 'Merged Group');
    assert.equal(store.getByEmail('sales1@gmail.com')?.url, VALID_WS_URL);
    assert.equal(store.getWithSecret(created.record.id)?.token, VALID_TOKEN);

    // Sync Bundle v2.1 exports expected format
    const bundle = store.exportSyncBundle([created.record.id]);
    assert.equal(bundle.format, 'ledgerops-gmail-sync-bundle');
    assert.equal(bundle.version, GMAIL_SYNC_BUNDLE_VERSION);
    assert.equal(bundle.containsSecrets, true);
    assert.equal(bundle.accounts.length, 1);
    assert.equal(bundle.accounts[0].token, VALID_TOKEN);

    // Reload from disk preserves encrypted records
    const reloaded = createGmailAccountStore(tmp);
    assert.equal(reloaded.list().length, 2);
    assert.equal(reloaded.getWithSecret(created.record.id)?.token, VALID_TOKEN);
  } finally {
    if (prevKey === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = prevKey;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. Google Apps Script v2.1 Tests (Code.gs inside Node VM with mocks)
// ---------------------------------------------------------------------------

interface MockMessage {
  from?: string;
  to: string;
  subject: string;
  date: Date;
}

class MockSheet {
  name: string;
  rows: unknown[][] = [];
  constructor(name: string) {
    this.name = name;
  }
  getLastRow() {
    return this.rows.length;
  }
  getLastColumn() {
    return this.rows.reduce((m, r) => Math.max(m, r.length), 0);
  }
  appendRow(row: unknown[]) {
    this.rows.push(row.slice());
  }
  setFrozenRows() {}
  clearContents() {
    this.rows = [];
  }
  deleteRow(rowIdx: number) {
    this.rows.splice(rowIdx - 1, 1);
  }
  deleteRows(startRow: number, numRows: number) {
    this.rows.splice(startRow - 1, numRows);
  }
  getRange(row: number, col: number, numRows = 1, numCols = 1) {
    const sheet = this;
    const ensureCell = (r: number, c: number) => {
      while (sheet.rows.length <= r) sheet.rows.push([]);
      while (sheet.rows[r].length <= c) sheet.rows[r].push('');
    };
    return {
      setNumberFormat() {
        return this;
      },
      getValue() {
        return sheet.rows[row - 1]?.[col - 1] ?? '';
      },
      setValue(val: unknown) {
        ensureCell(row - 1, col - 1);
        sheet.rows[row - 1][col - 1] = val;
      },
      getValues() {
        const out: unknown[][] = [];
        for (let r = 0; r < numRows; r++) {
          const src = sheet.rows[row - 1 + r] || [];
          const slice: unknown[] = [];
          for (let c = 0; c < numCols; c++) {
            slice.push(src[col - 1 + c] ?? '');
          }
          out.push(slice);
        }
        return out;
      },
      setValues(vals: unknown[][]) {
        for (let r = 0; r < vals.length; r++) {
          for (let c = 0; c < vals[r].length; c++) {
            ensureCell(row - 1 + r, col - 1 + c);
            sheet.rows[row - 1 + r][col - 1 + c] = vals[r][c];
          }
        }
      },
    };
  }
}

class MockSpreadsheet {
  id = 'mock-sheet-id';
  sheets: MockSheet[] = [new MockSheet('Sheet1')];
  getId() {
    return this.id;
  }
  getName() {
    return 'LedgerOps Mailer — test@gmail.com';
  }
  getUrl() {
    return 'https://docs.google.com/spreadsheets/d/mock-sheet-id';
  }
  getSheetByName(name: string) {
    return this.sheets.find((s) => s.name === name) || null;
  }
  insertSheet(name: string) {
    const s = new MockSheet(name);
    this.sheets.push(s);
    return s;
  }
  getSheets() {
    return this.sheets;
  }
  deleteSheet(sheet: MockSheet) {
    this.sheets = this.sheets.filter((s) => s !== sheet);
  }
}

function createGasHarness(opts?: {
  remainingQuota?: number;
  readOnlyToken?: string;
  lockAlwaysFails?: boolean;
  sentMessages?: MockMessage[];
  sendError?: Error | null;
  onFlush?: () => void;
  onSetValues?: (sheetName: string, row: number, col: number, vals: unknown[][]) => void;
  onTriggerCreate?: () => void;
  searchOverride?: (query: string, start: number, max: number) => Array<{ getMessages: () => Array<{ getFrom: () => string; getTo: () => string; getSubject: () => string; getDate: () => Date }> }>;
}) {
  const code = fs.readFileSync(
    path.resolve('integrations/gmail-apps-script/Code.gs'),
    'utf8'
  );
  const propsMap = new Map<string, string>([['SECRET_TOKEN', VALID_TOKEN]]);
  if (opts?.readOnlyToken) {
    propsMap.set('READ_ONLY_TOKEN', opts.readOnlyToken);
  }
  const cacheMap = new Map<string, string>();
  const ss = new MockSpreadsheet();
  const sentEmails: Array<{ to: string; subject: string; body: string; opts: Record<string, unknown> }> = [];
  const triggers: Array<{ id: number; getHandlerFunction: () => string }> = [];
  let nextTriggerId = 1;
  let remainingQuota = opts?.remainingQuota ?? 100;
  let lockAlwaysFails = Boolean(opts?.lockAlwaysFails);
  let sendError: Error | null = opts?.sendError ?? null;
  let onFlush = opts?.onFlush;
  let onSetValues = opts?.onSetValues;
  let onTriggerCreate = opts?.onTriggerCreate;
  let searchOverride = opts?.searchOverride;
  const sentMessages: MockMessage[] = opts?.sentMessages ?? [];

  const origInsertSheet = ss.insertSheet.bind(ss);
  const wrapSheet = (sheet: MockSheet) => {
    const origGetRange = sheet.getRange.bind(sheet);
    sheet.getRange = (row: number, col: number, numRows = 1, numCols = 1) => {
      const range = origGetRange(row, col, numRows, numCols);
      const origSetValues = range.setValues.bind(range);
      range.setValues = (vals: unknown[][]) => {
        if (onSetValues) onSetValues(sheet.name, row, col, vals);
        origSetValues(vals);
      };
      return range;
    };
    return sheet;
  };
  ss.sheets.forEach(wrapSheet);
  ss.insertSheet = (name: string) => wrapSheet(origInsertSheet(name));

  const sandbox: Record<string, unknown> = {
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    isNaN,
    isFinite,
    parseInt,
    parseFloat,
    Logger: { log() {} },
    Session: {
      getEffectiveUser: () => ({ getEmail: () => 'sender@gmail.com' }),
      getScriptTimeZone: () => 'UTC',
    },
    MailApp: {
      getRemainingDailyQuota: () => remainingQuota,
    },
    GmailApp: {
      sendEmail(to: string, subject: string, body: string, options?: Record<string, unknown>) {
        if (sendError) throw sendError;
        sentEmails.push({ to, subject, body, opts: options || {} });
      },
      search(query: string, start: number, max: number) {
        if (searchOverride) return searchOverride(query, start, max);
        if (sentMessages.length === 0) return [];
        if (start > 0) return [];
        return [
          {
            getMessages: () =>
              sentMessages.map((m) => ({
                getFrom: () => m.from ?? 'sender@gmail.com',
                getTo: () => m.to,
                getSubject: () => m.subject,
                getDate: () => m.date,
              })),
          },
        ];
      },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => (propsMap.has(k) ? propsMap.get(k)! : null),
        setProperty: (k: string, v: string) => {
          propsMap.set(k, String(v));
        },
        deleteProperty: (k: string) => {
          propsMap.delete(k);
        },
        getKeys: () => Array.from(propsMap.keys()),
        getProperties: () => Object.fromEntries(propsMap.entries()),
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k: string) => cacheMap.get(k) ?? null,
        put: (k: string, v: string) => {
          cacheMap.set(k, String(v));
        },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => !lockAlwaysFails,
        releaseLock: () => {},
      }),
    },
    SpreadsheetApp: {
      openById: () => ss,
      create: () => ss,
      flush: () => {
        if (onFlush) onFlush();
      },
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t: { id: number; getHandlerFunction: () => string }) => {
        const idx = triggers.indexOf(t);
        if (idx >= 0) triggers.splice(idx, 1);
      },
      newTrigger: (fn: string) => ({
        timeBased: () => ({
          at: () => ({
            create: () => {
              if (onTriggerCreate) onTriggerCreate();
              triggers.push({ id: nextTriggerId++, getHandlerFunction: () => fn });
            },
          }),
          after: () => ({
            create: () => {
              if (onTriggerCreate) onTriggerCreate();
              triggers.push({ id: nextTriggerId++, getHandlerFunction: () => fn });
            },
          }),
        }),
      }),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      sleep: () => {},
      formatDate: (d: Date) => d.toISOString().slice(0, 10),
      computeDigest: (_alg: string, input: string) =>
        Array.from(crypto.createHash('sha256').update(input, 'utf8').digest()),
      computeHmacSha256Signature: (msg: string, secret: string) =>
        Array.from(crypto.createHmac('sha256', secret).update(msg, 'utf8').digest()),
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text: string) => ({
        setMimeType() {
          return { getContent: () => text };
        },
      }),
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'Code.gs' });

  const invoke = (
    action: string,
    payload: Record<string, unknown> = {},
    token = VALID_TOKEN,
    overrides?: { ts?: string; nonce?: string; sig?: string }
  ) => {
    const env = buildSignedAppsScriptEnvelope(token, action, payload);
    const body = {
      action,
      ts: overrides?.ts ?? env.ts,
      nonce: overrides?.nonce ?? env.nonce,
      payloadJson: env.payloadJson,
      sig: overrides?.sig ?? env.sig,
    };
    const res = (sandbox.doPost as (e: unknown) => { getContent: () => string })({
      postData: { contents: JSON.stringify(body) },
    });
    return JSON.parse(res.getContent()) as Record<string, unknown>;
  };

  return {
    sandbox,
    ss,
    propsMap,
    cacheMap,
    sentEmails,
    sentMessages,
    triggers,
    invoke,
    setQuota: (q: number) => {
      remainingQuota = q;
    },
    setLockFails: (v: boolean) => {
      lockAlwaysFails = v;
    },
    setSendError: (e: Error | null) => {
      sendError = e;
    },
    setOnFlush: (fn: (() => void) | undefined) => {
      onFlush = fn;
    },
    setOnSetValues: (fn: ((sheetName: string, row: number, col: number, vals: unknown[][]) => void) | undefined) => {
      onSetValues = fn;
    },
    setOnTriggerCreate: (fn: (() => void) | undefined) => {
      onTriggerCreate = fn;
    },
    setSearchOverride: (fn: typeof searchOverride) => {
      searchOverride = fn;
    },
  };
}

test('Code.gs disables doGet, enforces HMAC, replay protection, clock skew, scopes, and lockout', () => {
  const gas = createGasHarness({ readOnlyToken: VALID_RO_TOKEN });

  // doGet disabled
  const getOut = JSON.parse(
    (gas.sandbox.doGet as () => { getContent: () => string })().getContent()
  ) as Record<string, unknown>;
  assert.equal(getOut.ok, false);
  assert.equal(getOut.code, 'GET_DISABLED');

  // Signed ping succeeds
  const ping = gas.invoke('ping');
  assert.equal(ping.ok, true);
  assert.equal(ping.version, '2.1.1');
  assert.equal(ping.email, 'sender@gmail.com');

  // Replay rejected
  const env = buildSignedAppsScriptEnvelope(VALID_TOKEN, 'ping', {});
  const first = gas.invoke('ping', {}, VALID_TOKEN, { ts: env.ts, nonce: env.nonce, sig: env.sig });
  const replay = gas.invoke('ping', {}, VALID_TOKEN, { ts: env.ts, nonce: env.nonce, sig: env.sig });
  assert.equal(first.ok, true);
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'REPLAY_DETECTED');

  // Expired timestamp rejected
  const oldTs = String(Date.now() - 10 * 60 * 1000);
  const expiredEnv = buildSignedAppsScriptEnvelope(VALID_TOKEN, 'ping', {});
  const expired = gas.invoke('ping', {}, VALID_TOKEN, {
    ts: oldTs,
    nonce: expiredEnv.nonce,
    sig: expiredEnv.sig,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'TIMESTAMP_EXPIRED');

  // READ_ONLY_TOKEN allowed for ping, blocked for mutating action
  assert.equal(gas.invoke('ping', {}, VALID_RO_TOKEN).ok, true);
  const deniedMut = gas.invoke('deletePipeline', { pipelineId: 'p1' }, VALID_RO_TOKEN);
  assert.equal(deniedMut.ok, false);
  assert.equal(deniedMut.code, 'INVALID_SIGNATURE');

  // Lockout triggers after 10 failures
  for (let i = 0; i < 10; i++) {
    gas.invoke('ping', {}, VALID_TOKEN, { sig: '0'.repeat(64) });
  }
  const locked = gas.invoke('ping');
  assert.equal(locked.ok, false);
  assert.equal(locked.code, 'RATE_LIMITED');
});

test('Code.gs validates inputs, deduplicates clientRequestId, and blocks cross-campaign duplicates', () => {
  const gas = createGasHarness();
  const baseRows = [
    { id: 'r1', cells: { Email: 'alice@example.com', 'First Name': 'Alice' } },
    { id: 'r2', cells: { Email: 'bob@example.com', 'First Name': 'Bob' } },
  ];

  // Reject bad delaySeconds, bad replyTo, missing emailColumn
  assert.equal(
    gas.invoke('scheduleCampaign', {
      pipelineId: 'p1',
      emailColumn: 'Email',
      subjectTemplate: 'Hi',
      bodyTemplate: 'Body',
      delaySeconds: 1,
      rows: baseRows,
    }).code,
    'VALIDATION_ERROR'
  );
  assert.equal(
    gas.invoke('scheduleCampaign', {
      pipelineId: 'p1',
      emailColumn: 'Email',
      subjectTemplate: 'Hi',
      bodyTemplate: 'Body',
      replyTo: 'not-an-email',
      rows: baseRows,
    }).code,
    'VALIDATION_ERROR'
  );
  assert.equal(
    gas.invoke('scheduleCampaign', {
      pipelineId: 'p1',
      emailColumn: 'MissingCol',
      subjectTemplate: 'Hi',
      bodyTemplate: 'Body',
      rows: baseRows,
    }).code,
    'VALIDATION_ERROR'
  );

  // Schedule with idempotency key + normalized token + unresolved var warning + CR/LF stripping
  const reqPayload = {
    clientRequestId: 'req_idemp_001',
    name: 'Launch\r\nInjected',
    pipelineId: 'p1',
    emailColumn: 'Email',
    subjectTemplate: 'Hello {{first_name}}\r\nBcc: evil@x.com',
    bodyTemplate: 'Hi {{first_name}} {{missing_var}}',
    delaySeconds: 30,
    maxEmails: 50,
    startAt: new Date(Date.now() + 60_000).toISOString(),
    rows: baseRows,
  };
  const created = gas.invoke('scheduleCampaign', reqPayload);
  assert.equal(created.ok, true);
  assert.equal(created.queued, 2);
  assert.deepEqual(created.unresolvedVariables, ['missing_var']);

  // Retrying same clientRequestId returns deduplicated cached response
  const retry = gas.invoke('scheduleCampaign', reqPayload);
  assert.equal(retry.ok, true);
  assert.equal(retry.deduplicated, true);
  assert.equal(retry.campaignId, created.campaignId);

  // Cross-campaign duplicate guard blocks already PENDING recipients
  const dupBlocked = gas.invoke('scheduleCampaign', {
    ...reqPayload,
    clientRequestId: 'req_idemp_002',
  });
  assert.equal(dupBlocked.ok, false);
  assert.equal(dupBlocked.code, 'NO_ELIGIBLE_RECIPIENTS');

  // Explicit override allows resending duplicates
  const override = gas.invoke('scheduleCampaign', {
    ...reqPayload,
    clientRequestId: 'req_idemp_003',
    allowResendDuplicates: true,
  });
  assert.equal(override.ok, true);
  assert.equal(override.queued, 2);
});

test('Code.gs pause/cancel lock timeout returns pendingSync intent and reconciles before send', () => {
  const gas = createGasHarness();
  const created = gas.invoke('scheduleCampaign', {
    pipelineId: 'p1',
    emailColumn: 'Email',
    subjectTemplate: 'Hello',
    bodyTemplate: 'World',
    delaySeconds: 10,
    startAt: new Date(Date.now() - 1000).toISOString(),
    rows: [{ id: 'r1', cells: { Email: 'alice@example.com' } }],
  });
  const cmpId = String(created.campaignId);

  // Simulate ScriptLock held by worker when cancel is requested
  gas.setLockFails(true);
  const cancelRes = gas.invoke('cancelCampaign', { campaignId: cmpId });
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.code, 'LOCK_TIMEOUT_QUEUED_INTENT');
  assert.equal(cancelRes.pendingSync, true);

  // Once lock releases and worker runs, durable pendingControl halts & cancels before sending
  gas.setLockFails(false);
  (gas.sandbox.processSendQueue as () => Record<string, unknown>)();
  assert.equal(gas.sentEmails.length, 0);
  const list = gas.invoke('listCampaigns') as { campaigns: Array<{ id: string; status: string }> };
  assert.equal(list.campaigns.find((c) => c.id === cmpId)?.status, 'CANCELLED');
});

test('Code.gs promotes stale SENDING to UNKNOWN_VERIFY and reconciles Sent Mail exactly', () => {
  const now = new Date();
  const staleIso = new Date(now.getTime() - 20 * 60 * 1000).toISOString();
  const gas = createGasHarness({
    sentMessages: [
      { to: 'Alice <alice@example.com>', subject: 'Re: Follow Up', date: new Date(now.getTime() - 19 * 60 * 1000) },
      { to: 'bob@example.com', subject: 'Follow Up', date: new Date(now.getTime() - 19 * 60 * 1000) },
      { to: 'bob@example.com', subject: 'Follow Up', date: new Date(now.getTime() - 18 * 60 * 1000) },
    ],
  });

  const created = gas.invoke('scheduleCampaign', {
    pipelineId: 'p1',
    emailColumn: 'Email',
    subjectTemplate: 'Follow Up',
    bodyTemplate: 'Checking in',
    rows: [
      { id: 'r1', cells: { Email: 'alice@example.com' } },
      { id: 'r2', cells: { Email: 'bob@example.com' } },
      { id: 'r3', cells: { Email: 'carol@example.com' } },
    ],
  });
  const cmpId = String(created.campaignId);

  // Simulate all 3 rows crashed while SENDING 20 min ago
  const qSheet = gas.ss.getSheetByName('SendQueue')!;
  for (let r = 1; r <= 3; r++) {
    qSheet.rows[r][10] = 'SENDING';
    qSheet.rows[r][15] = staleIso;
  }

  const recon = gas.invoke('reconcileUnknown', { campaignId: cmpId });
  assert.equal(recon.ok, true);
  assert.equal(recon.confirmedSent, 1); // alice
  assert.equal(recon.ambiguous, 1); // bob
  assert.equal(recon.notFound, 1); // carol

  const logs = gas.invoke('getCampaignLogs', { campaignId: cmpId }) as {
    items: Array<{ recipient: string; status: string; reconcileStatus: string }>;
  };
  const byRec = Object.fromEntries(logs.items.map((x) => [x.recipient, x]));
  assert.equal(byRec['alice@example.com'].status, 'SENT');
  assert.equal(byRec['alice@example.com'].reconcileStatus, 'CONFIRMED_SENT');
  assert.equal(byRec['bob@example.com'].status, 'UNKNOWN_VERIFY');
  assert.equal(byRec['bob@example.com'].reconcileStatus, 'AMBIGUOUS');
  assert.equal(byRec['carol@example.com'].status, 'UNKNOWN_VERIFY');
  assert.equal(byRec['carol@example.com'].reconcileStatus, 'NOT_FOUND');
});

test('Code.gs pauses cleanly on runtime Gmail quota error without losing queue items', () => {
  const gas = createGasHarness({
    sendError: new Error('Service invoked too many times for one day: email.'),
  });
  const created = gas.invoke('scheduleCampaign', {
    pipelineId: 'p1',
    emailColumn: 'Email',
    subjectTemplate: 'Hello',
    bodyTemplate: 'Body',
    startAt: new Date(Date.now() - 1000).toISOString(),
    rows: [{ id: 'r1', cells: { Email: 'alice@example.com' } }],
  });
  const cmpId = String(created.campaignId);
  gas.propsMap.set('QUOTA_RETRY_MINUTES', '45');

  const runRes = (gas.sandbox.processSendQueue as () => Record<string, unknown>)();
  assert.equal(runRes.status, 'paused_quota');
  assert.equal(runRes.retryInMinutes, 45);

  const logs = gas.invoke('getCampaignLogs', { campaignId: cmpId }) as {
    items: Array<{ status: string }>;
  };
  assert.equal(logs.items[0].status, 'PENDING');
  const camps = gas.invoke('listCampaigns') as { campaigns: Array<{ id: string; status: string }> };
  assert.equal(camps.campaigns.find((c) => c.id === cmpId)?.status, 'PAUSED_QUOTA');
});

test('Code.gs fair scheduler, formula neutralization, unprotectEmailText_, HTML escaping & pipeline guards', () => {
  const gas = createGasHarness();

  // Formula neutralization + HTML escaping + unprotectEmailText_
  const safeTextCell = gas.sandbox.safeTextCell_ as (v: unknown) => string;
  const unprotect = gas.sandbox.unprotectEmailText_ as (v: unknown) => string;
  const applyVars = gas.sandbox.applyVariables_ as (
    tpl: string,
    row: Record<string, string>,
    opts: { htmlEscape: boolean }
  ) => { text: string; unresolved: string[] };

  assert.equal(safeTextCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(safeTextCell('  +123'), "'  +123");
  assert.equal(safeTextCell('-1+1'), "'-1+1");
  assert.equal(safeTextCell('@cmd'), "'@cmd");
  assert.equal(safeTextCell('\t=foo'), "'\t=foo");
  assert.equal(unprotect("'=SUM(A1:A2)"), '=SUM(A1:A2)');

  const htmlRes = applyVars('<b>{{First Name}}</b>', { first_name: '<script>alert(1)</script>' }, { htmlEscape: true });
  assert.equal(htmlRes.text, '<b>&lt;script&gt;alert(1)&lt;/script&gt;</b>');

  // Outgoing email body starting with '=' is formula-safe in Sheet AND delivered intact via GmailApp
  gas.invoke('scheduleCampaign', {
    pipelineId: 'p_formula',
    emailColumn: 'Email',
    subjectTemplate: 'Hello',
    bodyTemplate: '=ExactRawBody',
    startAt: new Date(Date.now() - 1000).toISOString(),
    rows: [{ id: 'f1', cells: { Email: 'test@example.com' } }],
  });
  const qSheet = gas.ss.getSheetByName('SendQueue')!;
  assert.equal(qSheet.rows[1][6], "'=ExactRawBody");
  (gas.sandbox.processSendQueue as () => void)();
  assert.equal(gas.sentEmails[0].body, '=ExactRawBody');

  // Fair multi-campaign scheduling: Campaign A has nextEligibleAt far in future; Campaign B runs first
  const cmpA = gas.invoke('scheduleCampaign', {
    pipelineId: 'p_fair_a',
    emailColumn: 'Email',
    subjectTemplate: 'Camp A',
    bodyTemplate: 'A',
    delaySeconds: 3600,
    startAt: new Date(Date.now() + 3600_000).toISOString(),
    rows: [{ id: 'a1', cells: { Email: 'a@example.com' } }],
  });
  const cmpB = gas.invoke('scheduleCampaign', {
    pipelineId: 'p_fair_b',
    emailColumn: 'Email',
    subjectTemplate: 'Camp B',
    bodyTemplate: 'B',
    delaySeconds: 10,
    startAt: new Date(Date.now() - 1000).toISOString(),
    rows: [{ id: 'b1', cells: { Email: 'b@example.com' } }],
  });
  assert.equal(cmpA.ok, true);
  assert.equal(cmpB.ok, true);
  const pick = (gas.sandbox.selectNextEligibleItem_ as (
    q: unknown[][],
    c: Record<string, { rowIdx: number; data: unknown[] }>,
    now: number
  ) => { idx: number })(
    qSheet.rows.slice(1),
    Object.fromEntries(
      gas.ss
        .getSheetByName('Campaigns')!
        .rows.slice(1)
        .map((row, i) => [String(row[0]), { rowIdx: i + 2, data: row }])
    ),
    Date.now()
  );
  assert.equal(qSheet.rows[pick.idx + 1][4], 'b@example.com');

  // _rowId-aware upsertPipeline append stats
  const up1 = gas.invoke('upsertPipeline', {
    pipelineId: 'leads',
    name: 'Leads',
    headers: ['Email', 'Name'],
    mode: 'replace',
    rows: [
      { id: 'r1', cells: { Email: '1@ex.com', Name: 'One' } },
      { id: 'r2', cells: { Email: '2@ex.com', Name: 'Two' } },
    ],
  }) as { syncStats: { inserted: number; updated: number; skipped: number; deleted: number } };
  assert.deepEqual(up1.syncStats, { inserted: 2, updated: 0, skipped: 0, deleted: 0 });

  const up2 = gas.invoke('upsertPipeline', {
    pipelineId: 'leads',
    name: 'Leads',
    headers: ['Email', 'Name'],
    mode: 'append',
    rows: [
      { id: 'r1', cells: { Email: '1@ex.com', Name: 'One' } }, // unchanged -> skip
      { id: 'r2', cells: { Email: '2@ex.com', Name: 'Two Updated' } }, // changed -> update
      { id: 'r3', cells: { Email: '3@ex.com', Name: 'Three' } }, // new -> insert
    ],
  }) as { syncStats: { inserted: number; updated: number; skipped: number; deleted: number } };
  assert.deepEqual(up2.syncStats, { inserted: 1, updated: 1, skipped: 1, deleted: 0 });

  // Active-campaign delete guard
  const blockedDelete = gas.invoke('deletePipeline', { pipelineId: 'p_fair_b' });
  assert.equal(blockedDelete.ok, false);
  assert.equal(blockedDelete.code, 'PIPELINE_HAS_ACTIVE_CAMPAIGNS');
  const forcedDelete = gas.invoke('deletePipeline', { pipelineId: 'p_fair_b', force: true });
  assert.equal(forcedDelete.ok, true);
});

// ---------------------------------------------------------------------------
// 3. Chrome Extension v2.1 Tests (content.js detection & dashboard.js helpers)
// ---------------------------------------------------------------------------

test('content.js detects single authoritative account, flags ambiguity, and ignores title/body emails', () => {
  const src = fs.readFileSync(
    path.resolve('integrations/gmail-chrome-extension/content.js'),
    'utf8'
  );
  // Extract detectGmailAccountContext & extractUniqueEmails cleanly via VM
  const start = src.indexOf('const EMAIL_REGEX =');
  const end = src.indexOf('function getAccountIndexFromUrl()');
  assert.ok(start !== -1 && end !== -1);
  const snippet = src.slice(start, end);

  const runDetect = (selectorMap: Record<string, Array<{ attrs: Record<string, string> }>>) => {
    const ctx = {
      URL,
      chrome: {
        runtime: {
          getURL: (p: string) => `chrome-extension://test-id/${p}`,
        },
      },
      document: {
        title: 'Inbox - fake-title@example.com',
        querySelectorAll: (sel: string) =>
          (selectorMap[sel] || []).map((el) => ({
            getAttribute: (name: string) => el.attrs[name] || null,
          })),
      },
    };
    vm.createContext(ctx);
    return vm.runInContext(`${snippet}\ndetectGmailAccountContext();`, ctx) as {
      email: string;
      ambiguous: boolean;
      source: string;
      candidates: string[];
    };
  };

  // Single authoritative Google Account aria-label
  const single = runDetect({
    'a[aria-label^="Google Account:"]': [
      { attrs: { 'aria-label': 'Google Account: Sales User (sales1@gmail.com)' } },
    ],
  });
  assert.equal(single.email, 'sales1@gmail.com');
  assert.equal(single.ambiguous, false);
  assert.equal(single.source, 'google_account_button');

  // Multiple conflicting addresses -> ambiguous (never silently guesses)
  const multi = runDetect({
    'a[aria-label^="Google Account:"]': [
      { attrs: { 'aria-label': 'Google Account: User A (a@gmail.com)' } },
      { attrs: { 'aria-label': 'Google Account: User B (b@gmail.com)' } },
    ],
  });
  assert.equal(multi.email, '');
  assert.equal(multi.ambiguous, true);
  assert.equal(multi.candidates.length, 2);

  // Only title has email -> NOT detected (flagged ambiguous)
  const none = runDetect({});
  assert.equal(none.email, '');
  assert.equal(none.ambiguous, true);
  assert.equal(none.source, 'not_found');
});

test('dashboard.js zonedDateTimeToUtc and clearAccountContext behave accurately', () => {
  const src = fs.readFileSync(
    path.resolve('integrations/gmail-chrome-extension/dashboard.js'),
    'utf8'
  );
  const tzStart = src.indexOf('function zonedDateTimeToUtc(');
  const tzEnd = src.indexOf('function parseCsv(');
  assert.ok(tzStart !== -1 && tzEnd !== -1);
  const tzCode = src.slice(tzStart, tzEnd);

  const tzCtx = { Date, Intl, Number, isNaN };
  vm.createContext(tzCtx);
  const utc = vm.runInContext(
    `${tzCode}\n({
      utc: zonedDateTimeToUtc('2026-07-01', '12:00', 'UTC').toISOString(),
      ny: zonedDateTimeToUtc('2026-07-01', '12:00', 'America/New_York').toISOString(),
      ist: zonedDateTimeToUtc('2026-07-01', '17:30', 'Asia/Kolkata').toISOString()
    });`,
    tzCtx
  ) as { utc: string; ny: string; ist: string };

  assert.equal(utc.utc, '2026-07-01T12:00:00.000Z');
  assert.equal(utc.ny, '2026-07-01T16:00:00.000Z'); // EDT = UTC-4
  assert.equal(utc.ist, '2026-07-01T12:00:00.000Z'); // IST = UTC+5:30

  // Verify clearAccountContext resets previous account data and bumps contextEpoch
  const clearStart = src.indexOf('function clearAccountContext(');
  const clearEnd = src.indexOf('\nfunction ', clearStart + 10);
  assert.ok(clearStart !== -1 && clearEnd !== -1);
  const clearCode = src.slice(clearStart, clearEnd);

  const elements = new Map<
    string,
    {
      innerHTML: string;
      textContent: string;
      value: string;
      srcdoc: string;
      style: { width: string };
      removeAttribute: () => void;
      classList: { add: () => void; remove: () => void };
    }
  >();
  const getEl = (id: string) => {
    if (!elements.has(id)) {
      elements.set(id, {
        innerHTML: 'stale',
        textContent: 'stale',
        value: 'stale',
        srcdoc: 'stale',
        style: { width: '50%' },
        removeAttribute() {},
        classList: { add() {}, remove() {} },
      });
    }
    return elements.get(id)!;
  };
  const state = {
    contextEpoch: 1,
    activeEmail: 'old@gmail.com',
    ambiguousDetection: false,
    snapshot: { pipelines: [{ id: 'old' }] },
    pipelineData: { id: 'old' },
    selectedPipelineId: 'old',
    previewIndex: 3,
    pendingScheduleRequestId: 'req_old',
  };
  const resetCtx = {
    state,
    $: getEl,
    setBanner() {},
    closeConfirmModal() {},
    restoreDraftForActiveAccount() {},
    renderAccountSelector() {},
    renderOverview() {},
    renderPipelinesList() {},
    renderSpreadsheet() {},
    renderCampaigns() {},
    populateComposeSelectors() {},
    document: { querySelectorAll: () => [] },
    clearTimeout() {},
  };
  vm.createContext(resetCtx);
  vm.runInContext(`${clearCode}\nclearAccountContext('new@gmail.com', false);`, resetCtx);

  assert.equal(state.contextEpoch, 2);
  assert.equal(state.activeEmail, 'new@gmail.com');
  assert.equal(state.snapshot, null);
  assert.equal(state.pipelineData, null);
  assert.equal(state.selectedPipelineId, '');
  assert.equal(state.pendingScheduleRequestId, '');
});

// ---------------------------------------------------------------------------
// 4. v2.1.1 Regression Test Suite (P0 / P1 / P2 + ZIP Compatibility)
// ---------------------------------------------------------------------------

test('v2.1.1 durable nonce replay survives cache eviction, fails closed on lock timeout, and does not trigger auth lockout', () => {
  const gas = createGasHarness();
  const env = buildSignedAppsScriptEnvelope(VALID_TOKEN, 'ping', {});
  assert.equal(gas.invoke('ping', {}, VALID_TOKEN, { ts: env.ts, nonce: env.nonce, sig: env.sig }).ok, true);

  // Evict CacheService completely — durable Nonces tab must still reject replay!
  gas.cacheMap.clear();
  for (let i = 0; i < 12; i++) {
    const replay = gas.invoke('ping', {}, VALID_TOKEN, { ts: env.ts, nonce: env.nonce, sig: env.sig });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'REPLAY_DETECTED');
  }
  // Validly signed replays MUST NOT increment auth_fail_count or lock out the account
  assert.equal(gas.invoke('ping').ok, true);
  assert.equal(Number(gas.cacheMap.get('auth_fail_count') || 0), 0);

  // Lock timeout fails closed for reads AND non-control mutating actions (no unlocked cache fallback)
  gas.setLockFails(true);
  const busyPing = gas.invoke('ping');
  assert.equal(busyPing.ok, false);
  assert.equal(busyPing.code, 'LOCK_TIMEOUT');
  const busySched = gas.invoke('scheduleCampaign', {
    pipelineId: 'p1',
    emailColumn: 'Email',
    subjectTemplate: 'Hi',
    bodyTemplate: 'Body',
    rows: [{ id: 'r1', cells: { Email: 'a@example.com' } }],
  });
  assert.equal(busySched.ok, false);
  assert.equal(busySched.code, 'LOCK_TIMEOUT');
});

test('v2.1.1 auth failure counter triggers lockout only on invalid auth attempts', () => {
  const gas = createGasHarness();
  for (let i = 0; i < 10; i++) {
    const bad = gas.invoke('ping', {}, VALID_TOKEN, { sig: 'f'.repeat(64) });
    assert.equal(bad.code, 'INVALID_SIGNATURE');
  }
  const locked = gas.invoke('ping');
  assert.equal(locked.ok, false);
  assert.equal(locked.code, 'RATE_LIMITED');
});

test('v2.1.1 clientRequestId binds payload hash, handles corrupt JSON, stale IN_PROGRESS, and pruned Requests fallback', () => {
  const gas = createGasHarness();
  const payloadA = {
    clientRequestId: 'req_hash_001',
    name: 'Camp A',
    pipelineId: 'p1',
    emailColumn: 'Email',
    subjectTemplate: 'Hello',
    bodyTemplate: 'Body A',
    startAt: new Date(Date.now() + 60_000).toISOString(),
    rows: [{ id: 'r1', cells: { Email: 'alice@example.com' } }],
  };
  const created = gas.invoke('scheduleCampaign', payloadA);
  assert.equal(created.ok, true);

  // Same ID + same payload -> deduplicated
  const sameRetry = gas.invoke('scheduleCampaign', payloadA);
  assert.equal(sameRetry.ok, true);
  assert.equal(sameRetry.deduplicated, true);
  assert.equal(sameRetry.campaignId, created.campaignId);

  // Same ID + different payload -> REQUEST_ID_CONFLICT
  const conflict = gas.invoke('scheduleCampaign', {
    ...payloadA,
    bodyTemplate: 'DIFFERENT BODY',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'REQUEST_ID_CONFLICT');

  // Corrupt responseJson -> recovers from Campaigns col 24 instead of creating duplicate
  const rSheet = gas.ss.getSheetByName('Requests')!;
  rSheet.rows[1][3] = '{broken_json';
  const recovered = gas.invoke('scheduleCampaign', payloadA);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.deduplicated, true);
  assert.equal(recovered.recoveredFromCampaign, true);
  assert.equal(recovered.campaignId, created.campaignId);

  // Prune Requests row entirely -> Campaigns col 24 still prevents duplicate campaign!
  rSheet.deleteRow(2);
  const prunedFallback = gas.invoke('scheduleCampaign', payloadA);
  assert.equal(prunedFallback.ok, true);
  assert.equal(prunedFallback.deduplicated, true);
  assert.equal(prunedFallback.campaignId, created.campaignId);

  // Fresh IN_PROGRESS blocks; stale IN_PROGRESS with no campaign allows recovery
  rSheet.appendRow([
    'req_inprog_fresh',
    'scheduleCampaign',
    'IN_PROGRESS',
    '',
    new Date().toISOString(),
    new Date().toISOString(),
    '',
  ]);
  const freshBlocked = gas.invoke('scheduleCampaign', {
    ...payloadA,
    clientRequestId: 'req_inprog_fresh',
    rows: [{ id: 'r2', cells: { Email: 'bob@example.com' } }],
  });
  assert.equal(freshBlocked.ok, false);
  assert.equal(freshBlocked.code, 'REQUEST_IN_PROGRESS');

  const staleIso = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  rSheet.appendRow([
    'req_inprog_stale',
    'scheduleCampaign',
    'IN_PROGRESS',
    '',
    staleIso,
    staleIso,
    '',
  ]);
  const staleOk = gas.invoke('scheduleCampaign', {
    ...payloadA,
    clientRequestId: 'req_inprog_stale',
    rows: [{ id: 'r3', cells: { Email: 'carol@example.com' } }],
  });
  assert.equal(staleOk.ok, true);
  assert.equal(staleOk.queued, 1);
});

test('v2.1.1 partial queue write failure cancels partial rows so FAILED_CREATE never blocks retries', () => {
  const gas = createGasHarness();
  const rows = Array.from({ length: 600 }, (_, i) => ({
    id: `r_${i}`,
    cells: { Email: `user${i}@example.com` },
  }));

  let chunkCalls = 0;
  gas.setOnSetValues((sheetName, _row, _col, vals) => {
    if (sheetName === 'SendQueue' && vals.length >= 100) {
      chunkCalls++;
      if (chunkCalls === 2) {
        throw new Error('Simulated crash after first chunk');
      }
    }
  });

  const failed = gas.invoke('scheduleCampaign', {
    clientRequestId: 'req_partial_01',
    pipelineId: 'p_partial',
    emailColumn: 'Email',
    subjectTemplate: 'Hello',
    bodyTemplate: 'World',
    maxEmails: 600,
    startAt: new Date(Date.now() - 1000).toISOString(),
    rows,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'PARTIAL_CREATE_FAILED');

  // Verify partial rows were cancelled (0 PENDING rows stranded!)
  const qSheet = gas.ss.getSheetByName('SendQueue')!;
  const pendingCount = qSheet.rows.slice(1).filter((r) => r[10] === 'PENDING').length;
  const cancelledCount = qSheet.rows.slice(1).filter((r) => r[10] === 'CANCELLED').length;
  assert.equal(pendingCount, 0);
  assert.equal(cancelledCount, 500);

  // Campaign marked FAILED_CREATE
  const camps = gas.invoke('listCampaigns') as { campaigns: Array<{ id: string; status: string }> };
  assert.equal(camps.campaigns.find((c) => c.id === failed.campaignId)?.status, 'FAILED_CREATE');

  // Retrying with a new request ID succeeds without NO_ELIGIBLE_RECIPIENTS
  gas.setOnSetValues(undefined);
  const retry = gas.invoke('scheduleCampaign', {
    clientRequestId: 'req_partial_02',
    pipelineId: 'p_partial',
    emailColumn: 'Email',
    subjectTemplate: 'Hello',
    bodyTemplate: 'World',
    maxEmails: 600,
    startAt: new Date(Date.now() - 1000).toISOString(),
    rows,
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.queued, 600);
});

test('v2.1.1 orphaned CREATING campaign is recovered automatically before sending', () => {
  const gas = createGasHarness();
  gas.invoke('ping');
  const staleIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const cSheet = gas.ss.getSheetByName('Campaigns')!;
  const qSheet = gas.ss.getSheetByName('SendQueue')!;
  cSheet.appendRow([
    'cmp_orphan_1', 'Orphan', 'p_orp', 'P Orphan', 'Email',
    'Sub', 'Body', false, '', '',
    staleIso, '30', '10', '1', '0',
    '0', 'CREATING', staleIso, staleIso, '',
    staleIso, 'UTC', '', 'req_orphan_1', '', '0',
  ]);
  qSheet.appendRow([
    'q_orphan_1', 'cmp_orphan_1', 'p_orp', 'r1', 'orphan@example.com',
    'Sub', 'Body', false, '', '',
    'PENDING', staleIso, '', '0', '', '', '',
  ]);

  (gas.sandbox.processSendQueue as () => Record<string, unknown>)();
  assert.equal(gas.sentEmails.length, 0);
  assert.equal(cSheet.rows[1][16], 'FAILED_CREATE');
  assert.equal(qSheet.rows[1][10], 'CANCELLED');
});

test('v2.1.1 upsertPipeline append preserves omitted custom columns, normalizes Dates, and enforces ScriptLock', () => {
  const gas = createGasHarness();
  gas.invoke('upsertPipeline', {
    pipelineId: 'crm',
    name: 'CRM',
    headers: ['Email', 'Name', 'CustomNote', 'Updated'],
    mode: 'replace',
    rows: [
      {
        id: 'r1',
        cells: { Email: 'a@example.com', Name: 'Alice', CustomNote: 'VIP Lead', Updated: '2026-07-01' },
      },
    ],
  });

  // Simulate Google Sheets coercing cell into a Date object
  const tab = gas.ss.getSheetByName('P_crm')!;
  tab.rows[1][4] = new Date('2026-07-01T00:00:00.000Z');

  // Append omitting CustomNote: must preserve 'VIP Lead' and treat Date === '2026-07-01' as unchanged (skipped)
  const appendSame = gas.invoke('upsertPipeline', {
    pipelineId: 'crm',
    name: 'CRM',
    headers: ['Email', 'Name', 'Updated'],
    mode: 'append',
    rows: [
      { id: 'r1', cells: { Email: 'a@example.com', Name: 'Alice', Updated: '2026-07-01' } },
    ],
  }) as { syncStats: { inserted: number; updated: number; skipped: number; deleted: number } };
  assert.deepEqual(appendSame.syncStats, { inserted: 0, updated: 0, skipped: 1, deleted: 0 });
  assert.equal(tab.rows[1][3], 'VIP Lead');

  // Append updating Name while omitting CustomNote -> updates row while preserving 'VIP Lead'
  const appendUpd = gas.invoke('upsertPipeline', {
    pipelineId: 'crm',
    name: 'CRM',
    headers: ['Email', 'Name'],
    mode: 'append',
    rows: [
      { id: 'r1', cells: { Email: 'a@example.com', Name: 'Alice Smith' } },
    ],
  }) as { syncStats: { inserted: number; updated: number; skipped: number; deleted: number } };
  assert.deepEqual(appendUpd.syncStats, { inserted: 0, updated: 1, skipped: 0, deleted: 0 });
  assert.equal(tab.rows[1][2], 'Alice Smith');
  assert.equal(tab.rows[1][3], 'VIP Lead');

  // ScriptLock prevents concurrent pipeline mutations
  gas.setLockFails(true);
  for (const [act, p] of [
    ['upsertPipeline', { pipelineId: 'crm', name: 'CRM', headers: ['Email'], rows: [] }],
    ['updatePipelineRow', { pipelineId: 'crm', rowId: 'r1', cells: { Name: 'X' } }],
    ['addPipelineRow', { pipelineId: 'crm', cells: { Email: 'b@ex.com' } }],
    ['deletePipelineRow', { pipelineId: 'crm', rowId: 'r1' }],
    ['deletePipeline', { pipelineId: 'crm', force: true }],
  ] as const) {
    assert.equal(gas.invoke(act, p as Record<string, unknown>).code, 'LOCK_TIMEOUT');
  }
});

test('v2.1.1 per-campaign pendingControl keys prevent overwrite across campaigns and CANCELLED beats PAUSED', () => {
  const gas = createGasHarness();
  const c1 = gas.invoke('scheduleCampaign', {
    pipelineId: 'p1',
    emailColumn: 'Email',
    subjectTemplate: 'C1',
    bodyTemplate: 'B1',
    rows: [{ id: 'r1', cells: { Email: 'one@example.com' } }],
  });
  const c2 = gas.invoke('scheduleCampaign', {
    pipelineId: 'p2',
    emailColumn: 'Email',
    subjectTemplate: 'C2',
    bodyTemplate: 'B2',
    rows: [{ id: 'r2', cells: { Email: 'two@example.com' } }],
  });
  const id1 = String(c1.campaignId);
  const id2 = String(c2.campaignId);

  gas.setLockFails(true);
  assert.equal(gas.invoke('pauseCampaign', { campaignId: id1 }).code, 'LOCK_TIMEOUT_QUEUED_INTENT');
  assert.equal(gas.invoke('cancelCampaign', { campaignId: id2 }).code, 'LOCK_TIMEOUT_QUEUED_INTENT');
  // Attempting to downgrade id2 from CANCELLED to PAUSED must not overwrite CANCELLED
  assert.equal(gas.invoke('pauseCampaign', { campaignId: id2 }).code, 'LOCK_TIMEOUT_QUEUED_INTENT');

  assert.equal(JSON.parse(gas.propsMap.get(`PENDING_CTRL_${id1}`)!).action, 'PAUSED');
  assert.equal(JSON.parse(gas.propsMap.get(`PENDING_CTRL_${id2}`)!).action, 'CANCELLED');

  gas.setLockFails(false);
  (gas.sandbox.processSendQueue as () => Record<string, unknown>)();
  const list = gas.invoke('listCampaigns') as { campaigns: Array<{ id: string; status: string }> };
  assert.equal(list.campaigns.find((c) => c.id === id1)?.status, 'PAUSED');
  assert.equal(list.campaigns.find((c) => c.id === id2)?.status, 'CANCELLED');
  assert.equal(gas.sentEmails.length, 0);
});

test('v2.1.1 post-flush pause check blocks GmailApp.sendEmail right after SpreadsheetApp.flush()', () => {
  const gas = createGasHarness();
  const created = gas.invoke('scheduleCampaign', {
    pipelineId: 'p_race',
    emailColumn: 'Email',
    subjectTemplate: 'Race Test',
    bodyTemplate: 'Should not send',
    startAt: new Date(Date.now() - 1000).toISOString(),
    rows: [{ id: 'r1', cells: { Email: 'race@example.com' } }],
  });
  const cmpId = String(created.campaignId);

  // Inject a durable PAUSED intent on the flush immediately following SENDING claim
  let injected = false;
  gas.setOnFlush(() => {
    const qSheet = gas.ss.getSheetByName('SendQueue')!;
    if (!injected && qSheet.rows[1]?.[10] === 'SENDING') {
      injected = true;
      (gas.sandbox.savePendingControl_ as (cid: string, act: string) => void)(cmpId, 'PAUSED');
    }
  });

  (gas.sandbox.processSendQueue as () => Record<string, unknown>)();
  assert.equal(injected, true);
  assert.equal(gas.sentEmails.length, 0);
  const logs = gas.invoke('getCampaignLogs', { campaignId: cmpId }) as {
    items: Array<{ status: string; attempts: number }>;
  };
  assert.equal(logs.items[0].status, 'PENDING');
  assert.equal(logs.items[0].attempts, 0);
});

test('v2.1.1 quota cooldown, narrow error classification, zero-quota idle check, and retry cap work properly', () => {
  const gas = createGasHarness();
  const isQuotaError = gas.sandbox.isQuotaError_ as (e: Error) => boolean;
  assert.equal(isQuotaError(new Error('Service invoked too many times for one day: email.')), true);
  assert.equal(isQuotaError(new Error('Attachment size limit exceeded')), false);
  assert.equal(isQuotaError(new Error('Invalid email address: foo')), false);
  assert.equal(isQuotaError(new Error('Recipient address rejected')), false);

  // Zero quota when there are NO pending eligible campaigns does not create triggers
  gas.setQuota(0);
  const idleRes = (gas.sandbox.processSendQueue as () => Record<string, unknown>)();
  assert.equal(idleRes.status, 'empty');
  assert.equal(gas.triggers.length, 0);

  // Schedule campaign and trigger genuine quota error -> sets quotaResumeAfter cooldown
  gas.setQuota(10);
  const created = gas.invoke('scheduleCampaign', {
    pipelineId: 'p_q',
    emailColumn: 'Email',
    subjectTemplate: 'Hi',
    bodyTemplate: 'Body',
    startAt: new Date(Date.now() - 1000).toISOString(),
    rows: [{ id: 'r1', cells: { Email: 'q@example.com' } }],
  });
  const cmpId = String(created.campaignId);
  gas.propsMap.set('QUOTA_RETRY_MINUTES', '45');
  gas.setSendError(new Error('Service invoked too many times for one day: email.'));
  const qPaused = (gas.sandbox.processSendQueue as () => Record<string, unknown>)();
  assert.equal(qPaused.status, 'paused_quota');
  assert.ok(String(qPaused.quotaResumeAfter || '').length > 0);

  // Before cooldown expires, campaign is NOT eligible to send (even if sendError cleared)
  gas.setSendError(null);
  (gas.sandbox.processSendQueue as () => Record<string, unknown>)();
  assert.equal(gas.sentEmails.length, 0);

  // Permanent error marks FAILED immediately instead of pausing for quota
  const cSheet = gas.ss.getSheetByName('Campaigns')!;
  cSheet.rows[1][16] = 'SCHEDULED';
  cSheet.rows[1][24] = '';
  gas.setSendError(new Error('Attachment size limit exceeded'));
  (gas.sandbox.processSendQueue as () => Record<string, unknown>)();
  const logsAfterPerm = gas.invoke('getCampaignLogs', { campaignId: cmpId }) as {
    items: Array<{ status: string; error: string }>;
  };
  assert.equal(logsAfterPerm.items[0].status, 'FAILED');
  assert.ok(logsAfterPerm.items[0].error.includes('Attachment size limit'));
});

test('v2.1.1 trigger replacement creates new trigger before deleting old triggers and preserves old on failure', () => {
  const gas = createGasHarness();
  gas.triggers.push({ id: 99, getHandlerFunction: () => 'processSendQueue' });

  // Fail replacement creation -> existing trigger MUST remain intact
  gas.setOnTriggerCreate(() => {
    throw new Error('Transient Google trigger error');
  });
  const failRes = (gas.sandbox.replaceQueueTriggerAtTimestamp_ as (ms: number) => { ok: boolean; preservedTriggers: number })(
    Date.now() + 120_000
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.preservedTriggers, 1);
  assert.equal(gas.triggers.length, 1);
  assert.equal(gas.triggers[0].id, 99);

  // When creation succeeds -> old trigger replaced with new one
  gas.setOnTriggerCreate(undefined);
  const okRes = (gas.sandbox.replaceQueueTriggerAtTimestamp_ as (ms: number) => { ok: boolean })(
    Date.now() + 120_000
  );
  assert.equal(okRes.ok, true);
  assert.equal(gas.triggers.length, 1);
  assert.notEqual(gas.triggers[0].id, 99);
});

test('v2.1.1 symmetric formula protection preserves apostrophes, timezone, +/- emails, replyTo, and pipeline headers', () => {
  const gas = createGasHarness();
  const safeText = gas.sandbox.safeTextCell_ as (v: unknown) => string;
  const unprotect = gas.sandbox.unprotectEmailText_ as (v: unknown) => string;

  // Intentional leading apostrophes before formula chars round-trip losslessly
  assert.equal(safeText("'=foo"), "''=foo");
  assert.equal(unprotect(safeText("'=foo")), "'=foo");
  assert.equal(unprotect(safeText("''=foo")), "''=foo");
  assert.equal(safeText("'hello"), "'hello");
  assert.equal(unprotect(safeText("'hello")), "'hello");
  assert.equal(unprotect(safeText('+alias@example.com')), '+alias@example.com');
  assert.equal(unprotect(safeText('-user@example.com')), '-user@example.com');

  // Formula-prefix timezone is protected in Campaigns sheet
  gas.invoke('scheduleCampaign', {
    pipelineId: 'p_tz',
    emailColumn: 'Email',
    subjectTemplate: 'TZ Test',
    bodyTemplate: 'Hello',
    timezone: '=HYPERLINK("http://evil")',
    replyTo: '+reply@example.com',
    startAt: new Date(Date.now() - 1000).toISOString(),
    rows: [{ id: 't1', cells: { Email: '+alias@example.com' } }],
  });
  const cSheet = gas.ss.getSheetByName('Campaigns')!;
  assert.equal(cSheet.rows[1][21], '\'=HYPERLINK("http://evil")');
  const qSheet = gas.ss.getSheetByName('SendQueue')!;
  assert.equal(qSheet.rows[1][4], "'+alias@example.com");
  assert.equal(qSheet.rows[1][9], "'+reply@example.com");

  // Duplicate guard normalizes formula-protected +alias@example.com
  const dup = gas.invoke('scheduleCampaign', {
    pipelineId: 'p_tz',
    emailColumn: 'Email',
    subjectTemplate: 'Dup',
    bodyTemplate: 'Hello',
    rows: [{ id: 't2', cells: { Email: '+alias@example.com' } }],
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'NO_ELIGIBLE_RECIPIENTS');

  // Delivered email unprotects recipient and replyTo cleanly
  (gas.sandbox.processSendQueue as () => void)();
  assert.equal(gas.sentEmails.length, 1);
  assert.equal(gas.sentEmails[0].to, '+alias@example.com');
  assert.equal(gas.sentEmails[0].opts.replyTo, '+reply@example.com');

  // Pipeline header round-trip on append produces no duplicate columns
  gas.invoke('upsertPipeline', {
    pipelineId: 'p_hdr',
    name: 'Headers',
    headers: ['Email', '=Calc', '+Plus'],
    mode: 'replace',
    rows: [{ id: 'h1', cells: { Email: 'a@ex.com', '=Calc': '1', '+Plus': '2' } }],
  });
  gas.invoke('upsertPipeline', {
    pipelineId: 'p_hdr',
    name: 'Headers',
    headers: ['Email', '=Calc', '+Plus'],
    mode: 'append',
    rows: [{ id: 'h2', cells: { Email: 'b@ex.com', '=Calc': '3', '+Plus': '4' } }],
  });
  const got = gas.invoke('getPipeline', { pipelineId: 'p_hdr' }) as {
    pipeline: { headers: string[]; rows: Array<{ id: string; cells: Record<string, string> }> };
  };
  assert.deepEqual(got.pipeline.headers, ['Email', '=Calc', '+Plus']);
  assert.equal(got.pipeline.rows[0].cells['=Calc'], '1');
});

test('v2.1.1 Sent Mail reconciliation strips repeated prefixes, enforces sender/window, and marks ceiling hits AMBIGUOUS', () => {
  const now = new Date();
  const staleIso = new Date(now.getTime() - 15 * 60 * 1000).toISOString();
  const gas = createGasHarness({
    sentMessages: [
      { from: 'other@gmail.com', to: 'a@example.com', subject: 'Follow Up', date: new Date(now.getTime() - 14 * 60 * 1000) },
      { from: 'sender@gmail.com', to: 'a@example.com', subject: 'Re: Fwd: FW: Re: Follow Up', date: new Date(now.getTime() - 13 * 60 * 1000) },
      { from: 'sender@gmail.com', to: 'b@example.com', subject: 'Follow Up', date: new Date(now.getTime() + 2 * 60 * 60 * 1000) },
    ],
  });
  const created = gas.invoke('scheduleCampaign', {
    pipelineId: 'p_rec',
    emailColumn: 'Email',
    subjectTemplate: 'Follow Up',
    bodyTemplate: 'Check',
    rows: [
      { id: 'r1', cells: { Email: 'a@example.com' } },
      { id: 'r2', cells: { Email: 'b@example.com' } },
    ],
  });
  const cmpId = String(created.campaignId);
  const qSheet = gas.ss.getSheetByName('SendQueue')!;
  qSheet.rows[1][10] = 'SENDING';
  qSheet.rows[1][15] = staleIso;
  qSheet.rows[2][10] = 'SENDING';
  qSheet.rows[2][15] = staleIso;

  const recon = gas.invoke('reconcileUnknown', { campaignId: cmpId });
  assert.equal(recon.confirmedSent, 1); // a@example.com matched sender + repeated prefixes
  assert.equal(recon.notFound, 1); // b@example.com outside narrow 30m window

  // Simulate hitting MAX_RECONCILE_THREADS (100) -> MUST mark AMBIGUOUS, never CONFIRMED_SENT
  qSheet.rows[2][10] = 'UNKNOWN_VERIFY';
  qSheet.rows[2][16] = '';
  gas.setSearchOverride((_q, start, max) =>
    Array.from({ length: max }, (_, idx) => ({
      getMessages: () =>
        start === 0 && idx === 0
          ? [{ getFrom: () => 'sender@gmail.com', getTo: () => 'b@example.com', getSubject: () => 'Follow Up', getDate: () => new Date(now.getTime() - 14 * 60 * 1000) }]
          : [],
    }))
  );
  const ceilRes = gas.invoke('reconcileUnknown', { campaignId: cmpId });
  assert.equal(ceilRes.confirmedSent, 0);
  assert.equal(ceilRes.ambiguous, 1);
  const logs = gas.invoke('getCampaignLogs', { campaignId: cmpId }) as {
    items: Array<{ recipient: string; status: string; reconcileStatus: string }>;
  };
  const bItem = logs.items.find((x) => x.recipient === 'b@example.com');
  assert.equal(bItem?.status, 'UNKNOWN_VERIFY');
  assert.equal(bItem?.reconcileStatus, 'AMBIGUOUS');
});

test('v2.1.1 dashboard.js validates port 443 and guards submitScheduleSend errors with contextEpoch', () => {
  const dashSrc = fs.readFileSync(
    path.resolve('integrations/gmail-chrome-extension/dashboard.js'),
    'utf8'
  );
  assert.ok(dashSrc.includes("parsed.port && parsed.port !== '443'"));
  assert.ok(dashSrc.includes('[A-Za-z0-9.-]+'));
  const catchIdx = dashSrc.indexOf('} catch (err) {\n    // Keep pendingScheduleRequestId');
  assert.ok(catchIdx !== -1);
  const snippet = dashSrc.slice(catchIdx, catchIdx + 300);
  assert.ok(snippet.includes('if (epoch !== state.contextEpoch) return;'));
});

test('v2.1.1 background.js returns TIMEOUT on abort and PKZIP 2.0 extension ZIP sets ver=20 & DOS archive bit', async () => {
  const bgSrc = fs.readFileSync(
    path.resolve('integrations/gmail-chrome-extension/background.js'),
    'utf8'
  );
  assert.ok(bgSrc.includes('const REQUEST_TIMEOUT_MS = 30000;'));
  assert.ok(bgSrc.includes("isAbort ? 'TIMEOUT'"));

  const { buildWindowsCompatibleZipBuffer } = await import('../src/integrations/zip-builder.ts');
  const buf = await buildWindowsCompatibleZipBuffer(
    path.resolve('integrations/gmail-chrome-extension'),
    'ledgerops-gmail-extension'
  );
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);
  assert.equal(buf[2], 0x03);
  assert.equal(buf[3], 0x04);
  // First Local File Header version needed to extract must be 20 (PKZIP 2.0) for DEFLATE
  const lfhVersion = buf.readUInt16LE(4);
  const lfhMethod = buf.readUInt16LE(8);
  assert.equal(lfhMethod, 8);
  assert.equal(lfhVersion, 20);
  // First Central Directory entry version needed must be 20 and external attr includes DOS archive bit 0x20
  const eocdOffset = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  assert.equal(buf.readUInt16LE(cdOffset + 6), 20);
  assert.equal(buf.readUInt32LE(cdOffset + 38) & 0x20, 0x20);
});
