import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGmailAccountStore } from '../server/gmailSync.ts';
import { createGovernanceStore } from '../server/governance.ts';
import {
  countEmailRecipients,
  createLoginRateLimiter,
  parseTrustProxySetting,
  validateWebhookUrlWithDns,
} from '../server/security.ts';
import { createPendingLoginChallengeStore } from '../server/twoFactor.ts';
import { hashSecret } from '../src/integrations/credentials.ts';
import { sanitizeEmailHtml, stripHtmlToTextSafe } from '../src/utils/sanitizeHtml.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('Failed to obtain free port')));
      }
    });
    srv.on('error', reject);
  });
}

function extractSetCookiePair(res: Response): string {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0] || '';
}

async function waitForServer(baseUrl: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/auth/session`);
      if (res.ok) return;
    } catch {
      // Wait for boot
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for server at ${baseUrl}`);
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.killed) return;
  child.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

test('P1-3: parseTrustProxySetting and createLoginRateLimiter enforce safe defaults and throttling', () => {
  assert.equal(parseTrustProxySetting(undefined), 1);
  assert.equal(parseTrustProxySetting(''), 1);
  assert.equal(parseTrustProxySetting('false'), false);
  assert.equal(parseTrustProxySetting('0'), false);
  assert.equal(parseTrustProxySetting('true'), 1);
  assert.equal(parseTrustProxySetting('2'), 2);
  assert.equal(parseTrustProxySetting('99'), 1);
  assert.equal(parseTrustProxySetting('10.0.0.1'), '10.0.0.1');
  assert.deepEqual(parseTrustProxySetting('10.0.0.1, 10.0.0.2'), ['10.0.0.1', '10.0.0.2']);

  const limiter = createLoginRateLimiter({
    windowMs: 60_000,
    maxPerEmailIp: 3,
    maxPerIp: 5,
  });

  // 3 failures for same email+IP trigger email_ip block
  assert.equal(limiter.recordFailure('alice@example.com', '203.0.113.10').allowed, true);
  assert.equal(limiter.recordFailure('alice@example.com', '203.0.113.10').allowed, true);
  const blocked = limiter.recordFailure('ALICE@example.com', '203.0.113.10');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.scope, 'email_ip');
  assert.ok(blocked.retryAfterSeconds >= 1);

  // Another email from same IP still allowed until maxPerIp (5) reached
  assert.equal(limiter.recordFailure('bob@example.com', '203.0.113.10').allowed, true);
  const ipBlocked = limiter.recordFailure('carol@example.com', '203.0.113.10');
  assert.equal(ipBlocked.allowed, false);
  assert.equal(ipBlocked.scope, 'ip');

  // Clearing email+IP resets that pair
  const limiter2 = createLoginRateLimiter({ windowMs: 60_000, maxPerEmailIp: 2, maxPerIp: 10 });
  limiter2.recordFailure('alice@example.com', '198.51.100.5');
  limiter2.recordFailure('alice@example.com', '198.51.100.5');
  assert.equal(limiter2.check('alice@example.com', '198.51.100.5').allowed, false);
  limiter2.clearEmailForIp('alice@example.com', '198.51.100.5');
  assert.equal(limiter2.check('alice@example.com', '198.51.100.5').allowed, true);
});

test('P1-4: atomic quota reservation, release vs uncertain, reconciliation, and multi-recipient counting', async () => {
  const dir = makeTempDir('ledgerops-p1-quota-');
  const prevKey = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  process.env.INTEGRATIONS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  try {
    assert.equal(countEmailRecipients(''), 0);
    assert.equal(countEmailRecipients('a@example.com'), 1);
    assert.equal(countEmailRecipients('a@example.com, b@example.com; A@example.com'), 2);
    assert.equal(countEmailRecipients('Alice <alice@example.com>, Bob <bob@example.com>'), 2);

    const store = createGmailAccountStore(dir);
    const { record: acc } = store.createOrUpdate({
      name: 'Test Account',
      email: 'sender@example.com',
      url: 'https://script.google.com/macros/s/AKfycbTest1234567890/exec',
      token: 'secret-token-value-1234567890',
      dailyLimit: 10,
      accountType: 'free_gmail',
    });

    // Fire 5 concurrent reservations of 4 emails each against dailyLimit=10.
    // Partial capping must reserve exactly 4 + 4 + 2 = 10 total (never exceeding dailyLimit),
    // and reject the remaining 2 requests.
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => store.reserveQuotaAtomic(acc.id, `res_${n}`, 4))
    );
    const totalReserved = results.reduce((sum, r) => sum + (r.ok ? r.reserved : 0), 0);
    assert.equal(totalReserved, 10, `Total reserved quota must equal dailyLimit (10), got ${totalReserved}`);
    assert.equal(results.filter((r) => !r.ok).length, 2, 'Expected 2 requests to be rejected once cap reached');
    assert.deepEqual(
      results.filter((r) => r.ok).map((r) => (r.ok ? r.reserved : 0)).sort((a, b) => b - a),
      [4, 4, 2]
    );

    const fullIds = results
      .map((r, i) => (r.ok && r.reserved === 4 ? `res_${i + 1}` : null))
      .filter((x): x is string => x !== null);
    const partialId = results
      .map((r, i) => (r.ok && r.reserved === 2 ? `res_${i + 1}` : null))
      .filter((x): x is string => x !== null)[0];

    // RELEASED frees quota immediately (4 freed; remaining=4)
    await store.releaseQuotaReservation(acc.id, fullIds[0], 'RELEASED');
    const afterRelease = await store.reserveQuotaAtomic(acc.id, 'res_after_release', 4);
    assert.equal(afterRelease.ok, true);
    if (afterRelease.ok) assert.equal(afterRelease.reserved, 4);

    // UNCERTAIN keeps quota held (4 held + 4 held + 2 held = 10; remaining=0)
    await store.releaseQuotaReservation(acc.id, 'res_after_release', 'UNCERTAIN');
    const whileUncertain = await store.reserveQuotaAtomic(acc.id, 'res_should_fail', 3);
    assert.equal(whileUncertain.ok, false);

    // Bind fullIds[1] (4) to campaign and reconcile actual sentCount=1, then CANCEL -> frees remaining 3
    await store.bindQuotaReservationCampaign(acc.id, fullIds[1], 'cmp_1', 4);
    await store.reconcileCampaignQuota(acc.id, 'cmp_1', 1, 'CANCELLED');
    // Sent today is now 1, uncertain holds 4, partialId holds 2 => remaining = 10 - 1 - 4 - 2 = 3
    const afterCancel = await store.reserveQuotaAtomic(acc.id, 'res_after_cancel', 5);
    assert.equal(afterCancel.ok, true);
    if (afterCancel.ok) assert.equal(afterCancel.reserved, 3);
    // And releasing the partial reservation frees the final 2
    await store.releaseQuotaReservation(acc.id, partialId, 'RELEASED');
    const afterPartialRelease = await store.reserveQuotaAtomic(acc.id, 'res_after_partial', 5);
    assert.equal(afterPartialRelease.ok, true);
    if (afterPartialRelease.ok) assert.equal(afterPartialRelease.reserved, 2);
  } finally {
    if (prevKey === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = prevKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P1-5: governance attribution credits originalCreatorUserId after pipeline ownership transfer', () => {
  const dir = makeTempDir('ledgerops-p1-gov-');
  try {
    const gov = createGovernanceStore(dir);
    gov.upsertCampaignAttribution({
      accountId: 'acc_1',
      accountEmail: 'sender@example.com',
      campaignId: 'cmp_hist',
      userId: 'usr_old',
      userName: 'Old Employee',
      userEmail: 'old@example.com',
      status: 'SCHEDULED',
      sentCount: 2,
    });
    assert.equal(gov.listAttributionsForUser('usr_old').length, 1);

    const perf = gov.computeEmployeePerformance({
      users: [
        { id: 'usr_old', name: 'Old', email: 'old@example.com', role: 'Editor', status: 'Disabled', enabled: false },
        { id: 'usr_new', name: 'New', email: 'new@example.com', role: 'Editor', status: 'Active', enabled: true },
      ],
      pipelines: [
        {
          id: 'pipe_1',
          createdByUserId: 'usr_new',
          originalCreatorUserId: 'usr_old',
          createdByName: 'New Employee',
          createdAt: new Date().toISOString(),
        },
      ],
    });
    const oldStats = perf.find((p) => p.userId === 'usr_old');
    const newStats = perf.find((p) => p.userId === 'usr_new');
    assert.equal(oldStats?.pipelinesCreated, 1);
    assert.equal(newStats?.pipelinesCreated, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P1-6: SSRF DNS/IP guard and email HTML sanitizer block dangerous inputs', async () => {
  for (const unsafeUrl of [
    'http://127.0.0.1/hook',
    'http://localhost:8080/hook',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/internal',
    'http://192.168.1.10/admin',
    'ftp://example.com/file',
  ]) {
    const res = await validateWebhookUrlWithDns(unsafeUrl, { allowLocalInDev: false });
    assert.equal(res.valid, false, `Expected ${unsafeUrl} to be blocked`);
  }

  const dirtyHtml =
    '<p onclick="alert(1)">Hello <strong>World</strong></p>' +
    '<script>alert("xss")</script>' +
    '<iframe src="https://evil.example"></iframe>' +
    '<a href="javascript:alert(1)">Click</a>' +
    '<img src="x" onerror="alert(2)">';
  const cleaned = sanitizeEmailHtml(dirtyHtml);
  assert.ok(!/<script/i.test(cleaned));
  assert.ok(!/<iframe/i.test(cleaned));
  assert.ok(!/onclick=/i.test(cleaned));
  assert.ok(!/onerror=/i.test(cleaned));
  assert.ok(!/javascript:/i.test(cleaned));
  assert.ok(cleaned.includes('<strong>World</strong>'));

  const text = stripHtmlToTextSafe('<p>Hello <b>Team</b></p><script>bad()</script>');
  assert.ok(text.includes('Hello'));
  assert.ok(text.includes('Team'));

  // Challenge store clears on deleteForUser
  const challenges = createPendingLoginChallengeStore();
  const ch = challenges.create({ userId: 'u_off', email: 'u@example.com', ip: '127.0.0.1' });
  assert.ok(challenges.get(ch.challengeToken));
  challenges.deleteForUser('u_off');
  assert.equal(challenges.get(ch.challengeToken), null);
});

test('P1-1/2/3/5/6 HTTP integration: migration, access controls, rate limiting, offboarding, and webhook SSRF', async () => {
  const tmpDir = makeTempDir('ledgerops-p1-http-');
  const key = crypto.randomBytes(32).toString('hex');
  const adminPasscode = 'AdminP1!Pass#2026';
  const legacyPlainToken = 'lops_live_legacy1234567890abcdef12345678';
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');

  const seedStatePath = path.join(tmpDir, 'console-state.json');
  const commonEnv = {
    ...process.env,
    NODE_ENV: 'development',
    LEDGEROPS_DATA_DIR: tmpDir,
    INTEGRATIONS_ENCRYPTION_KEY: key,
    ADMIN_PASSCODE: adminPasscode,
    TRUST_PROXY: '1',
  };

  // Boot 1: initialize a valid default console-state.json, then inject legacy plaintext API token
  const boot1Port = await getFreePort();
  const boot1 = spawn(tsxBin, ['server.ts'], {
    env: { ...commonEnv, PORT: String(boot1Port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitForServer(`http://127.0.0.1:${boot1Port}`);
  } finally {
    await stopChild(boot1);
  }

  const seededState = JSON.parse(fs.readFileSync(seedStatePath, 'utf8'));
  seededState.workspaceSettings.users[0] = {
    ...seededState.workspaceSettings.users[0],
    id: 'usr_100',
    email: 'admin@example.com',
    role: 'Owner',
    status: 'Active',
    enabled: true,
    twoFactorEnabled: false,
  };
  seededState.workspaceSettings.apiTokens = [
    {
      id: 'tok_legacy',
      name: 'Legacy Token',
      prefix: 'lops_live_lega...5678',
      tokenValue: legacyPlainToken,
      validity: 'Forever',
      expirationLabel: 'Never',
      scopes: ['pipeline:read'],
      createdAt: '2026-12-16',
      lastUsedAt: 'Never used',
      status: 'Active',
    },
  ];
  fs.writeFileSync(seedStatePath, JSON.stringify(seededState, null, 2));

  // Boot 2: startup must migrate legacy plaintext token to hash-only storage
  const child = spawn(tsxBin, ['server.ts'], {
    env: { ...commonEnv, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServer(baseUrl);

    // P1-2: Confirm legacy plaintext token was migrated to hash-only on disk
    const migratedRaw = fs.readFileSync(seedStatePath, 'utf8');
    assert.ok(!migratedRaw.includes(legacyPlainToken), 'Plaintext legacy token must not remain on disk');
    const migratedJson = JSON.parse(migratedRaw);
    const migratedTok = migratedJson.workspaceSettings.apiTokens.find((t: { id: string }) => t.id === 'tok_legacy');
    assert.equal(migratedTok.tokenHash, hashSecret(legacyPlainToken));
    assert.equal(migratedTok.tokenValue, undefined);

    // Migrated hash-only token still authenticates WordPress connect handshake
    const wpBadRes = await fetch(`${baseUrl}/api/integrations/wordpress/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiToken: 'lops_live_wrong_token',
        siteUrl: 'https://wp-test.example.com',
        siteName: 'Test WP',
      }),
    });
    assert.equal(wpBadRes.status, 400, 'Invalid API token must be rejected');

    const wpOkRes = await fetch(`${baseUrl}/api/integrations/wordpress/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiToken: legacyPlainToken,
        siteUrl: 'https://wp-test.example.com',
        siteName: 'Test WP',
      }),
    });
    assert.equal(wpOkRes.status, 201, 'Migrated hash-only token must continue to authenticate');

    const jsonHeaders = (cookie?: string, extra?: Record<string, string>) => ({
      'Content-Type': 'application/json',
      'X-Requested-With': 'LedgerOps',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(extra || {}),
    });

    // Login as Admin
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ email: 'admin@example.com', password: adminPasscode }),
    });
    assert.equal(loginRes.status, 200);
    const adminCookie = extractSetCookiePair(loginRes);
    assert.ok(adminCookie);

    // P1-2: GET /api/workspace-settings strips tokenValue & tokenHash + sets no-store
    const wsRes = await fetch(`${baseUrl}/api/workspace-settings`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(wsRes.status, 200);
    assert.match(wsRes.headers.get('cache-control') || '', /no-store/i);
    const wsBody = (await wsRes.json()) as { apiTokens: Array<Record<string, unknown>> };
    const wsTok = wsBody.apiTokens.find((t) => t.id === 'tok_legacy');
    assert.ok(wsTok);
    assert.equal(wsTok.tokenValue, undefined);
    assert.equal(wsTok.tokenHash, undefined);

    // P1-2: POST /api/workspace-settings/tokens returns plainToken once with no-store & stores hash only
    const tokCreateRes = await fetch(`${baseUrl}/api/workspace-settings/tokens`, {
      method: 'POST',
      headers: jsonHeaders(adminCookie),
      body: JSON.stringify({ name: 'New Hash Token', validity: '30 days' }),
    });
    assert.equal(tokCreateRes.status, 201);
    assert.match(tokCreateRes.headers.get('cache-control') || '', /no-store/i);
    const tokCreateBody = (await tokCreateRes.json()) as {
      plainToken: string;
      token: Record<string, unknown>;
    };
    assert.ok(tokCreateBody.plainToken.startsWith('lops_live_'));
    assert.equal(tokCreateBody.token.tokenValue, undefined);
    assert.equal(tokCreateBody.token.tokenHash, undefined);
    const diskAfterCreate = fs.readFileSync(seedStatePath, 'utf8');
    assert.ok(!diskAfterCreate.includes(tokCreateBody.plainToken));

    // P1-6: Webhook endpoint rejects loopback and metadata SSRF targets
    for (const badHook of [
      'http://127.0.0.1/hook',
      'http://169.254.169.254/latest/meta-data/',
    ]) {
      const hookRes = await fetch(`${baseUrl}/api/workspace-settings/webhooks`, {
        method: 'POST',
        headers: jsonHeaders(adminCookie),
        body: JSON.stringify({ name: 'Bad Hook', url: badHook }),
      });
      assert.equal(hookRes.status, 400, `Expected webhook ${badHook} to be rejected with 400`);
    }

    // P1-5: Self-delete & self-disable / last-Admin protection
    const selfDeleteRes = await fetch(`${baseUrl}/api/workspace-settings/users/usr_100`, {
      method: 'DELETE',
      headers: jsonHeaders(adminCookie),
    });
    assert.equal(selfDeleteRes.status, 400);

    const selfDisableRes = await fetch(`${baseUrl}/api/workspace-settings/users/usr_100`, {
      method: 'PATCH',
      headers: jsonHeaders(adminCookie),
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(selfDisableRes.status, 400);

    const selfDemoteRes = await fetch(`${baseUrl}/api/workspace-settings/users/usr_100`, {
      method: 'PATCH',
      headers: jsonHeaders(adminCookie),
      body: JSON.stringify({ role: 'Editor' }),
    });
    assert.equal(selfDemoteRes.status, 400);

    // Create active Editor A, active Editor B, and Suspended Editor C
    const mkUser = async (name: string, email: string, role: string, status = 'Active') => {
      const r = await fetch(`${baseUrl}/api/workspace-settings/users`, {
        method: 'POST',
        headers: jsonHeaders(adminCookie),
        body: JSON.stringify({
          name,
          email,
          role,
          status,
          password: 'UserPass!123',
        }),
      });
      assert.equal(r.status, 201);
      return (await r.json()) as { id: string; email: string };
    };
    const editorA = await mkUser('Editor A', 'a@example.com', 'Editor', 'Active');
    const editorB = await mkUser('Editor B', 'b@example.com', 'Editor', 'Active');
    const editorSusp = await mkUser('Suspended User', 'susp@example.com', 'Editor', 'Suspended');

    // Login as Editor A
    const loginA = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ email: 'a@example.com', password: 'UserPass!123' }),
    });
    assert.equal(loginA.status, 200);
    const cookieA = extractSetCookiePair(loginA);

    // Editor A creates a Private pipeline (and tries to assign suspended user, which must be stripped)
    const pipeRes = await fetch(`${baseUrl}/api/pipeline/sheets`, {
      method: 'POST',
      headers: jsonHeaders(cookieA),
      body: JSON.stringify({
        name: 'Private Deal Room',
        description: 'Confidential leads',
        tag: 'Secret',
        accessLevel: 'Private',
        assignedUserIds: [editorSusp.id],
      }),
    });
    assert.equal(pipeRes.status, 201);
    const pipe = (await pipeRes.json()) as { id: string; assignedUserIds: string[] };
    assert.equal(pipe.assignedUserIds.length, 0, 'Suspended user must not be assigned to pipeline');

    // P1-1: Login as Editor B -> cannot access unknown pipelineId via pull-results, sales overview zeroed if private
    const loginB = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ email: 'b@example.com', password: 'UserPass!123' }),
    });
    assert.equal(loginB.status, 200);
    const cookieB = extractSetCookiePair(loginB);

    const pullUnknownRes = await fetch(`${baseUrl}/api/gmail-sync/pull-results`, {
      method: 'POST',
      headers: jsonHeaders(cookieB),
      body: JSON.stringify({ pipelineId: 'nonexistent_pipe_xyz' }),
    });
    assert.equal(pullUnknownRes.status, 404);

    // P1-1: Non-Admin cannot cancel a campaign they don't own
    const cancelUnauthRes = await fetch(`${baseUrl}/api/gmail-sync/campaigns/cancel`, {
      method: 'POST',
      headers: jsonHeaders(cookieB),
      body: JSON.stringify({ accountId: 'acc_missing', campaignId: 'cmp_other' }),
    });
    assert.equal(cancelUnauthRes.status, 403);

    // P1-1: Mark default 'sales' sheet Private -> Editor B GET /api/overview zeroes pipeline metrics
    const salesAccessRes = await fetch(`${baseUrl}/api/pipeline/sheets/sales/access`, {
      method: 'PATCH',
      headers: jsonHeaders(adminCookie),
      body: JSON.stringify({ accessLevel: 'Private', assignedUserIds: [] }),
    });
    assert.equal(salesAccessRes.status, 200);
    const overviewB = (await (
      await fetch(`${baseUrl}/api/overview`, { headers: { Cookie: cookieB } })
    ).json()) as { kpis?: { activeDeals?: number; pipelineValue?: number } };
    assert.equal(overviewB.kpis?.activeDeals ?? 0, 0);
    assert.equal(overviewB.kpis?.pipelineValue ?? 0, 0);

    // P1-5: Offboarding rejects Suspended reassignment target with 400
    const badOffboardRes = await fetch(
      `${baseUrl}/api/workspace-settings/users/${editorA.id}/offboard`,
      {
        method: 'POST',
        headers: jsonHeaders(adminCookie),
        body: JSON.stringify({ reassignToUserId: editorSusp.id }),
      }
    );
    assert.equal(badOffboardRes.status, 400);

    // P1-5: Offboarding transfers Private pipeline to Editor B while preserving originalCreatorUserId
    const offboardRes = await fetch(
      `${baseUrl}/api/workspace-settings/users/${editorA.id}/offboard`,
      {
        method: 'POST',
        headers: jsonHeaders(adminCookie),
        body: JSON.stringify({
          reason: 'Departed',
          reassignToUserId: editorB.id,
          campaignAction: 'flag',
        }),
      }
    );
    assert.equal(offboardRes.status, 200);
    const offboardBody = (await offboardRes.json()) as { transferredPrivatePipelines: number };
    assert.equal(offboardBody.transferredPrivatePipelines, 1);

    // Editor A's existing session is revoked immediately
    const sessAfterA = await (
      await fetch(`${baseUrl}/api/auth/session`, { headers: { Cookie: cookieA } })
    ).json();
    assert.equal((sessAfterA as { authenticated: boolean }).authenticated, false);

    // Editor B can now access the transferred Private pipeline, while Admin performance still credits Editor A
    const pipeAsB = await fetch(`${baseUrl}/api/pipeline/sheets/${pipe.id}`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(pipeAsB.status, 200);

    const perfBody = (await (
      await fetch(`${baseUrl}/api/governance/performance`, { headers: { Cookie: adminCookie } })
    ).json()) as { employees: Array<{ userId: string; pipelinesCreated: number }> };
    const perfA = perfBody.employees.find((e) => e.userId === editorA.id);
    const perfB = perfBody.employees.find((e) => e.userId === editorB.id);
    assert.equal(perfA?.pipelinesCreated, 1, 'Offboarded creator must keep pipeline attribution');
    assert.equal(perfB?.pipelinesCreated, 0, 'Reassigned owner must not steal original creation metric');

    // P1-3: Brute-force login hits 429 + Retry-After, and spoofed X-Forwarded-For does NOT bypass
    let lastStatus = 0;
    let lastRetryAfter = '';
    for (let i = 1; i <= 6; i++) {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: jsonHeaders(undefined, { 'X-Forwarded-For': `1.2.3.${i}, 127.0.0.1` }),
        body: JSON.stringify({ email: 'victim@example.com', password: 'wrong-password' }),
      });
      lastStatus = r.status;
      lastRetryAfter = r.headers.get('retry-after') || '';
    }
    assert.equal(lastStatus, 429, 'Expected 429 after 6 failed attempts despite spoofed leftmost X-Forwarded-For');
    assert.ok(Number(lastRetryAfter) >= 1, 'Expected Retry-After header on 429');
  } finally {
    await stopChild(child);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
