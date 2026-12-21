import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_FREE_GMAIL_DAILY_LIMIT,
  DEFAULT_WORKSPACE_DAILY_LIMIT,
  createGmailAccountStore,
} from '../server/gmailSync.ts';
import { createGovernanceStore } from '../server/governance.ts';
import {
  canAccessPipeline,
  canManagePipelineAccess,
  formatPipelineAccessPermission,
  normalizePipelineAccessLevel,
} from '../server/permissions.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerops-gov-test-'));
}

test('pipeline access levels enforce Private, Shared, Company-wide, and legacy defaults', () => {
  const admin = { id: 'u_admin', role: 'Admin' as const };
  const creator = { id: 'u_creator', role: 'Editor' as const };
  const assigned = { id: 'u_assigned', role: 'Editor' as const };
  const stranger = { id: 'u_stranger', role: 'Editor' as const };
  const viewer = { id: 'u_viewer', role: 'Viewer' as const };

  assert.equal(normalizePipelineAccessLevel(undefined), 'Company-wide');
  assert.equal(normalizePipelineAccessLevel('Private'), 'Private');
  assert.equal(normalizePipelineAccessLevel('Shared'), 'Shared');

  const priv = {
    accessLevel: 'Private' as const,
    createdByUserId: creator.id,
    assignedUserIds: [assigned.id],
  };
  assert.equal(canAccessPipeline(priv, admin), true);
  assert.equal(canAccessPipeline(priv, creator), true);
  assert.equal(canAccessPipeline(priv, assigned), false);
  assert.equal(canAccessPipeline(priv, stranger), false);
  assert.equal(canManagePipelineAccess(priv, admin), true);
  assert.equal(canManagePipelineAccess(priv, creator), true);
  assert.equal(canManagePipelineAccess(priv, assigned), false);

  const shared = {
    accessLevel: 'Shared' as const,
    createdByUserId: creator.id,
    assignedUserIds: [assigned.id],
  };
  assert.equal(canAccessPipeline(shared, admin), true);
  assert.equal(canAccessPipeline(shared, creator), true);
  assert.equal(canAccessPipeline(shared, assigned), true);
  assert.equal(canAccessPipeline(shared, stranger), false);

  const companyWide = {
    accessLevel: 'Company-wide' as const,
    createdByUserId: creator.id,
    assignedUserIds: [],
  };
  assert.equal(canAccessPipeline(companyWide, stranger), true);
  assert.equal(canAccessPipeline(companyWide, viewer), true);
  assert.match(formatPipelineAccessPermission('Private', 'Editor'), /Creator & Owner\/Admin only/);
  assert.match(formatPipelineAccessPermission('Shared', 'Editor'), /assigned users/);
  assert.match(formatPipelineAccessPermission('Company-wide', 'Viewer'), /Read-only/);
});

test('gmail account store strips secrets for employees, enforces lower quota cap, and supports offboarding', () => {
  const dir = makeTempDir();
  const prevKey = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  process.env.INTEGRATIONS_ENCRYPTION_KEY =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  try {
  const store = createGmailAccountStore(dir);
  const validUrl =
    'https://script.google.com/macros/s/AKfycb1234567890abcdef1234567890/exec';
  const validToken = 'super_secret_token_value_that_is_at_least_24_chars';

  const freeCreated = store.createOrUpdate({
    name: 'Outreach Alpha',
    email: 'alpha@gmail.com',
    url: validUrl,
    token: validToken,
    accountType: 'free_gmail',
    dailyLimit: DEFAULT_FREE_GMAIL_DAILY_LIMIT,
    assignedUserIds: ['u_emp_1'],
    allowOverwrite: true,
  });
  const wsCreated = store.createOrUpdate({
    name: 'Workspace Beta',
    email: 'beta@company.com',
    url: validUrl,
    token: validToken,
    accountType: 'workspace',
    dailyLimit: DEFAULT_WORKSPACE_DAILY_LIMIT,
    assignedUserIds: ['u_emp_2'],
    allowOverwrite: true,
  });

  // Simulate live Google quota lower than dailyLimit on free account
  store.recordVerificationSuccess(freeCreated.record.id, {
    verifiedEmail: 'alpha@gmail.com',
    remainingQuota: 65,
    scriptVersion: '2.1.1',
  });
  store.recordSentCount(freeCreated.record.id, 10);

  // Admin public record includes full metadata & calculated effectiveRemaining
  const adminAlpha = store.getPublic(freeCreated.record.id);
  assert.ok(adminAlpha);
  assert.equal(adminAlpha.name, 'Outreach Alpha');
  assert.equal(adminAlpha.accountType, 'free_gmail');
  assert.equal(adminAlpha.dailyLimit, 90);
  assert.equal(adminAlpha.sentToday, 10);
  // min(Google live 65, cap remaining 90 - 10 = 80) => 65
  assert.equal(adminAlpha.effectiveRemaining, 65);

  // Employee-safe view returns only assigned accounts & omits all credential fields
  const emp1Accounts = store.listForEmployee('u_emp_1');
  assert.equal(emp1Accounts.length, 1);
  assert.equal(emp1Accounts[0].name, 'Outreach Alpha');
  assert.equal(emp1Accounts[0].email, 'alpha@gmail.com');
  assert.equal('url' in emp1Accounts[0], false);
  assert.equal('secretMask' in emp1Accounts[0], false);
  assert.equal('hasToken' in emp1Accounts[0], false);
  assert.equal('sheetUrl' in emp1Accounts[0], false);
  assert.equal('lastError' in emp1Accounts[0], false);
  assert.equal(store.isUserAssigned(freeCreated.record.id, 'u_emp_1'), true);
  assert.equal(store.isUserAssigned(wsCreated.record.id, 'u_emp_1'), false);

  // Bulk quota update applies workspace preset cleanly
  const updated = store.bulkUpdateQuota({
    ids: [wsCreated.record.id],
    accountType: 'workspace',
    dailyLimit: 1000,
  });
  assert.equal(updated.length, 1);
  const adminBeta = store.getPublic(wsCreated.record.id);
  assert.equal(adminBeta?.dailyLimit, 1000);

  // Offboarding removes departing employee & optionally reassigns
  const reassignedCount = store.removeUserFromAllAccounts('u_emp_1', 'u_emp_2');
  assert.equal(reassignedCount, 1);
  assert.equal(store.listForEmployee('u_emp_1').length, 0);
  assert.equal(store.listForEmployee('u_emp_2').length, 2);

  } finally {
    if (prevKey === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = prevKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('governance store tracks security alerts, throttled notifications, and offboarded employee metrics', () => {
  const dir = makeTempDir();
  const store = createGovernanceStore(dir);

  // Disabled login immediately creates a high-severity alert
  const disabledAlert = store.recordFailedLogin({
    email: 'ex@company.com',
    ip: '127.0.0.1',
    reason: 'disabled',
  });
  assert.ok(disabledAlert);
  assert.equal(disabledAlert.type, 'disabled_login');
  assert.equal(disabledAlert.severity, 'high');

  // Invalid login triggers threshold alert on 3rd attempt
  assert.equal(
    store.recordFailedLogin({ email: 'staff@company.com', ip: '10.0.0.1', reason: 'invalid' }),
    null
  );
  assert.equal(
    store.recordFailedLogin({ email: 'staff@company.com', ip: '10.0.0.1', reason: 'invalid' }),
    null
  );
  const loginBurst = store.recordFailedLogin({
    email: 'staff@company.com',
    ip: '10.0.0.1',
    reason: 'invalid',
  });
  assert.ok(loginBurst);
  assert.equal(loginBurst.type, 'failed_login');

  // API auth failure burst triggers on 8th failure
  let apiBurst = null;
  for (let i = 0; i < 8; i++) {
    apiBurst = store.recordApiAuthFailure({
      statusCode: 403,
      actorUserId: 'u_emp_1',
      ip: '10.0.0.2',
      path: '/api/gmail-sync/apps-script',
      method: 'GET',
    });
  }
  assert.ok(apiBurst);
  assert.equal(apiBurst.type, 'repeated_failed_requests');

  // Optional email alert dispatcher respects cooldown throttling
  store.updateNotificationSettings({
    inAppEnabled: true,
    emailEnabled: true,
    senderAccountId: 'acct_owner',
    recipientEmail: 'owner@company.com',
    cooldownMinutes: 15,
  });
  let emailSentCount = 0;
  const dispatcher = async () => {
    emailSentCount++;
  };
  store.emitOwnerNotification(
    { event: 'campaign_started', title: 'Campaign 1', message: 'Started 1' },
    dispatcher
  );
  store.emitOwnerNotification(
    { event: 'campaign_started', title: 'Campaign 2', message: 'Started 2' },
    dispatcher
  );
  assert.equal(emailSentCount, 1);
  assert.equal(store.getUnreadNotificationCount(), 2);

  // Monotonic campaign metrics avoid double counting and preserve offboarded history
  store.upsertCampaignAttribution({
    accountId: 'acct_1',
    accountEmail: 'sender@gmail.com',
    campaignId: 'cmp_1',
    campaignName: 'Q1 Launch',
    pipelineId: 'sales',
    pipelineName: 'Sales',
    userId: 'u_offboarded',
    userName: 'Sam',
    userEmail: 'sam@company.com',
    sentCount: 12,
    failedCount: 1,
    replyCount: 2,
  });
  // Polling returns stale lower value (8) and later higher value (20)
  store.syncCampaignMetrics({
    accountId: 'acct_1',
    campaignId: 'cmp_1',
    sentCount: 8,
    failedCount: 0,
    replyCount: 1,
  });
  store.syncCampaignMetrics({
    accountId: 'acct_1',
    campaignId: 'cmp_1',
    sentCount: 20,
    failedCount: 2,
    replyCount: 4,
  });

  const perf = store.computeEmployeePerformance({
    users: [
      {
        id: 'u_offboarded',
        name: 'Sam',
        email: 'sam@company.com',
        role: 'Editor',
        status: 'Disabled',
        enabled: false,
        offboardedAt: new Date().toISOString(),
      },
    ],
    pipelines: [
      {
        id: 'sales',
        createdByUserId: 'u_offboarded',
        createdByName: 'Sam',
        createdAt: new Date().toISOString(),
      },
    ],
  });
  assert.equal(perf.length, 1);
  assert.equal(perf[0].offboarded, true);
  assert.equal(perf[0].pipelinesCreated, 1);
  assert.equal(perf[0].campaignsExecuted, 1);
  assert.equal(perf[0].emailsSent, 20);
  assert.equal(perf[0].failedEmails, 2);
  assert.equal(perf[0].replies, 4);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('server restricts Code.gs, extension.zip, and WordPress connector downloads to Admin-only and removes public/downloads writes', () => {
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  const viteSrc = fs.readFileSync(path.resolve('vite.config.ts'), 'utf8');
  const routerSrc = fs.readFileSync(path.resolve('src/integrations/router.ts'), 'utf8');

  const protectedFnMatch = serverSrc.match(
    /function isConsoleProtectedPath[\s\S]*?\n\}/
  );
  assert.ok(protectedFnMatch, 'Expected isConsoleProtectedPath in server.ts');
  assert.equal(protectedFnMatch[0].includes('/api/gmail-sync/apps-script'), false);
  assert.equal(protectedFnMatch[0].includes('/api/gmail-sync/extension.zip'), false);
  assert.equal(protectedFnMatch[0].includes('/api/integrations/wordpress/download'), false);

  const adminFnMatch = serverSrc.match(
    /function isAdminOnlyConsoleRequest[\s\S]*?\n\}/
  );
  assert.ok(adminFnMatch, 'Expected isAdminOnlyConsoleRequest in server.ts');
  assert.ok(adminFnMatch[0].includes('/api/gmail-sync/apps-script'));
  assert.ok(adminFnMatch[0].includes('/api/gmail-sync/extension.zip'));
  assert.ok(adminFnMatch[0].includes('/api/integrations/wordpress/download'));
  assert.ok(adminFnMatch[0].includes('/api/governance'));
  assert.ok(adminFnMatch[0].includes('/api/gmail-sync/accounts/bulk-quota'));

  const viteCodeOnly = viteSrc
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  assert.ok(serverSrc.includes("app.use('/downloads'"), 'Expected /downloads hard-block middleware');
  assert.equal(viteCodeOnly.includes('public/downloads/'), false, 'vite.config.ts must not emit public/downloads archives');
  assert.equal(routerSrc.includes("'/downloads/ledgerops-connector.zip'"), false, 'router must not mount public /downloads route');
  assert.equal(serverSrc.includes("'public', 'downloads'"), false, 'server.ts must not write to public/downloads');
});
