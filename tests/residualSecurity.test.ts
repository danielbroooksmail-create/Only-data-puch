import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';

import {
  isPrivateOrLoopbackHost,
  validateExternalWebhookUrl,
} from '../src/integrations/validation.ts';
import {
  fetchWithValidatedRedirects,
  sendPinnedRequest,
} from '../src/integrations/api-client.ts';
import {
  sanitizeScriptHtmlAllowlist,
  validateWebhookUrlWithDns,
} from '../server/security.ts';
import {
  createGmailAccountStore,
} from '../server/gmailSync.ts';
import {
  encodeBase32,
  generateTotpAtCounter,
} from '../server/twoFactor.ts';

function totpNow(secretB32: string, offsetMs = 0): string {
  const counter = Math.floor((Date.now() + offsetMs) / 30_000);
  return generateTotpAtCounter(secretB32, counter);
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Could not allocate free port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForServer(baseUrl: string, timeoutMs = 12000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/auth/session`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for server at ${baseUrl}`);
}

function extractCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') || '';
  const match = raw.match(/ledgerops_session=[^;]+/);
  return match ? match[0] : '';
}

function listenLocalServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void
): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString('utf8');
      });
      req.on('end', () => handler(req, res, body));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close();
        reject(new Error('Failed to bind local server'));
        return;
      }
      resolve({ server, port: addr.port });
    });
    server.on('error', reject);
  });
}

test('Residual SSRF: blocks IPv4, IPv6, IPv4-mapped, tunneling, trailing dots, and credentials', async () => {
  const blockedHosts = [
    'localhost',
    'localhost.',
    'sub.localhost',
    'metadata.google.internal',
    'metadata.google.internal.',
    'metadata.goog',
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.1.10',
    '198.18.0.1',
    '224.0.0.1',
    '240.0.0.1',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.1',
    'fe80::1',
    'fec0::1',
    'ff02::1',
    'fc00::1',
    'fd12:3456:789a::1',
    '64:ff9b::127.0.0.1',
    '0100::1',
    '2001::1',
    '2002:7f00:0001::',
  ];

  for (const host of blockedHosts) {
    assert.equal(isPrivateOrLoopbackHost(host), true, `Expected ${host} to be blocked`);
  }

  assert.equal(isPrivateOrLoopbackHost('93.184.216.34'), false);
  assert.equal(isPrivateOrLoopbackHost('2606:2800:220:1:248:1893:25c8:1946'), false);

  const credRes = validateExternalWebhookUrl('https://user:pass@example.com/hook', false);
  assert.equal(credRes.valid, false);
  assert.match(credRes.error || '', /credential/i);

  const mappedRes = await validateWebhookUrlWithDns('https://[::ffff:127.0.0.1]/hook', {
    allowLocalInDev: false,
  });
  assert.equal(mappedRes.valid, false);
});

test('Residual DNS pinning: sendPinnedRequest connects to pinned IP and preserves Host header', async () => {
  const received: Array<{ host?: string; method?: string; path?: string; body: string }> = [];
  const { server, port } = await listenLocalServer((req, res, body) => {
    received.push({
      host: req.headers.host,
      method: req.method,
      path: req.url,
      body,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });

  try {
    // Non-existent hostname proves Node used our pinned IP rather than real DNS
    const fakeUrl = new URL(`http://rebind.invalid:${port}/webhook-endpoint?x=1`);
    const result = await sendPinnedRequest(fakeUrl, [{ address: '127.0.0.1', family: 4 }], {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-LedgerOps-Event': 'lead.created',
      },
      body: '{"hello":"pinned"}',
      timeoutMs: 3000,
    });

    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.equal(received.length, 1);
    assert.equal(received[0].host, `rebind.invalid:${port}`);
    assert.equal(received[0].path, '/webhook-endpoint?x=1');
    assert.equal(received[0].body, '{"hello":"pinned"}');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('Residual redirects: blocks unsafe targets, loops, malformed Location, and strips HMAC headers cross-origin', async () => {
  const targetHits: Array<{ method?: string; sig?: string; ts?: string; body: string }> = [];
  const target = await listenLocalServer((req, res, body) => {
    targetHits.push({
      method: req.method,
      sig: typeof req.headers['x-ledgerops-signature'] === 'string' ? req.headers['x-ledgerops-signature'] : undefined,
      ts: typeof req.headers['x-ledgerops-timestamp'] === 'string' ? req.headers['x-ledgerops-timestamp'] : undefined,
      body,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });

  let redirectMode: 'metadata' | 'loop' | 'malformed' | 'cross_origin_302' = 'metadata';
  const redirector = await listenLocalServer((_req, res) => {
    if (redirectMode === 'metadata') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
    } else if (redirectMode === 'loop') {
      res.writeHead(307, { Location: `http://hop.invalid:${redirector.port}/loop` });
    } else if (redirectMode === 'malformed') {
      res.writeHead(302, { Location: 'http://[invalid-host' });
    } else {
      res.writeHead(302, { Location: `http://other.invalid:${target.port}/final` });
    }
    res.end();
  });

  try {
    const startUrl = new URL(`http://start.invalid:${redirector.port}/hook`);
    const baseOpts = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-LedgerOps-Event': 'lead.created',
        'X-LedgerOps-Timestamp': '1700000000',
        'X-LedgerOps-Signature': 'sha256=deadbeef',
      },
      body: '{"event":"test"}',
      timeoutMs: 3000,
    };

    // 1. Metadata redirect blocked by real validator
    redirectMode = 'metadata';
    await assert.rejects(
      () => fetchWithValidatedRedirects(startUrl, [{ address: '127.0.0.1', family: 4 }], baseOpts),
      /Blocked webhook redirect/
    );

    // 2. Malformed Location blocked cleanly
    redirectMode = 'malformed';
    await assert.rejects(
      () => fetchWithValidatedRedirects(startUrl, [{ address: '127.0.0.1', family: 4 }], baseOpts),
      /malformed Location/i
    );

    // 3. Redirect loop blocked after MAX_REDIRECT_HOPS
    redirectMode = 'loop';
    await assert.rejects(
      () =>
        fetchWithValidatedRedirects(
          startUrl,
          [{ address: '127.0.0.1', family: 4 }],
          baseOpts,
          async (raw) => ({
            valid: true,
            url: new URL(raw),
            resolvedAddresses: [{ address: '127.0.0.1', family: 4 }],
          })
        ),
      /too many redirects/i
    );

    // 4. Cross-origin 302 converts POST -> GET without body and strips signature headers
    redirectMode = 'cross_origin_302';
    const hopRes = await fetchWithValidatedRedirects(
      startUrl,
      [{ address: '127.0.0.1', family: 4 }],
      baseOpts,
      async (raw) => ({
        valid: true,
        url: new URL(raw),
        resolvedAddresses: [{ address: '127.0.0.1', family: 4 }],
      })
    );
    assert.equal(hopRes.status, 200);
    assert.equal(targetHits.length, 1);
    assert.equal(targetHits[0].method, 'GET');
    assert.equal(targetHits[0].sig, undefined);
    assert.equal(targetHits[0].ts, undefined);
    assert.equal(targetHits[0].body, '');
  } finally {
    await new Promise<void>((r) => redirector.server.close(() => r()));
    await new Promise<void>((r) => target.server.close(() => r()));
  }
});

test('Residual HTML sanitization: parser-based allowlist blocks XSS vectors and preserves email formatting', () => {
  const vectors = [
    '<ScRiPt>alert(1)</ScRiPt><p>Safe</p>',
    '<<script>alert(1)//<</script><p>Safe</p>',
    '<iframe srcdoc="<script>alert(1)</script>"></iframe><p>Safe</p>',
    '<svg/onload=alert(1)><script>alert(2)</script></svg><p>Safe</p>',
    '<object data="javascript:alert(1)"></object><embed src="evil.swf"><p>Safe</p>',
    '<math><mtext><img src=x onerror=alert(1)></mtext></math><p>Safe</p>',
    '<style>body{background:url(javascript:alert(1))}</style><p>Safe</p>',
    '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">Click</a>',
    '<a href="data:text/html,<script>alert(1)</script>">Data</a>',
    '<a href="vbscript:msgbox(1)">VBS</a>',
    '<a href="//evil.example/phish">ProtoRel</a>',
    '<div style="color: #112233; background-image: url(https://evil.example/x); font-weight: bold">Styled</div>',
    '<p onclick="alert(1)" ONMOUSEOVER=alert(2)>Hi <strong>Team</strong></p>',
    '<a href="https://example.com" target="_blank" rel="opener">Read</a>',
  ];

  for (const input of vectors) {
    const out = sanitizeScriptHtmlAllowlist(input);
    assert.ok(!/<script/i.test(out), `Leaked <script> for ${input}: ${out}`);
    assert.ok(!/<iframe/i.test(out), `Leaked <iframe> for ${input}: ${out}`);
    assert.ok(!/<svg/i.test(out), `Leaked <svg> for ${input}: ${out}`);
    assert.ok(!/<object/i.test(out), `Leaked <object> for ${input}: ${out}`);
    assert.ok(!/<embed/i.test(out), `Leaked <embed> for ${input}: ${out}`);
    assert.ok(!/<style/i.test(out), `Leaked <style> for ${input}: ${out}`);
    assert.ok(!/javascript:/i.test(out), `Leaked javascript: for ${input}: ${out}`);
    assert.ok(!/vbscript:/i.test(out), `Leaked vbscript: for ${input}: ${out}`);
    assert.ok(!/data:text\/html/i.test(out), `Leaked data: for ${input}: ${out}`);
    assert.ok(!/\bon[a-z]+\s*=/i.test(out), `Leaked event handler for ${input}: ${out}`);
    assert.ok(!/url\s*\(/i.test(out), `Leaked CSS url() for ${input}: ${out}`);
  }

  const styled = sanitizeScriptHtmlAllowlist(
    '<div style="color: #112233; background-image: url(https://evil.example/x); font-weight: bold">Styled</div>'
  );
  assert.ok(styled.includes('color:#112233') || styled.includes('color: #112233'));
  assert.ok(styled.includes('font-weight:bold') || styled.includes('font-weight: bold'));
  assert.ok(styled.includes('Styled'));

  const blankLink = sanitizeScriptHtmlAllowlist(
    '<a href="https://example.com" target="_blank" rel="opener">Read</a>'
  );
  assert.ok(blankLink.includes('href="https://example.com"'));
  assert.ok(blankLink.includes('target="_blank"'));
  assert.ok(blankLink.includes('rel="noopener noreferrer"'));

  const protoRel = sanitizeScriptHtmlAllowlist('<a href="//evil.example/phish">ProtoRel</a>');
  assert.ok(!protoRel.includes('href='));

  const tableHtml = sanitizeScriptHtmlAllowlist(
    '<table><tr><th colspan="2">Summary</th></tr><tr><td>A</td><td>B</td></tr></table>'
  );
  assert.ok(tableHtml.includes('<table'));
  assert.ok(tableHtml.includes('colspan="2"'));
  assert.ok(tableHtml.includes('Summary'));
});

test('Residual quota ledger: UNCERTAIN stays held conservatively past TTL, stale lastQuota subtracts reserves, and COMPLETED cannot downgrade to RELEASED', async () => {
  const prevKey = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  const prevTtl = process.env.QUOTA_UNCERTAIN_TTL_HOURS;
  process.env.INTEGRATIONS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.QUOTA_UNCERTAIN_TTL_HOURS = '1';
  const tmpDir = makeTempDir('ledgerops-residual-quota-');

  try {
    const store = createGmailAccountStore(tmpDir);
    const { record: acc } = store.createOrUpdate({
      name: 'Quota Test',
      email: 'quota@example.com',
      url: 'https://script.google.com/macros/s/AKfycbResidualQuota1234567890/exec',
      token: 'tok_test_1234567890abcdef',
      accountType: 'free_gmail',
      dailyLimit: 10,
      enabled: true,
    });

    const r1 = await store.reserveQuotaAtomic(acc.id, 'res_uncertain_old', 4);
    assert.equal(r1.ok, true);
    await store.releaseQuotaReservation(acc.id, 'res_uncertain_old', 'UNCERTAIN');

    // Backdate updatedAt in persisted store beyond 1h TTL to simulate timeout
    const filePath = path.join(tmpDir, 'gmail-accounts.json');
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    parsed.accounts[0].quotaReservations[0].createdAt = twoHoursAgo;
    parsed.accounts[0].quotaReservations[0].updatedAt = twoHoursAgo;
    // Also mark upstream quota stale (12h ago) with lastQuota = 6
    const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
    parsed.accounts[0].lastQuota = 6;
    parsed.accounts[0].lastQuotaUpdatedAt = twelveHoursAgo;
    fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2));

    // Reload store from disk to verify persistence across restarts
    const reloaded = createGmailAccountStore(tmpDir);
    const list = reloaded.listQuotaReservations(acc.id);
    assert.equal(list.length, 1);
    assert.equal(list[0].status, 'UNCERTAIN');
    assert.equal(list[0].staleUncertain, true);
    assert.equal(list[0].needsReconciliation, true);

    // Even past TTL and with stale lastQuota=6, 4 uncertain slots remain held => remaining=2 (min(6-4, 10-4))
    const nextTry = await reloaded.reserveQuotaAtomic(acc.id, 'res_partial', 5);
    assert.equal(nextTry.ok, true);
    if (nextTry.ok) {
      assert.equal(nextTry.reserved, 2);
      assert.equal(nextTry.effectiveRemaining, 0);
    }

    // Reconcile res_partial as COMPLETED with sentCount=2, then ensure downgrade to RELEASED is rejected
    const completed = await reloaded.resolveQuotaReservation(acc.id, 'res_partial', 'COMPLETED', {
      sentCount: 2,
    });
    assert.equal(completed?.status, 'COMPLETED');
    assert.equal(completed?.sentReconciled, 2);

    await assert.rejects(
      () => reloaded.resolveQuotaReservation(acc.id, 'res_partial', 'RELEASED'),
      /cannot be downgraded/i
    );
  } finally {
    if (prevKey === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = prevKey;
    if (prevTtl === undefined) delete process.env.QUOTA_UNCERTAIN_TTL_HOURS;
    else process.env.QUOTA_UNCERTAIN_TTL_HOURS = prevTtl;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Residual HTTP integration: RBAC on read endpoints, headers (CSP/HSTS), password change clearing 2FA challenge, 2FA setup attempt cap, and OAuth webhook SSRF', async () => {
  const tmpDir = makeTempDir('ledgerops-residual-http-');
  const port = await getFreePort();
  const key = crypto.randomBytes(32).toString('hex');
  const adminPasscode = 'ResidualAdmin!123';
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');

  const child = spawn(tsxBin, ['server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      LEDGEROPS_DATA_DIR: tmpDir,
      INTEGRATIONS_ENCRYPTION_KEY: key,
      ADMIN_PASSCODE: adminPasscode,
      TRUST_PROXY: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(baseUrl);

    // 1. Security headers on plain HTTP (no HSTS; strict prod CSP without unsafe-eval)
    const sessionRes = await fetch(`${baseUrl}/api/auth/session`);
    assert.equal(sessionRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(sessionRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    const csp = sessionRes.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("object-src 'none'"));
    assert.ok(csp.includes("base-uri 'self'"));
    assert.ok(!csp.includes("'unsafe-eval'"), `Production CSP should not include unsafe-eval: ${csp}`);
    assert.equal(sessionRes.headers.get('strict-transport-security'), null);

    // With trusted HTTPS proxy header, HSTS is emitted
    const httpsHeaderRes = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    assert.ok(httpsHeaderRes.headers.get('strict-transport-security')?.includes('max-age=31536000'));

    // 2. Unauthenticated read endpoints return 401
    for (const ep of [
      '/api/accounts',
      '/api/scripts',
      '/api/profile',
      '/api/integrations/overview',
      '/api/overview',
    ]) {
      const r = await fetch(`${baseUrl}${ep}`);
      assert.equal(r.status, 401, `Expected 401 for unauth ${ep}`);
    }

    // 3. Sign in as Admin (using seeded primary admin email + ADMIN_PASSCODE)
    const seededState = JSON.parse(
      fs.readFileSync(path.join(tmpDir, 'console-state.json'), 'utf-8')
    ) as { workspaceSettings: { users: Array<{ email: string; role: string }> } };
    const adminUser = seededState.workspaceSettings.users.find((u) =>
      ['Admin', 'Administrator', 'Owner'].includes(u.role)
    );
    assert.ok(adminUser);

    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: adminUser.email, password: adminPasscode }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = extractCookie(adminLogin);
    assert.ok(adminCookie);

    const adminHeaders = {
      'Content-Type': 'application/json',
      Cookie: adminCookie,
      'X-Requested-With': 'fetch',
    };

    // Admin can read all 5 endpoints
    for (const ep of [
      '/api/accounts',
      '/api/scripts',
      '/api/profile',
      '/api/integrations/overview',
      '/api/overview',
    ]) {
      const r = await fetch(`${baseUrl}${ep}`, { headers: { Cookie: adminCookie } });
      assert.equal(r.status, 200, `Expected 200 for Admin ${ep}`);
    }

    // 4. Create Employee (Editor) and Viewer users
    const empCreate = await fetch(`${baseUrl}/api/workspace-settings/users`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Eve',
        surname: 'Editor',
        email: 'eve@example.com',
        role: 'Editor',
        password: 'EditorPassword!123',
        enabled: true,
      }),
    });
    assert.equal(empCreate.status, 201);
    const empUser = (await empCreate.json()) as { id: string };

    const viewerCreate = await fetch(`${baseUrl}/api/workspace-settings/users`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Vic',
        surname: 'Viewer',
        email: 'vic@example.com',
        role: 'Viewer',
        password: 'ViewerPassword!123',
        enabled: true,
      }),
    });
    assert.equal(viewerCreate.status, 201);

    // 5. Verify Employee and Viewer RBAC on all 5 read endpoints
    for (const creds of [
      { label: 'Editor', email: 'eve@example.com', password: 'EditorPassword!123' },
      { label: 'Viewer', email: 'vic@example.com', password: 'ViewerPassword!123' },
    ]) {
      const login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ email: creds.email, password: creds.password }),
      });
      assert.equal(login.status, 200, `${creds.label} login failed`);
      const cookie = extractCookie(login);

      for (const adminEp of ['/api/accounts', '/api/scripts', '/api/integrations/overview']) {
        const r = await fetch(`${baseUrl}${adminEp}`, { headers: { Cookie: cookie } });
        assert.equal(r.status, 403, `Expected 403 for ${creds.label} on ${adminEp}`);
      }

      const profRes = await fetch(`${baseUrl}/api/profile`, { headers: { Cookie: cookie } });
      assert.equal(profRes.status, 200);
      const prof = (await profRes.json()) as { email: string; timezone: string };
      assert.equal(prof.email, creds.email);
      assert.equal(prof.timezone, 'UTC');

      const ovRes = await fetch(`${baseUrl}/api/overview`, { headers: { Cookie: cookie } });
      assert.equal(ovRes.status, 200);
      const ov = (await ovRes.json()) as {
        totalAccounts: number;
        totalScripts: number;
        recentActivity: unknown[];
      };
      assert.equal(ov.totalAccounts, 0);
      assert.equal(ov.totalScripts, 0);
      assert.deepEqual(ov.recentActivity, []);
    }

    // 6. 2FA setup attempt cap (5 bad attempts -> 401 and session deleted)
    const setupRes = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/setup`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ userId: empUser.id, email: 'eve@example.com' }),
    });
    assert.equal(setupRes.status, 200);
    const setupData = (await setupRes.json()) as { setupId: string };
    for (let i = 1; i <= 4; i += 1) {
      const bad = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/verify`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ setupId: setupData.setupId, code: '000000' }),
      });
      assert.equal(bad.status, 400);
    }
    const fifth = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/verify`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ setupId: setupData.setupId, code: '000000' }),
    });
    assert.equal(fifth.status, 401);

    // 7. Password change invalidates pending 2FA login challenge
    const setup2 = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/setup`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ userId: empUser.id, email: 'eve@example.com' }),
    });
    const setup2Data = (await setup2.json()) as { setupId: string; manualKey: string };
    const secretB32 = setup2Data.manualKey.replace(/\s+/g, '');
    const enrollCode = totpNow(secretB32);
    const verifyOk = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/verify`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ setupId: setup2Data.setupId, code: enrollCode }),
    });
    assert.equal(verifyOk.status, 200);

    // Start 2FA login challenge for Eve
    const empLoginChallenge = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'eve@example.com', password: 'EditorPassword!123' }),
    });
    assert.equal(empLoginChallenge.status, 200);
    const challengeBody = (await empLoginChallenge.json()) as {
      requiresTwoFactor: boolean;
      challengeToken: string;
    };
    assert.equal(challengeBody.requiresTwoFactor, true);
    assert.ok(challengeBody.challengeToken);

    // Admin resets Eve's password -> must clear pending 2FA challenge
    const pwReset = await fetch(`${baseUrl}/api/workspace-settings/users/${empUser.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ password: 'NewEditorPassword!456' }),
    });
    assert.equal(pwReset.status, 200);

    // Advance TOTP window code so replay guard isn't what rejects it
    const nextCode = totpNow(secretB32, 30_000);
    const staleVerify = await fetch(`${baseUrl}/api/auth/login/verify-2fa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ challengeToken: challengeBody.challengeToken, code: nextCode }),
    });
    assert.equal(staleVerify.status, 401);

    // 8. Admin reservation listing endpoint returns conservative metadata; Viewer/Editor get 403
    const accCreate = await fetch(`${baseUrl}/api/gmail-sync/accounts`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Res Check',
        email: 'rescheck@example.com',
        url: 'https://script.google.com/macros/s/AKfycbResidualRes1234567890/exec',
        token: 'tok_res_1234567890abcdef',
        accountType: 'free_gmail',
        dailyLimit: 20,
      }),
    });
    assert.equal(accCreate.status, 201);
    const accJson = (await accCreate.json()) as { id?: string; account?: { id: string } };
    const createdAccountId = accJson.account?.id ?? accJson.id;
    assert.ok(createdAccountId);

    const resList = await fetch(
      `${baseUrl}/api/gmail-sync/accounts/${createdAccountId}/reservations`,
      { headers: { Cookie: adminCookie } }
    );
    assert.equal(resList.status, 200);
    const resListBody = (await resList.json()) as {
      uncertainTtlHours: number;
      uncertainCount: number;
      staleUncertainCount: number;
      reservations: unknown[];
    };
    assert.equal(resListBody.uncertainTtlHours, 24);
    assert.equal(resListBody.uncertainCount, 0);
    assert.equal(resListBody.staleUncertainCount, 0);

    // Non-admin (Viewer) gets 403 on reservation inspection
    const viewerLogin2 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'vic@example.com', password: 'ViewerPassword!123' }),
    });
    const viewerCookie2 = extractCookie(viewerLogin2);
    const viewerResList = await fetch(
      `${baseUrl}/api/gmail-sync/accounts/${createdAccountId}/reservations`,
      { headers: { Cookie: viewerCookie2 } }
    );
    assert.equal(viewerResList.status, 403);

    // 9. OAuth webhook subscribe rejects SSRF targets (requires OAuth token — verify via state or 401/400)
    const unauthHook = await fetch(`${baseUrl}/api/integrations/v1/webhooks/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetUrl: 'https://[::ffff:127.0.0.1]/hook', event: 'lead.created' }),
    });
    assert.equal(unauthHook.status, 401);

    // Admin webhook settings route also blocks IPv4-mapped / metadata / credentialed URLs
    for (const badWebhook of [
      'https://[::ffff:127.0.0.1]/hook',
      'https://[::ffff:169.254.169.254]/latest/meta-data/',
      'https://user:pass@example.com/hook',
      'http://127.0.0.1/hook',
    ]) {
      const whRes = await fetch(`${baseUrl}/api/workspace-settings/webhooks`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ name: 'Bad', url: badWebhook, events: ['*'] }),
      });
      assert.equal(whRes.status, 400, `Expected 400 for webhook ${badWebhook}`);
    }

    // Silence unused import lint
    assert.ok(encodeBase32(Buffer.from('test')).length > 0);
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((r) => child.once('exit', () => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
