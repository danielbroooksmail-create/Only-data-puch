import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGmailAccountStore } from '../server/gmailSync.ts';
import {
  createPendingLoginChallengeStore,
  createTwoFactorReplayGuard,
  encodeBase32,
  encryptTotpSecret,
  generateTotpAtCounter,
  readDecryptedTotpSecret,
  verifyTotpCodeWithCounter,
} from '../server/twoFactor.ts';
import {
  assertEncryptionKeyReady,
  decryptSecret,
  encryptSecret,
  isValidEncryptionKeyConfigured,
  parseEncryptionKey,
} from '../src/integrations/credentials.ts';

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

test('P0-3: encryption key validation fails closed without leaking key material', () => {
  const prev = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  try {
    // Missing key
    delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    assert.equal(isValidEncryptionKeyConfigured(), false);
    assert.throws(() => assertEncryptionKeyReady(), /missing/i);
    assert.throws(() => encryptSecret('top-secret-token'), /missing/i);

    // Invalid short / wrong-length / malformed keys (must not appear in error message)
    for (const badSecret of [
      'super-short-bad-key-123',
      '   ',
      'a'.repeat(63),
      'a'.repeat(65),
      'z'.repeat(64),
      crypto.randomBytes(31).toString('base64'),
      crypto.randomBytes(33).toString('base64'),
    ]) {
      process.env.INTEGRATIONS_ENCRYPTION_KEY = badSecret;
      assert.equal(isValidEncryptionKeyConfigured(), false);
      assert.throws(
        () => assertEncryptionKeyReady(),
        (err: Error) =>
          (badSecret.trim() === '' ? /missing/i : /invalid/i).test(err.message) &&
          (badSecret.trim() === '' || !err.message.includes(badSecret.trim()))
      );
    }

    // Valid 64-char hex key
    const hexKey = crypto.randomBytes(32).toString('hex');
    process.env.INTEGRATIONS_ENCRYPTION_KEY = hexKey;
    assert.equal(isValidEncryptionKeyConfigured(), true);
    assert.equal(parseEncryptionKey(hexKey).length, 32);

    const enc = encryptSecret('gmail-secret-value-24chars-min');
    assert.equal(enc.alg, 'aes-256-gcm');
    assert.equal(decryptSecret(enc), 'gmail-secret-value-24chars-min');

    // Valid 32-byte base64 key
    const b64Key = crypto.randomBytes(32).toString('base64');
    process.env.INTEGRATIONS_ENCRYPTION_KEY = b64Key;
    assert.equal(isValidEncryptionKeyConfigured(), true);
    assert.equal(parseEncryptionKey(b64Key).length, 32);
    // Ciphertext encrypted with hexKey must fail cleanly under b64Key
    assert.equal(decryptSecret(enc), null);
  } finally {
    if (prev === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = prev;
  }
});

test('P0-3: unreadable encrypted Gmail records are preserved intact when key changes', () => {
  const dir = makeTempDir('ledgerops-p0-key-mismatch-');
  const prev = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  try {
    process.env.INTEGRATIONS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    const storeA = createGmailAccountStore(dir);
    const created = storeA.createOrUpdate({
      email: 'ops@example.com',
      url: 'https://script.google.com/macros/s/AKfycbTestDeployment1234567890/exec',
      token: 'valid_test_token_value_32_characters_long',
    });
    const rawBefore = fs.readFileSync(storeA.filePath, 'utf8');

    // Rotate to a different key — record must NOT be deleted or overwritten
    process.env.INTEGRATIONS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    const storeB = createGmailAccountStore(dir);
    const listed = storeB.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, created.record.id);
    assert.equal(listed[0].hasToken, false);
    assert.equal(fs.readFileSync(storeB.filePath, 'utf8'), rawBefore);
  } finally {
    if (prev === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P0-2: TOTP helpers, encryption at rest, and atomic concurrent replay guard', async () => {
  const dir = makeTempDir('ledgerops-p0-totp-');
  const prev = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  try {
    process.env.INTEGRATIONS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    const secret = encodeBase32(crypto.randomBytes(20));
    const nowCounter = Math.floor(Date.now() / 1000 / 30);
    const validCode = generateTotpAtCounter(secret, nowCounter);
    const expiredCode = generateTotpAtCounter(secret, nowCounter - 5);

    assert.equal(verifyTotpCodeWithCounter(secret, validCode, 1), nowCounter);
    assert.equal(verifyTotpCodeWithCounter(secret, expiredCode, 1), null);
    assert.equal(verifyTotpCodeWithCounter(secret, 'abcdef', 1), null);
    assert.equal(verifyTotpCodeWithCounter(secret, '12345', 1), null);

    // Encrypted storage round-trip
    const encrypted = encryptTotpSecret(secret);
    assert.equal(encrypted.alg, 'aes-256-gcm');
    assert.equal(JSON.stringify(encrypted).includes(secret), false);
    const dec = readDecryptedTotpSecret(encrypted);
    assert.equal(dec.ok, true);
    if (dec.ok) {
      assert.equal(dec.secret, secret);
      assert.equal(dec.wasPlaintext, false);
    }

    // Legacy plaintext detected without losing secret
    const legacy = readDecryptedTotpSecret(secret);
    assert.equal(legacy.ok, true);
    if (legacy.ok) assert.equal(legacy.wasPlaintext, true);

    // Concurrent replay guard: two simultaneous claims for identical counter
    const guard = createTwoFactorReplayGuard(dir);
    const [r1, r2] = await Promise.all([
      guard.claimCounterAtomic('usr_1', nowCounter),
      guard.claimCounterAtomic('usr_1', nowCounter),
    ]);
    const acceptedCount = [r1, r2].filter((r) => r.accepted).length;
    assert.equal(acceptedCount, 1, 'Exactly one concurrent claim may succeed');

    // Fresh instance over same directory preserves replay counter
    const guardReloaded = createTwoFactorReplayGuard(dir);
    const r3 = await guardReloaded.claimCounterAtomic('usr_1', nowCounter);
    assert.equal(r3.accepted, false);
    const r4 = await guardReloaded.claimCounterAtomic('usr_1', nowCounter + 1);
    assert.equal(r4.accepted, true);

    // Pending challenge store locks out after max attempts
    const challenges = createPendingLoginChallengeStore();
    const { challengeToken } = challenges.create({
      userId: 'usr_1',
      email: 'u1@example.com',
      ip: '127.0.0.1',
      maxAttempts: 2,
    });
    assert.equal(challenges.recordFailedAttempt(challengeToken).lockedOut, false);
    assert.equal(challenges.recordFailedAttempt(challengeToken).lockedOut, true);
    assert.equal(challenges.get(challengeToken), null);
  } finally {
    if (prev === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P0-1/P0-2/P0-3: server startup fails without valid key and enforces downloads + TOTP end-to-end', async () => {
  const tsxBin = path.resolve('node_modules/.bin/tsx');
  const tmpDir = makeTempDir('ledgerops-p0-e2e-');
  const portBad = await getFreePort();
  const portLive = await getFreePort();
  const testKey = crypto.randomBytes(32).toString('hex');
  const badKey = 'not-a-valid-key-secret';

  // 1. Missing key must fail startup (even in development)
  const missingExit = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
    const child = spawn(tsxBin, ['server.ts'], {
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(portBad),
        LEDGEROPS_DATA_DIR: tmpDir,
        INTEGRATIONS_ENCRYPTION_KEY: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += String(d)));
    child.on('exit', (code) => resolve({ code, stderr }));
  });
  assert.notEqual(missingExit.code, 0);
  assert.match(missingExit.stderr, /INTEGRATIONS_ENCRYPTION_KEY/);

  // 2. Invalid key must fail startup without echoing key material
  const invalidExit = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
    const child = spawn(tsxBin, ['server.ts'], {
      env: {
        ...process.env,
        NODE_ENV: 'development',
        PORT: String(portBad),
        LEDGEROPS_DATA_DIR: tmpDir,
        INTEGRATIONS_ENCRYPTION_KEY: badKey,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += String(d)));
    child.on('exit', (code) => resolve({ code, stderr }));
  });
  assert.notEqual(invalidExit.code, 0);
  assert.equal(invalidExit.stderr.includes(badKey), false);

  // 3. Boot isolated server with valid key
  const adminPasscode = 'TestAdminPasscode!999';
  const child = spawn(tsxBin, ['server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(portLive),
      LEDGEROPS_DATA_DIR: tmpDir,
      INTEGRATIONS_ENCRYPTION_KEY: testKey,
      ADMIN_PASSCODE: adminPasscode,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://127.0.0.1:${portLive}`;

  try {
    await waitForServer(baseUrl);

    // P0-1: Unauthenticated requests must receive 401 with no-store
    for (const p of [
      '/downloads/ledgerops-gmail-extension.zip',
      '/downloads/ledgerops-connector.zip',
      '/api/gmail-sync/extension.zip',
      '/api/gmail-sync/apps-script',
      '/api/integrations/wordpress/download',
    ]) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 401, `Expected 401 for unauth ${p}`);
      assert.match(res.headers.get('cache-control') || '', /no-store/i);
    }

    // Bootstrap Admin session via setup (since env passcode requires knowing seeded admin email)
    const stateJson = JSON.parse(fs.readFileSync(path.join(tmpDir, 'console-state.json'), 'utf8'));
    const adminUser = stateJson.workspaceSettings.users.find((u: { role: string }) =>
      ['Admin', 'Administrator', 'Owner'].includes(u.role)
    );
    assert.ok(adminUser);

    const adminLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
      },
      body: JSON.stringify({ email: adminUser.email, password: adminPasscode }),
    });
    assert.equal(adminLoginRes.status, 200);
    const adminCookie = extractSetCookiePair(adminLoginRes);
    assert.ok(adminCookie);

    // Create an Editor user for RBAC checks
    const editorRes = await fetch(`${baseUrl}/api/workspace-settings/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        name: 'Test',
        surname: 'Editor',
        email: 'editor.p0@example.com',
        role: 'Editor',
        password: 'EditorPassword!123',
        enabled: true,
      }),
    });
    assert.equal(editorRes.status, 201);
    const editorUser = (await editorRes.json()) as { id: string; email: string };

    const editorLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
      },
      body: JSON.stringify({ email: editorUser.email, password: 'EditorPassword!123' }),
    });
    assert.equal(editorLoginRes.status, 200);
    const editorCookie = extractSetCookiePair(editorLoginRes);
    assert.ok(editorCookie);

    // P0-1: Editor must receive 403 on all download routes
    for (const p of [
      '/downloads/ledgerops-gmail-extension.zip',
      '/downloads/ledgerops-connector.zip',
      '/api/gmail-sync/extension.zip',
      '/api/gmail-sync/apps-script',
      '/api/integrations/wordpress/download',
    ]) {
      const res = await fetch(`${baseUrl}${p}`, {
        headers: { Cookie: editorCookie },
      });
      assert.equal(res.status, 403, `Expected 403 for Editor on ${p}`);
      assert.match(res.headers.get('cache-control') || '', /no-store/i);
    }

    // Create a Viewer user and verify 403 on all download routes
    const viewerRes = await fetch(`${baseUrl}/api/workspace-settings/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        name: 'Test',
        surname: 'Viewer',
        email: 'viewer.p0@example.com',
        role: 'Viewer',
        password: 'ViewerPassword!123',
        enabled: true,
      }),
    });
    assert.equal(viewerRes.status, 201);
    const viewerUser = (await viewerRes.json()) as { id: string; email: string };
    const viewerLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
      },
      body: JSON.stringify({ email: viewerUser.email, password: 'ViewerPassword!123' }),
    });
    assert.equal(viewerLoginRes.status, 200);
    const viewerCookie = extractSetCookiePair(viewerLoginRes);
    assert.ok(viewerCookie);
    for (const p of [
      '/downloads/ledgerops-gmail-extension.zip',
      '/downloads/ledgerops-connector.zip',
      '/api/gmail-sync/extension.zip',
      '/api/gmail-sync/apps-script',
      '/api/integrations/wordpress/download',
    ]) {
      const res = await fetch(`${baseUrl}${p}`, {
        headers: { Cookie: viewerCookie },
      });
      assert.equal(res.status, 403, `Expected 403 for Viewer on ${p}`);
      assert.match(res.headers.get('cache-control') || '', /no-store/i);
    }

    // P0-1: Admin receives 200 valid PKZIP/script on API routes and 404 on static /downloads/*
    for (const p of ['/api/gmail-sync/extension.zip', '/api/integrations/wordpress/download']) {
      const res = await fetch(`${baseUrl}${p}`, {
        headers: { Cookie: adminCookie },
      });
      assert.equal(res.status, 200, `Expected 200 for Admin on ${p}`);
      assert.match(res.headers.get('cache-control') || '', /no-store/i);
      const buf = Buffer.from(await res.arrayBuffer());
      assert.equal(buf[0], 0x50);
      assert.equal(buf[1], 0x4b);
      assert.equal(buf[2], 0x03);
      assert.equal(buf[3], 0x04);
    }
    const appsScriptRes = await fetch(`${baseUrl}/api/gmail-sync/apps-script`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(appsScriptRes.status, 200);
    assert.match(appsScriptRes.headers.get('cache-control') || '', /no-store, no-cache, must-revalidate, private/i);
    assert.match(await appsScriptRes.text(), /LedgerOps Gmail Mailer/);

    for (const p of [
      '/downloads/ledgerops-gmail-extension.zip',
      '/downloads/ledgerops-connector.zip',
    ]) {
      const adminStaticRes = await fetch(`${baseUrl}${p}`, {
        headers: { Cookie: adminCookie },
      });
      assert.equal(adminStaticRes.status, 404, `Expected 404 for Admin on static ${p}`);
      assert.match(adminStaticRes.headers.get('cache-control') || '', /no-store/i);
    }

    // Verify unauthorized_download_access alerts recorded
    const alertsRes = await fetch(`${baseUrl}/api/governance/security-alerts?unresolvedOnly=true`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(alertsRes.status, 200);
    const alertsData = (await alertsRes.json()) as { alerts: Array<{ type: string }> };
    assert.ok(alertsData.alerts.some((a) => a.type === 'unauthorized_download_access'));

    // P0-2: Enroll TOTP for Admin (exercises ADMIN_PASSCODE + 2FA enforcement)
    const setupRes = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ userId: adminUser.id, email: adminUser.email }),
    });
    assert.equal(setupRes.status, 200);
    const setupData = (await setupRes.json()) as { setupId: string; otpauthUri: string };
    const secretMatch = setupData.otpauthUri.match(/secret=([A-Z2-7]+)/);
    assert.ok(secretMatch);
    const adminTotpSecret = secretMatch[1];

    // Enroll using the current valid code (counter C)
    const enrollCounter = Math.floor(Date.now() / 1000 / 30);
    const enrollCode = generateTotpAtCounter(adminTotpSecret, enrollCounter);
    const verifySetupRes = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ setupId: setupData.setupId, code: enrollCode }),
    });
    assert.equal(verifySetupRes.status, 200);

    // Confirm secret stored encrypted (NOT plaintext Base32) in console-state.json
    const diskAfter2fa = fs.readFileSync(path.join(tmpDir, 'console-state.json'), 'utf8');
    assert.equal(diskAfter2fa.includes(adminTotpSecret), false, 'TOTP secret must not be stored in plaintext');

    // Cross-user setupId substitution must be rejected
    const editorSetupRes = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ userId: editorUser.id, email: editorUser.email }),
    });
    const editorSetupData = (await editorSetupRes.json()) as { setupId: string };
    const subRes = await fetch(`${baseUrl}/api/workspace-settings/users/${adminUser.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ twoFactorSetupId: editorSetupData.setupId }),
    });
    assert.equal(subRes.status, 400);

    // Login with ADMIN_PASSCODE alone must NOT issue session cookie when 2FA is enabled
    const step1Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
      },
      body: JSON.stringify({ email: adminUser.email, password: adminPasscode }),
    });
    assert.equal(step1Res.status, 200);
    assert.equal(step1Res.headers.get('set-cookie'), null, 'Must not set session cookie before TOTP verification');
    const step1Body = (await step1Res.json()) as {
      authenticated: boolean;
      requiresTwoFactor: boolean;
      challengeToken: string;
    };
    assert.equal(step1Body.authenticated, false);
    assert.equal(step1Body.requiresTwoFactor, true);
    assert.ok(step1Body.challengeToken);

    // Replaying the enrollment code must be rejected
    const replayRes = await fetch(`${baseUrl}/api/auth/login/verify-2fa`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
      },
      body: JSON.stringify({ challengeToken: step1Body.challengeToken, code: enrollCode }),
    });
    assert.equal(replayRes.status, 401);

    // Two concurrent challenges with the same next valid code (enrollCounter + 1): exactly ONE may succeed
    const nextStepRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
      },
      body: JSON.stringify({ email: adminUser.email, password: adminPasscode }),
    });
    const nextStepBody = (await nextStepRes.json()) as { challengeToken: string };
    const nextValidCode = generateTotpAtCounter(adminTotpSecret, enrollCounter + 1);

    const [c1, c2] = await Promise.all([
      fetch(`${baseUrl}/api/auth/login/verify-2fa`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'LedgerOps',
        },
        body: JSON.stringify({ challengeToken: step1Body.challengeToken, code: nextValidCode }),
      }),
      fetch(`${baseUrl}/api/auth/login/verify-2fa`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'LedgerOps',
        },
        body: JSON.stringify({ challengeToken: nextStepBody.challengeToken, code: nextValidCode }),
      }),
    ]);
    const statuses = [c1.status, c2.status].sort();
    assert.deepEqual(statuses, [200, 401], 'Exactly one concurrent TOTP verification may succeed');
    const winning = c1.status === 200 ? c1 : c2;
    const winningToken = c1.status === 200 ? step1Body.challengeToken : nextStepBody.challengeToken;
    assert.ok(extractSetCookiePair(winning), 'Winning 2FA verification must issue session cookie');

    // Single-use challenge: reusing the winning challengeToken must be rejected
    const reuseRes = await fetch(`${baseUrl}/api/auth/login/verify-2fa`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
      },
      body: JSON.stringify({ challengeToken: winningToken, code: nextValidCode }),
    });
    assert.equal(reuseRes.status, 401);

    // 5-attempt lockout: 5 invalid codes permanently lock out challenge even before a valid code
    const lockStepRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
      },
      body: JSON.stringify({ email: adminUser.email, password: adminPasscode }),
    });
    const lockStepBody = (await lockStepRes.json()) as { challengeToken: string };
    for (let i = 0; i < 5; i += 1) {
      const badRes = await fetch(`${baseUrl}/api/auth/login/verify-2fa`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'LedgerOps',
        },
        body: JSON.stringify({ challengeToken: lockStepBody.challengeToken, code: '000000' }),
      });
      assert.equal(badRes.status, 401);
    }
    const postLockCode = generateTotpAtCounter(adminTotpSecret, enrollCounter + 2);
    const postLockRes = await fetch(`${baseUrl}/api/auth/login/verify-2fa`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
      },
      body: JSON.stringify({ challengeToken: lockStepBody.challengeToken, code: postLockCode }),
    });
    assert.equal(postLockRes.status, 401);

    // New-user 2FA enrollment: setup code must not be replayable on first login,
    // setupId is consumed once, and disabling user mid-challenge blocks verify-2fa.
    const newSetupRes = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ email: 'new2fa.p0@example.com' }),
    });
    assert.equal(newSetupRes.status, 200);
    const newSetupData = (await newSetupRes.json()) as { setupId: string; otpauthUri: string };
    const newSecret = newSetupData.otpauthUri.match(/secret=([A-Z2-7]+)/)![1];
    const newEnrollCounter = Math.floor(Date.now() / 1000 / 30);
    const newEnrollCode = generateTotpAtCounter(newSecret, newEnrollCounter);

    const newVerifyRes = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ setupId: newSetupData.setupId, code: newEnrollCode }),
    });
    assert.equal(newVerifyRes.status, 200);

    // Re-verifying the same setupId must return 409
    const reverifyRes = await fetch(`${baseUrl}/api/workspace-settings/users/2fa/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ setupId: newSetupData.setupId, code: newEnrollCode }),
    });
    assert.equal(reverifyRes.status, 409);

    const created2faRes = await fetch(`${baseUrl}/api/workspace-settings/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        name: 'New',
        surname: 'TwoFactor',
        email: 'new2fa.p0@example.com',
        role: 'Editor',
        password: 'NewUserPassword!123',
        enabled: true,
        twoFactorSetupId: newSetupData.setupId,
      }),
    });
    assert.equal(created2faRes.status, 201);
    const created2faUser = (await created2faRes.json()) as { id: string; email: string };

    // Reusing consumed setupId must fail
    const reusedSetupRes = await fetch(`${baseUrl}/api/workspace-settings/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        name: 'Dup',
        email: 'dup2fa.p0@example.com',
        role: 'Editor',
        password: 'NewUserPassword!123',
        enabled: true,
        twoFactorSetupId: newSetupData.setupId,
      }),
    });
    assert.equal(reusedSetupRes.status, 400);

    // Password-only login issues challenge (no session cookie)
    const newStep1 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LedgerOps' },
      body: JSON.stringify({ email: created2faUser.email, password: 'NewUserPassword!123' }),
    });
    assert.equal(newStep1.status, 200);
    assert.equal(newStep1.headers.get('set-cookie'), null);
    const newStep1Body = (await newStep1.json()) as { challengeToken: string };

    // Replaying enrollment code on first login must fail
    const newReplay = await fetch(`${baseUrl}/api/auth/login/verify-2fa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LedgerOps' },
      body: JSON.stringify({ challengeToken: newStep1Body.challengeToken, code: newEnrollCode }),
    });
    assert.equal(newReplay.status, 401);

    // Disable user mid-challenge: pending challenge must fail closed with no session cookie
    const disableRes = await fetch(`${baseUrl}/api/workspace-settings/users/${created2faUser.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'LedgerOps',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableRes.status, 200);
    const nextNewCode = generateTotpAtCounter(newSecret, newEnrollCounter + 1);
    const disabledVerify = await fetch(`${baseUrl}/api/auth/login/verify-2fa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LedgerOps' },
      body: JSON.stringify({ challengeToken: newStep1Body.challengeToken, code: nextNewCode }),
    });
    assert.equal(disabledVerify.status, 401);
    assert.equal(disabledVerify.headers.get('set-cookie'), null);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P0-2/P0-3: startup migrates legacy plaintext TOTP secrets and preserves unreadable secrets fail-closed', async () => {
  const tsxBin = path.resolve('node_modules/.bin/tsx');
  const tmpDir = makeTempDir('ledgerops-p0-migrate-');
  const port1 = await getFreePort();
  const port2 = await getFreePort();
  const key = crypto.randomBytes(32).toString('hex');
  const legacySecret = encodeBase32(crypto.randomBytes(20));

  // Bootstrap initial console-state.json with valid key
  const boot1 = spawn(tsxBin, ['server.ts'], {
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port1), LEDGEROPS_DATA_DIR: tmpDir, INTEGRATIONS_ENCRYPTION_KEY: key },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await waitForServer(`http://127.0.0.1:${port1}`);
  } finally {
    boot1.kill('SIGTERM');
    await new Promise((r) => boot1.once('exit', r));
  }

  // Inject one legacy plaintext TOTP secret and one unreadable encrypted payload
  const statePath = path.join(tmpDir, 'console-state.json');
  const stateObj = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const adminUser = stateObj.workspaceSettings.users.find((u: { role: string }) =>
    ['Admin', 'Administrator', 'Owner'].includes(u.role)
  );
  const brokenPayload = {
    alg: 'aes-256-gcm',
    iv: Buffer.alloc(12, 1).toString('base64'),
    tag: Buffer.alloc(16, 2).toString('base64'),
    ciphertext: Buffer.from('corrupted-secret-bytes').toString('base64'),
    mask: 'AAAA••••ZZZZ',
  };
  adminUser.twoFactorEnabled = true;
  stateObj.userTwoFactorSecrets = {
    [adminUser.id]: legacySecret,
    usr_unreadable_test: brokenPayload,
  };
  fs.writeFileSync(statePath, JSON.stringify(stateObj, null, 2));

  // Restart with same key: legacy plaintext must be encrypted, unreadable payload preserved intact
  const boot2 = spawn(tsxBin, ['server.ts'], {
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port2), LEDGEROPS_DATA_DIR: tmpDir, INTEGRATIONS_ENCRYPTION_KEY: key, ADMIN_PASSCODE: 'MigrateAdmin!999' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  boot2.stderr.on('data', (d) => (stderr += String(d)));
  try {
    await waitForServer(`http://127.0.0.1:${port2}`);
    const afterText = fs.readFileSync(statePath, 'utf8');
    assert.equal(afterText.includes(legacySecret), false, 'Legacy plaintext TOTP secret must be migrated to ciphertext');
    const afterObj = JSON.parse(afterText);
    assert.equal(afterObj.userTwoFactorSecrets[adminUser.id].alg, 'aes-256-gcm');
    assert.deepEqual(afterObj.userTwoFactorSecrets.usr_unreadable_test, brokenPayload);
    assert.equal(stderr.includes(key), false);
    assert.equal(stderr.includes(legacySecret), false);

    // Verify migrated secret still works for 2FA login!
    const step1 = await fetch(`http://127.0.0.1:${port2}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LedgerOps' },
      body: JSON.stringify({ email: adminUser.email, password: 'MigrateAdmin!999' }),
    });
    assert.equal(step1.status, 200);
    assert.equal(step1.headers.get('set-cookie'), null);
    const body1 = (await step1.json()) as { challengeToken: string };
    const code = generateTotpAtCounter(legacySecret, Math.floor(Date.now() / 1000 / 30));
    const step2 = await fetch(`http://127.0.0.1:${port2}/api/auth/login/verify-2fa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'LedgerOps' },
      body: JSON.stringify({ challengeToken: body1.challengeToken, code }),
    });
    assert.equal(step2.status, 200);
    assert.ok(extractSetCookiePair(step2));
  } finally {
    boot2.kill('SIGTERM');
    await new Promise((r) => boot2.once('exit', r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
