import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomicSync } from './storage.ts';

export type OwnerNotificationEvent =
  | 'account_added'
  | 'account_modified'
  | 'pipeline_created'
  | 'campaign_started'
  | 'sending_error'
  | 'config_changed'
  | 'employee_offboarded';

export type NotificationSeverity = 'info' | 'warning' | 'critical';

export interface OwnerNotification {
  id: string;
  event: OwnerNotificationEvent;
  title: string;
  message: string;
  severity: NotificationSeverity;
  actorUserId?: string;
  actorName?: string;
  targetType?: 'account' | 'pipeline' | 'campaign' | 'user' | 'config';
  targetId?: string;
  targetName?: string;
  read: boolean;
  createdAt: string;
  emailStatus?: 'skipped' | 'sent' | 'failed';
  emailError?: string;
}

export interface OwnerNotificationSettings {
  inAppEnabled: boolean;
  emailEnabled: boolean;
  senderAccountId: string;
  recipientEmail: string;
  cooldownMinutes: number;
  events: Record<OwnerNotificationEvent, boolean>;
}

export type SecurityAlertType =
  | 'failed_login'
  | 'disabled_login'
  | 'unauthorized_admin_access'
  | 'unauthorized_download_access'
  | 'two_factor_failure'
  | 'two_factor_enabled'
  | 'two_factor_disabled'
  | 'login_email_changed'
  | 'password_changed'
  | 'notification_settings_changed'
  | 'repeated_failed_requests'
  | 'unauthorized_pipeline_access'
  | 'unauthorized_account_access'
  | 'quota_reservation_resolved';

export type SecurityAlertSeverity = 'low' | 'medium' | 'high' | 'critical';

export interface SecurityAlert {
  id: string;
  type: SecurityAlertType;
  severity: SecurityAlertSeverity;
  message: string;
  actorUserId?: string;
  actorEmail?: string;
  actorName?: string;
  ip?: string;
  path?: string;
  method?: string;
  targetId?: string;
  resolved: boolean;
  resolvedAt?: string;
  createdAt: string;
}

export interface CampaignAttributionRecord {
  key: string; // `${accountId}:${campaignId}`
  accountId: string;
  accountEmail: string;
  campaignId: string;
  campaignName?: string;
  pipelineId?: string;
  pipelineName?: string;
  userId: string;
  userName: string;
  userEmail: string;
  sentCount: number;
  failedCount: number;
  replyCount: number;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmployeeActivityRecord {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  action: string;
  target: string;
  category: 'pipeline' | 'campaign' | 'account' | 'sync' | 'security';
  sentCount?: number;
  failedCount?: number;
  replyCount?: number;
  createdAt: string;
}

export interface EmployeePerformanceSummary {
  userId: string;
  userName: string;
  userEmail: string;
  role: string;
  status: string;
  offboarded: boolean;
  pipelinesCreated: number;
  campaignsExecuted: number;
  emailsSent: number;
  failedEmails: number;
  replies: number;
  lastActivityAt: string | null;
  recentActivity: EmployeeActivityRecord[];
}

interface StoredGovernanceFile {
  version: number;
  updatedAt: string;
  notificationSettings: OwnerNotificationSettings;
  notifications: OwnerNotification[];
  securityAlerts: SecurityAlert[];
  attributions: CampaignAttributionRecord[];
  employeeActivities: EmployeeActivityRecord[];
}

function parseRetentionCap(raw: string | undefined, fallback: number, min = 50, max = 50000): number {
  const n = Number(raw);
  if (Number.isInteger(n) && n >= min && n <= max) return n;
  return fallback;
}

const MAX_NOTIFICATIONS = parseRetentionCap(process.env.GOVERNANCE_MAX_NOTIFICATIONS, 500);
const MAX_SECURITY_ALERTS = parseRetentionCap(process.env.GOVERNANCE_MAX_SECURITY_ALERTS, 500);
const MAX_ACTIVITIES = parseRetentionCap(process.env.GOVERNANCE_MAX_ACTIVITIES, 1000);
const MAX_ATTRIBUTIONS = parseRetentionCap(process.env.GOVERNANCE_MAX_ATTRIBUTIONS, 2000);

export const DEFAULT_NOTIFICATION_EVENTS: Record<OwnerNotificationEvent, boolean> = {
  account_added: true,
  account_modified: true,
  pipeline_created: true,
  campaign_started: true,
  sending_error: true,
  config_changed: true,
  employee_offboarded: true,
};

export const DEFAULT_NOTIFICATION_SETTINGS: OwnerNotificationSettings = {
  inAppEnabled: true,
  emailEnabled: false,
  senderAccountId: '',
  recipientEmail: '',
  cooldownMinutes: 15,
  events: { ...DEFAULT_NOTIFICATION_EVENTS },
};

export type EmailAlertDispatcher = (input: {
  senderAccountId: string;
  recipientEmail: string;
  subject: string;
  body: string;
}) => Promise<void>;

export interface GovernanceStore {
  readonly filePath: string;
  getNotificationSettings(): OwnerNotificationSettings;
  updateNotificationSettings(patch: Partial<OwnerNotificationSettings>): OwnerNotificationSettings;
  listNotifications(options?: { unreadOnly?: boolean; event?: string; limit?: number }): OwnerNotification[];
  getUnreadNotificationCount(): number;
  markNotificationRead(id: string): OwnerNotification | null;
  markAllNotificationsRead(): number;
  emitOwnerNotification(
    input: {
      event: OwnerNotificationEvent;
      title: string;
      message: string;
      severity?: NotificationSeverity;
      actorUserId?: string;
      actorName?: string;
      targetType?: OwnerNotification['targetType'];
      targetId?: string;
      targetName?: string;
      forceEmail?: boolean;
    },
    dispatcher?: EmailAlertDispatcher
  ): OwnerNotification | null;
  listSecurityAlerts(options?: { unresolvedOnly?: boolean; severity?: string; type?: string; limit?: number }): SecurityAlert[];
  getUnresolvedAlertCount(): number;
  resolveSecurityAlert(id: string): SecurityAlert | null;
  resolveAllSecurityAlerts(): number;
  recordSecurityAlert(input: {
    type: SecurityAlertType;
    severity: SecurityAlertSeverity;
    message: string;
    actorUserId?: string;
    actorEmail?: string;
    actorName?: string;
    ip?: string;
    path?: string;
    method?: string;
    targetId?: string;
  }): SecurityAlert;
  recordFailedLogin(input: { email: string; ip?: string; reason: 'invalid' | 'disabled' }): SecurityAlert | null;
  clearFailedLogins(email: string, ip?: string): void;
  recordApiAuthFailure(input: {
    statusCode: number;
    actorUserId?: string;
    actorEmail?: string;
    actorName?: string;
    ip?: string;
    path: string;
    method: string;
  }): SecurityAlert | null;
  recordEmployeeActivity(input: {
    userId: string;
    userName: string;
    userEmail: string;
    action: string;
    target: string;
    category: EmployeeActivityRecord['category'];
    sentCount?: number;
    failedCount?: number;
    replyCount?: number;
  }): EmployeeActivityRecord;
  upsertCampaignAttribution(input: {
    accountId: string;
    accountEmail: string;
    campaignId: string;
    campaignName?: string;
    pipelineId?: string;
    pipelineName?: string;
    userId: string;
    userName: string;
    userEmail: string;
    status?: string;
    sentCount?: number;
    failedCount?: number;
    replyCount?: number;
  }): CampaignAttributionRecord;
  syncCampaignMetrics(input: {
    accountId: string;
    campaignId: string;
    sentCount?: number;
    failedCount?: number;
    replyCount?: number;
    status?: string;
  }): CampaignAttributionRecord | null;
  getAttribution(accountId: string, campaignId: string): CampaignAttributionRecord | null;
  listAttributionsForUser(userId: string): CampaignAttributionRecord[];
  computeEmployeePerformance(input: {
    users: Array<{
      id: string;
      name: string;
      surname?: string;
      email: string;
      role: string;
      status: string;
      enabled: boolean;
      offboardedAt?: string;
    }>;
    pipelines: Array<{
      id: string;
      createdByUserId?: string;
      originalCreatorUserId?: string;
      createdByName?: string;
      createdAt?: string;
    }>;
    sinceIso?: string;
    untilIso?: string;
    userId?: string;
  }): EmployeePerformanceSummary[];
}

export function createGovernanceStore(
  dataDir: string,
  options?: { persist?: boolean }
): GovernanceStore {
  const resolvedDir = path.resolve(dataDir);
  const filePath = path.join(resolvedDir, 'governance.json');
  const persist = options?.persist !== false;

  let notificationSettings: OwnerNotificationSettings = {
    ...DEFAULT_NOTIFICATION_SETTINGS,
    events: { ...DEFAULT_NOTIFICATION_EVENTS },
  };
  let notifications: OwnerNotification[] = [];
  let securityAlerts: SecurityAlert[] = [];
  let attributions: CampaignAttributionRecord[] = [];
  let employeeActivities: EmployeeActivityRecord[] = [];

  // In-memory sliding windows for burst detection (reset cleanly on restart)
  const failedLoginWindow = new Map<string, number[]>();
  const apiFailureWindow = new Map<string, number[]>();
  const emailCooldowns = new Map<string, number>();

  function load(): void {
    if (!persist) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredGovernanceFile>;
      if (parsed.notificationSettings && typeof parsed.notificationSettings === 'object') {
        const s = parsed.notificationSettings;
        notificationSettings = {
          inAppEnabled: s.inAppEnabled !== false,
          emailEnabled: Boolean(s.emailEnabled),
          senderAccountId: typeof s.senderAccountId === 'string' ? s.senderAccountId : '',
          recipientEmail: typeof s.recipientEmail === 'string' ? s.recipientEmail : '',
          cooldownMinutes:
            typeof s.cooldownMinutes === 'number' && Number.isFinite(s.cooldownMinutes)
              ? Math.min(Math.max(Math.round(s.cooldownMinutes), 1), 1440)
              : 15,
          events: {
            ...DEFAULT_NOTIFICATION_EVENTS,
            ...(s.events && typeof s.events === 'object' ? s.events : {}),
          },
        };
      }
      if (Array.isArray(parsed.notifications)) notifications = parsed.notifications.slice(0, MAX_NOTIFICATIONS);
      if (Array.isArray(parsed.securityAlerts)) securityAlerts = parsed.securityAlerts.slice(0, MAX_SECURITY_ALERTS);
      if (Array.isArray(parsed.attributions)) attributions = parsed.attributions.slice(0, MAX_ATTRIBUTIONS);
      if (Array.isArray(parsed.employeeActivities)) {
        employeeActivities = parsed.employeeActivities.slice(0, MAX_ACTIVITIES);
      }
    } catch (err) {
      console.error('Failed loading governance store:', err);
    }
  }

  function save(): void {
    if (!persist) return;
    const payload: StoredGovernanceFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      notificationSettings,
      notifications,
      securityAlerts,
      attributions,
      employeeActivities,
    };
    writeFileAtomicSync(filePath, JSON.stringify(payload, null, 2));
  }

  load();

  function makeId(prefix: string): string {
    return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  }

  function getNotificationSettings(): OwnerNotificationSettings {
    return {
      ...notificationSettings,
      events: { ...notificationSettings.events },
    };
  }

  function updateNotificationSettings(
    patch: Partial<OwnerNotificationSettings>
  ): OwnerNotificationSettings {
    if (typeof patch.inAppEnabled === 'boolean') {
      notificationSettings.inAppEnabled = patch.inAppEnabled;
    }
    if (typeof patch.emailEnabled === 'boolean') {
      notificationSettings.emailEnabled = patch.emailEnabled;
    }
    if (typeof patch.senderAccountId === 'string') {
      notificationSettings.senderAccountId = patch.senderAccountId.trim().slice(0, 80);
    }
    if (typeof patch.recipientEmail === 'string') {
      notificationSettings.recipientEmail = patch.recipientEmail.trim().toLowerCase().slice(0, 254);
    }
    if (typeof patch.cooldownMinutes === 'number' && Number.isFinite(patch.cooldownMinutes)) {
      notificationSettings.cooldownMinutes = Math.min(Math.max(Math.round(patch.cooldownMinutes), 1), 1440);
    }
    if (patch.events && typeof patch.events === 'object') {
      for (const key of Object.keys(DEFAULT_NOTIFICATION_EVENTS) as OwnerNotificationEvent[]) {
        if (typeof patch.events[key] === 'boolean') {
          notificationSettings.events[key] = patch.events[key];
        }
      }
    }
    save();
    return getNotificationSettings();
  }

  function listNotifications(opts?: {
    unreadOnly?: boolean;
    event?: string;
    limit?: number;
  }): OwnerNotification[] {
    let list = notifications;
    if (opts?.unreadOnly) list = list.filter((n) => !n.read);
    if (opts?.event && opts.event !== 'all') list = list.filter((n) => n.event === opts.event);
    const limit = Math.min(Math.max(Number(opts?.limit) || 100, 1), MAX_NOTIFICATIONS);
    return list.slice(0, limit);
  }

  function getUnreadNotificationCount(): number {
    return notifications.reduce((acc, n) => acc + (n.read ? 0 : 1), 0);
  }

  function markNotificationRead(id: string): OwnerNotification | null {
    const found = notifications.find((n) => n.id === id);
    if (!found) return null;
    if (!found.read) {
      found.read = true;
      save();
    }
    return found;
  }

  function markAllNotificationsRead(): number {
    let count = 0;
    for (const n of notifications) {
      if (!n.read) {
        n.read = true;
        count += 1;
      }
    }
    if (count > 0) save();
    return count;
  }

  function emitOwnerNotification(
    input: {
      event: OwnerNotificationEvent;
      title: string;
      message: string;
      severity?: NotificationSeverity;
      actorUserId?: string;
      actorName?: string;
      targetType?: OwnerNotification['targetType'];
      targetId?: string;
      targetName?: string;
      forceEmail?: boolean;
    },
    dispatcher?: EmailAlertDispatcher
  ): OwnerNotification | null {
    const eventEnabled = notificationSettings.events[input.event] !== false;
    if (!notificationSettings.inAppEnabled && !notificationSettings.emailEnabled && !input.forceEmail) {
      return null;
    }

    const record: OwnerNotification = {
      id: makeId('ntf'),
      event: input.event,
      title: String(input.title || '').slice(0, 160),
      message: String(input.message || '').slice(0, 600),
      severity: input.severity ?? 'info',
      ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
      ...(input.actorName ? { actorName: String(input.actorName).slice(0, 120) } : {}),
      ...(input.targetType ? { targetType: input.targetType } : {}),
      ...(input.targetId ? { targetId: String(input.targetId).slice(0, 120) } : {}),
      ...(input.targetName ? { targetName: String(input.targetName).slice(0, 160) } : {}),
      read: false,
      createdAt: new Date().toISOString(),
      emailStatus: 'skipped',
    };

    if (notificationSettings.inAppEnabled && eventEnabled) {
      notifications.unshift(record);
      if (notifications.length > MAX_NOTIFICATIONS) {
        notifications = notifications.slice(0, MAX_NOTIFICATIONS);
      }
    }

    const shouldEmail =
      Boolean(dispatcher) &&
      (input.forceEmail || (notificationSettings.emailEnabled && eventEnabled)) &&
      Boolean(notificationSettings.senderAccountId) &&
      Boolean(notificationSettings.recipientEmail);

    if (shouldEmail && dispatcher) {
      const now = Date.now();
      const cooldownMs = notificationSettings.cooldownMinutes * 60 * 1000;
      const lastSent = emailCooldowns.get(input.event) ?? 0;
      if (input.forceEmail || now - lastSent >= cooldownMs) {
        emailCooldowns.set(input.event, now);
        void dispatcher({
          senderAccountId: notificationSettings.senderAccountId,
          recipientEmail: notificationSettings.recipientEmail,
          subject: `[LedgerOps Alert] ${record.title}`,
          body: `${record.message}\n\nEvent: ${record.event}\nSeverity: ${record.severity.toUpperCase()}\nActor: ${record.actorName || 'System'}\nTime: ${record.createdAt}`,
        })
          .then(() => {
            record.emailStatus = 'sent';
            save();
          })
          .catch((err) => {
            record.emailStatus = 'failed';
            record.emailError = err instanceof Error ? err.message.slice(0, 200) : 'Email alert failed.';
            save();
          });
      }
    }

    save();
    return record;
  }

  function listSecurityAlerts(opts?: {
    unresolvedOnly?: boolean;
    severity?: string;
    type?: string;
    limit?: number;
  }): SecurityAlert[] {
    let list = securityAlerts;
    if (opts?.unresolvedOnly) list = list.filter((a) => !a.resolved);
    if (opts?.severity && opts.severity !== 'all') list = list.filter((a) => a.severity === opts.severity);
    if (opts?.type && opts.type !== 'all') list = list.filter((a) => a.type === opts.type);
    const limit = Math.min(Math.max(Number(opts?.limit) || 100, 1), MAX_SECURITY_ALERTS);
    return list.slice(0, limit);
  }

  function getUnresolvedAlertCount(): number {
    return securityAlerts.reduce((acc, a) => acc + (a.resolved ? 0 : 1), 0);
  }

  function resolveSecurityAlert(id: string): SecurityAlert | null {
    const found = securityAlerts.find((a) => a.id === id);
    if (!found) return null;
    if (!found.resolved) {
      found.resolved = true;
      found.resolvedAt = new Date().toISOString();
      save();
    }
    return found;
  }

  function resolveAllSecurityAlerts(): number {
    let count = 0;
    const now = new Date().toISOString();
    for (const a of securityAlerts) {
      if (!a.resolved) {
        a.resolved = true;
        a.resolvedAt = now;
        count += 1;
      }
    }
    if (count > 0) save();
    return count;
  }

  function recordSecurityAlert(input: {
    type: SecurityAlertType;
    severity: SecurityAlertSeverity;
    message: string;
    actorUserId?: string;
    actorEmail?: string;
    actorName?: string;
    ip?: string;
    path?: string;
    method?: string;
    targetId?: string;
  }): SecurityAlert {
    const alert: SecurityAlert = {
      id: makeId('sec'),
      type: input.type,
      severity: input.severity,
      message: String(input.message || '').slice(0, 500),
      ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
      ...(input.actorEmail ? { actorEmail: String(input.actorEmail).slice(0, 254) } : {}),
      ...(input.actorName ? { actorName: String(input.actorName).slice(0, 120) } : {}),
      ...(input.ip ? { ip: String(input.ip).slice(0, 80) } : {}),
      ...(input.path ? { path: String(input.path).slice(0, 200) } : {}),
      ...(input.method ? { method: String(input.method).slice(0, 16) } : {}),
      ...(input.targetId ? { targetId: String(input.targetId).slice(0, 120) } : {}),
      resolved: false,
      createdAt: new Date().toISOString(),
    };
    securityAlerts.unshift(alert);
    if (securityAlerts.length > MAX_SECURITY_ALERTS) {
      securityAlerts = securityAlerts.slice(0, MAX_SECURITY_ALERTS);
    }
    save();
    return alert;
  }

  function recordFailedLogin(input: {
    email: string;
    ip?: string;
    reason: 'invalid' | 'disabled';
  }): SecurityAlert | null {
    const cleanEmail = String(input.email || '').trim().toLowerCase();
    if (input.reason === 'disabled') {
      return recordSecurityAlert({
        type: 'disabled_login',
        severity: 'high',
        message: `Disabled or offboarded account attempted to sign in (${cleanEmail}).`,
        actorEmail: cleanEmail,
        ip: input.ip,
        path: '/api/auth/login',
        method: 'POST',
      });
    }
    const key = `${cleanEmail}|${input.ip || ''}`;
    const now = Date.now();
    const cutoff = now - 10 * 60 * 1000;
    const recent = (failedLoginWindow.get(key) ?? []).filter((t) => t > cutoff);
    recent.push(now);
    failedLoginWindow.set(key, recent);
    if (recent.length === 3 || (recent.length > 3 && recent.length % 5 === 0)) {
      return recordSecurityAlert({
        type: 'failed_login',
        severity: recent.length >= 8 ? 'critical' : 'high',
        message: `${recent.length} failed sign-in attempts detected for "${cleanEmail || 'unknown'}" within 10 minutes.`,
        actorEmail: cleanEmail,
        ip: input.ip,
        path: '/api/auth/login',
        method: 'POST',
      });
    }
    return null;
  }

  function clearFailedLogins(email: string, ip?: string): void {
    const key = `${String(email || '').trim().toLowerCase()}|${ip || ''}`;
    failedLoginWindow.delete(key);
  }

  function recordApiAuthFailure(input: {
    statusCode: number;
    actorUserId?: string;
    actorEmail?: string;
    actorName?: string;
    ip?: string;
    path: string;
    method: string;
  }): SecurityAlert | null {
    const key = input.actorUserId || input.ip || 'anonymous';
    const now = Date.now();
    const cutoff = now - 5 * 60 * 1000;
    const recent = (apiFailureWindow.get(key) ?? []).filter((t) => t > cutoff);
    recent.push(now);
    apiFailureWindow.set(key, recent);
    if (recent.length === 8 || (recent.length > 8 && recent.length % 10 === 0)) {
      return recordSecurityAlert({
        type: 'repeated_failed_requests',
        severity: 'medium',
        message: `${recent.length} unauthorized/forbidden requests (HTTP ${input.statusCode}) from ${input.actorEmail || input.ip || 'client'} within 5 minutes.`,
        actorUserId: input.actorUserId,
        actorEmail: input.actorEmail,
        actorName: input.actorName,
        ip: input.ip,
        path: input.path,
        method: input.method,
      });
    }
    return null;
  }

  function recordEmployeeActivity(input: {
    userId: string;
    userName: string;
    userEmail: string;
    action: string;
    target: string;
    category: EmployeeActivityRecord['category'];
    sentCount?: number;
    failedCount?: number;
    replyCount?: number;
  }): EmployeeActivityRecord {
    const rec: EmployeeActivityRecord = {
      id: makeId('eact'),
      userId: input.userId,
      userName: String(input.userName || '').slice(0, 120),
      userEmail: String(input.userEmail || '').slice(0, 254),
      action: String(input.action || '').slice(0, 160),
      target: String(input.target || '').slice(0, 160),
      category: input.category,
      ...(typeof input.sentCount === 'number' ? { sentCount: Math.max(0, Math.floor(input.sentCount)) } : {}),
      ...(typeof input.failedCount === 'number' ? { failedCount: Math.max(0, Math.floor(input.failedCount)) } : {}),
      ...(typeof input.replyCount === 'number' ? { replyCount: Math.max(0, Math.floor(input.replyCount)) } : {}),
      createdAt: new Date().toISOString(),
    };
    employeeActivities.unshift(rec);
    if (employeeActivities.length > MAX_ACTIVITIES) {
      employeeActivities = employeeActivities.slice(0, MAX_ACTIVITIES);
    }
    save();
    return rec;
  }

  function upsertCampaignAttribution(input: {
    accountId: string;
    accountEmail: string;
    campaignId: string;
    campaignName?: string;
    pipelineId?: string;
    pipelineName?: string;
    userId: string;
    userName: string;
    userEmail: string;
    status?: string;
    sentCount?: number;
    failedCount?: number;
    replyCount?: number;
  }): CampaignAttributionRecord {
    const key = `${input.accountId}:${input.campaignId}`;
    const now = new Date().toISOString();
    const existing = attributions.find((a) => a.key === key);
    if (existing) {
      if (input.campaignName) existing.campaignName = input.campaignName;
      if (input.pipelineId) existing.pipelineId = input.pipelineId;
      if (input.pipelineName) existing.pipelineName = input.pipelineName;
      if (input.status) existing.status = input.status;
      if (typeof input.sentCount === 'number') existing.sentCount = Math.max(existing.sentCount, Math.floor(input.sentCount));
      if (typeof input.failedCount === 'number') existing.failedCount = Math.max(existing.failedCount, Math.floor(input.failedCount));
      if (typeof input.replyCount === 'number') existing.replyCount = Math.max(existing.replyCount, Math.floor(input.replyCount));
      existing.updatedAt = now;
      save();
      return existing;
    }
    const created: CampaignAttributionRecord = {
      key,
      accountId: input.accountId,
      accountEmail: input.accountEmail,
      campaignId: input.campaignId,
      ...(input.campaignName ? { campaignName: input.campaignName } : {}),
      ...(input.pipelineId ? { pipelineId: input.pipelineId } : {}),
      ...(input.pipelineName ? { pipelineName: input.pipelineName } : {}),
      userId: input.userId,
      userName: input.userName,
      userEmail: input.userEmail,
      sentCount: Math.max(0, Math.floor(input.sentCount ?? 0)),
      failedCount: Math.max(0, Math.floor(input.failedCount ?? 0)),
      replyCount: Math.max(0, Math.floor(input.replyCount ?? 0)),
      status: input.status || 'SCHEDULED',
      createdAt: now,
      updatedAt: now,
    };
    attributions.unshift(created);
    if (attributions.length > MAX_ATTRIBUTIONS) {
      attributions = attributions.slice(0, MAX_ATTRIBUTIONS);
    }
    save();
    return created;
  }

  function syncCampaignMetrics(input: {
    accountId: string;
    campaignId: string;
    sentCount?: number;
    failedCount?: number;
    replyCount?: number;
    status?: string;
  }): CampaignAttributionRecord | null {
    const key = `${input.accountId}:${input.campaignId}`;
    const existing = attributions.find((a) => a.key === key);
    if (!existing) return null;
    let changed = false;
    if (typeof input.sentCount === 'number' && Math.floor(input.sentCount) > existing.sentCount) {
      existing.sentCount = Math.floor(input.sentCount);
      changed = true;
    }
    if (typeof input.failedCount === 'number' && Math.floor(input.failedCount) > existing.failedCount) {
      existing.failedCount = Math.floor(input.failedCount);
      changed = true;
    }
    if (typeof input.replyCount === 'number' && Math.floor(input.replyCount) > existing.replyCount) {
      existing.replyCount = Math.floor(input.replyCount);
      changed = true;
    }
    if (input.status && input.status !== existing.status) {
      existing.status = input.status;
      changed = true;
    }
    if (changed) {
      existing.updatedAt = new Date().toISOString();
      save();
    }
    return existing;
  }

  function getAttribution(accountId: string, campaignId: string): CampaignAttributionRecord | null {
    const key = `${accountId}:${campaignId}`;
    return attributions.find((a) => a.key === key) ?? null;
  }

  function listAttributionsForUser(userId: string): CampaignAttributionRecord[] {
    if (!userId) return [];
    return attributions.filter((a) => a.userId === userId).map((a) => ({ ...a }));
  }

  function computeEmployeePerformance(input: {
    users: Array<{
      id: string;
      name: string;
      surname?: string;
      email: string;
      role: string;
      status: string;
      enabled: boolean;
      offboardedAt?: string;
    }>;
    pipelines: Array<{
      id: string;
      createdByUserId?: string;
      originalCreatorUserId?: string;
      createdByName?: string;
      createdAt?: string;
    }>;
    sinceIso?: string;
    untilIso?: string;
    userId?: string;
  }): EmployeePerformanceSummary[] {
    const sinceMs = input.sinceIso ? Date.parse(input.sinceIso) : NaN;
    const untilMs = input.untilIso ? Date.parse(input.untilIso) : NaN;
    const inRange = (iso?: string): boolean => {
      if (!Number.isFinite(sinceMs) && !Number.isFinite(untilMs)) return true;
      if (!iso) return false;
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return false;
      if (Number.isFinite(sinceMs) && ms < sinceMs) return false;
      if (Number.isFinite(untilMs) && ms > untilMs) return false;
      return true;
    };

    const targetUsers = input.userId
      ? input.users.filter((u) => u.id === input.userId)
      : input.users;

    return targetUsers.map((u) => {
      const fullName = [u.name, u.surname].filter(Boolean).join(' ').trim() || u.email;
      const createdPipes = input.pipelines.filter(
        (p) => (p.originalCreatorUserId || p.createdByUserId) === u.id && inRange(p.createdAt)
      );
      const userAttrs = attributions.filter(
        (a) => a.userId === u.id && inRange(a.createdAt)
      );
      const userActs = employeeActivities.filter(
        (act) => act.userId === u.id && inRange(act.createdAt)
      );

      let emailsSent = 0;
      let failedEmails = 0;
      let replies = 0;
      for (const a of userAttrs) {
        emailsSent += a.sentCount;
        failedEmails += a.failedCount;
        replies += a.replyCount;
      }

      const lastActivityAt =
        userActs[0]?.createdAt || userAttrs[0]?.updatedAt || createdPipes[0]?.createdAt || null;

      return {
        userId: u.id,
        userName: fullName,
        userEmail: u.email,
        role: u.role,
        status: u.status,
        offboarded: !u.enabled || u.status === 'Disabled' || Boolean(u.offboardedAt),
        pipelinesCreated: createdPipes.length,
        campaignsExecuted: userAttrs.length,
        emailsSent,
        failedEmails,
        replies,
        lastActivityAt,
        recentActivity: userActs.slice(0, 10),
      };
    });
  }

  return {
    filePath,
    getNotificationSettings,
    updateNotificationSettings,
    listNotifications,
    getUnreadNotificationCount,
    markNotificationRead,
    markAllNotificationsRead,
    emitOwnerNotification,
    listSecurityAlerts,
    getUnresolvedAlertCount,
    resolveSecurityAlert,
    resolveAllSecurityAlerts,
    recordSecurityAlert,
    recordFailedLogin,
    clearFailedLogins,
    recordApiAuthFailure,
    recordEmployeeActivity,
    upsertCampaignAttribution,
    syncCampaignMetrics,
    getAttribution,
    listAttributionsForUser,
    computeEmployeePerformance,
  };
}
