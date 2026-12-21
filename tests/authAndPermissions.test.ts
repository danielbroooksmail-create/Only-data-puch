import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createSessionStore,
  hashPassword,
  normalizeAppRole,
  timingSafeEqualSecret,
  verifyCsrfProtection,
  verifyPassword,
} from '../server/auth.ts';
import {
  assertOperationsAllowedForRole,
  assertPutSheetAllowedForRole,
  computeCurrencyTotalForRole,
  computeSalesOverviewMetricsForRole,
  PermissionError,
  sanitizeSheetForRole,
} from '../server/permissions.ts';
import type { PipelineSheet } from '../src/types/management.ts';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerops-auth-test-'));
}

function createSampleSheet(): PipelineSheet {
  return {
    id: 'sales',
    name: 'Sales',
    description: 'Sales pipeline test fixture',
    version: 1,
    columns: [
      { id: 'name', label: 'Name', type: 'text', permission: 'editable' },
      { id: 'stage', label: 'Stage', type: 'select', options: ['New', 'Closed Won'], permission: 'readonly' },
      { id: 'dealSize', label: 'Deal Size', type: 'currency', permission: 'hidden', hidden: true },
    ],
    rows: [
      {
        id: 'row_1',
        cells: {
          name: 'Acme Deal',
          stage: 'Closed Won',
          dealSize: '50000',
        },
        comments: {
          name: [{ id: 'c1', text: 'Visible note', author: 'Admin', createdAt: '2026-01-01' }],
          dealSize: [{ id: 'c2', text: 'Restricted margin note', author: 'Admin', createdAt: '2026-01-01' }],
        },
        wrapping: {
          name: 'wrap',
          dealSize: 'clip',
        },
      },
      {
        id: 'row_2',
        cells: {
          name: 'Beta Deal',
          stage: 'New',
          dealSize: '25000',
        },
      },
    ],
  };
}

test('hashPassword and verifyPassword use salted scrypt and reject wrong/malformed hashes', () => {
  const hashA = hashPassword('CorrectHorseBatteryStaple!');
  const hashB = hashPassword('CorrectHorseBatteryStaple!');
  assert.notEqual(hashA, hashB, 'salts must be unique per hash');
  assert.ok(hashA.startsWith('scrypt$'));
  assert.equal(verifyPassword('CorrectHorseBatteryStaple!', hashA), true);
  assert.equal(verifyPassword('WrongPassword', hashA), false);
  assert.equal(verifyPassword('CorrectHorseBatteryStaple!', 'plain-text'), false);
  assert.equal(verifyPassword('CorrectHorseBatteryStaple!', 'scrypt$bad$hash'), false);
});

test('timingSafeEqualSecret matches exact strings and rejects mismatches or empty values', () => {
  assert.equal(timingSafeEqualSecret('s3cr3t-passcode', 's3cr3t-passcode'), true);
  assert.equal(timingSafeEqualSecret('s3cr3t-passcode', 's3cr3t-passcodx'), false);
  assert.equal(timingSafeEqualSecret('short', 'much-longer-value'), false);
  assert.equal(timingSafeEqualSecret('', ''), false);
});

test('normalizeAppRole maps legacy and unknown roles safely', () => {
  assert.equal(normalizeAppRole('Admin'), 'Admin');
  assert.equal(normalizeAppRole('Administrator'), 'Admin');
  assert.equal(normalizeAppRole('Owner'), 'Admin');
  assert.equal(normalizeAppRole('Editor'), 'Editor');
  assert.equal(normalizeAppRole('Viewer'), 'Viewer');
  assert.equal(normalizeAppRole('SomethingUnexpected'), 'Viewer');
  assert.equal(normalizeAppRole(undefined), 'Viewer');
});

test('sessionStore persists hashed sessions across reload, rotates IDs, expires, and revokes', () => {
  const dir = makeTempDir();
  try {
    const store1 = createSessionStore(dir);
    const admin = { id: 'u1', email: 'admin@example.com', name: 'Admin', role: 'Admin' as const };
    const { token: firstToken, session: firstSession } = store1.createSession(admin);

    const sessionsFile = path.join(dir, 'sessions.json');
    assert.ok(fs.existsSync(sessionsFile));
    const rawJson = fs.readFileSync(sessionsFile, 'utf8');
    assert.equal(rawJson.includes(firstToken), false, 'raw session token must never be persisted');

    // Simulate server restart / refresh by creating a fresh store instance over the same dir
    const store2 = createSessionStore(dir);
    const loaded = store2.getSession(firstToken);
    assert.ok(loaded);
    assert.equal(loaded.email, 'admin@example.com');
    assert.equal(loaded.idHash, firstSession.idHash);

    // Session fixation protection: rotating revokes the previous token
    const { token: secondToken } = store2.createSession(admin, { replaceToken: firstToken });
    assert.notEqual(secondToken, firstToken);
    assert.equal(store2.getSession(firstToken), null);
    assert.ok(store2.getSession(secondToken));

    // Role downgrade or disable sync revokes active sessions
    store2.syncUserSessionMetadata({
      id: 'u1',
      name: 'Admin',
      surname: '',
      email: 'admin@example.com',
      role: 'Viewer',
      enabled: false,
      status: 'Disabled',
    });
    assert.equal(store2.getSession(secondToken), null);

    // Expired session is pruned on lookup
    const { token: expiredToken } = store2.createSession(admin, { ttlMs: -1000 });
    assert.equal(store2.getSession(expiredToken), null);

    // revokeSession and revokeAllSessionsForUser
    const { token: tA } = store2.createSession(admin);
    const { token: tB } = store2.createSession(admin);
    assert.equal(store2.revokeSession(tA), true);
    assert.equal(store2.getSession(tA), null);
    assert.equal(store2.revokeAllSessionsForUser('u1'), 1);
    assert.equal(store2.getSession(tB), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyCsrfProtection enforces same-origin or custom header on mutations', () => {
  const mkReq = (method: string, headers: Record<string, string | undefined>) => ({
    method,
    headers,
  }) as unknown as Parameters<typeof verifyCsrfProtection>[0];

  assert.equal(verifyCsrfProtection(mkReq('GET', {})), true);
  assert.equal(verifyCsrfProtection(mkReq('HEAD', {})), true);
  assert.equal(
    verifyCsrfProtection(
      mkReq('POST', { origin: 'https://app.example.com', host: 'app.example.com' })
    ),
    true
  );
  assert.equal(
    verifyCsrfProtection(
      mkReq('POST', { origin: 'https://evil.example.com', host: 'app.example.com' })
    ),
    false
  );
  assert.equal(
    verifyCsrfProtection(
      mkReq('POST', { 'x-requested-with': 'LedgerOps', host: 'app.example.com' })
    ),
    true
  );
  assert.equal(verifyCsrfProtection(mkReq('POST', { host: 'app.example.com' })), false);
});

test('field-level permissions strip hidden columns, comments, wrapping, and aggregates', () => {
  const sheet = createSampleSheet();

  const adminView = sanitizeSheetForRole(sheet, 'Admin');
  assert.equal(adminView.columns.length, 3);
  assert.equal(adminView.rows[0].cells.dealSize, '50000');
  assert.equal(computeCurrencyTotalForRole(sheet, 'Admin'), 75000);
  const adminMetrics = computeSalesOverviewMetricsForRole(sheet, 'Admin');
  assert.equal(adminMetrics.openPipelineValue, 25000);
  assert.equal(adminMetrics.closedWonValue, 50000);
  assert.equal(adminMetrics.closedWonCount, 1);

  for (const role of ['Editor', 'Viewer'] as const) {
    const filtered = sanitizeSheetForRole(sheet, role);
    assert.deepEqual(
      filtered.columns.map((c) => c.id),
      ['name', 'stage']
    );
    assert.equal('dealSize' in filtered.rows[0].cells, false);
    assert.equal(filtered.rows[0].comments?.dealSize, undefined);
    assert.equal(filtered.rows[0].wrapping?.dealSize, undefined);
    assert.equal(filtered.rows[0].comments?.name?.[0].text, 'Visible note');
    assert.equal(computeCurrencyTotalForRole(sheet, role), undefined);

    const metrics = computeSalesOverviewMetricsForRole(sheet, role);
    assert.equal(metrics.openPipelineValue, 0);
    assert.equal(metrics.closedWonValue, 0);
    assert.equal(metrics.closedWonCount, 1);
  }
});

test('assertOperationsAllowedForRole and assertPutSheetAllowedForRole enforce RBAC & column access', () => {
  const sheet = createSampleSheet();

  // Viewer cannot mutate anything
  assert.throws(
    () =>
      assertOperationsAllowedForRole(
        sheet,
        [{ type: 'setCells', changes: [{ rowId: 'row_1', colId: 'name', before: 'Acme Deal', after: 'Hack' }] }],
        'Viewer'
      ),
    PermissionError
  );

  // Editor can edit editable column
  assert.doesNotThrow(() =>
    assertOperationsAllowedForRole(
      sheet,
      [{ type: 'setCells', changes: [{ rowId: 'row_1', colId: 'name', before: 'Acme Deal', after: 'Updated' }] }],
      'Editor'
    )
  );

  // Editor blocked from readonly & hidden columns (including nested batch and insertRows)
  assert.throws(
    () =>
      assertOperationsAllowedForRole(
        sheet,
        [{ type: 'setCells', changes: [{ rowId: 'row_1', colId: 'stage', before: 'Closed Won', after: 'New' }] }],
        'Editor'
      ),
    PermissionError
  );
  assert.throws(
    () =>
      assertOperationsAllowedForRole(
        sheet,
        [
          {
            type: 'batch',
            label: 'Nested write',
            ops: [
              { type: 'setCells', changes: [{ rowId: 'row_1', colId: 'dealSize', before: '50000', after: '1' }] },
            ],
          },
        ],
        'Editor'
      ),
    PermissionError
  );
  assert.throws(
    () =>
      assertOperationsAllowedForRole(
        sheet,
        [{ type: 'insertRows', entries: [{ index: 0, row: { id: 'row_3', cells: { name: 'X', dealSize: '999' } } }] }],
        'Editor'
      ),
    PermissionError
  );
  assert.throws(
    () =>
      assertOperationsAllowedForRole(
        sheet,
        [
          {
            type: 'updateColumn',
            colId: 'dealSize',
            before: sheet.columns[2],
            after: { ...sheet.columns[2], permission: 'editable', hidden: false },
          },
        ],
        'Editor'
      ),
    PermissionError
  );

  // Legacy PUT checks
  assert.throws(
    () => assertPutSheetAllowedForRole(sheet, sheet.columns, sheet.rows, 'Viewer'),
    PermissionError
  );
  assert.throws(
    () =>
      assertPutSheetAllowedForRole(
        sheet,
        sheet.columns.slice(0, 1),
        sheet.rows,
        'Editor'
      ),
    PermissionError
  );
  const editorSheet = sanitizeSheetForRole(sheet, 'Editor');
  assert.doesNotThrow(() =>
    assertPutSheetAllowedForRole(
      sheet,
      editorSheet.columns,
      editorSheet.rows.map((r) => ({ ...r, cells: { ...r.cells, name: 'Edited' } })),
      'Editor'
    )
  );
  // Admin allowed everywhere
  assert.doesNotThrow(() =>
    assertOperationsAllowedForRole(
      sheet,
      [{ type: 'setCells', changes: [{ rowId: 'row_1', colId: 'dealSize', before: '50000', after: '75000' }] }],
      'Admin'
    )
  );
});

test('auth and permission tests never mutate production .data/console-state.json', () => {
  const prodPath = path.resolve('.data/console-state.json');
  if (!fs.existsSync(prodPath)) return;
  const before = sha256File(prodPath);
  const parsed = JSON.parse(fs.readFileSync(prodPath, 'utf8')) as {
    schemaVersion?: number;
    pipelineOrder?: string[];
    pipelineSheets?: Record<string, PipelineSheet>;
  };
  assert.equal(parsed.schemaVersion, 4);
  const sheetCount = Object.keys(parsed.pipelineSheets ?? {}).length;
  assert.ok(sheetCount >= 10, `Expected at least 10 default seeded sheets, got ${sheetCount}`);
  if (Array.isArray(parsed.pipelineOrder)) {
    assert.equal(sheetCount, parsed.pipelineOrder.length);
  }
  const after = sha256File(prodPath);
  assert.equal(after, before);
});
