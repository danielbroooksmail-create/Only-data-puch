import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  CheckCheck,
  Download,
  Mail,
  RefreshCw,
  ShieldAlert,
  Users,
} from 'lucide-react';
import {
  api,
  type OwnerNotificationDto,
  type OwnerNotificationSettingsDto,
  type SecurityAlertDto,
} from '../api/client.ts';
import { showToast } from '../utils/toast.ts';
import { GmailAccountsPanel } from './gmail/GmailAccountsPanel.tsx';
import { ExtensionSetupPanel } from './gmail/ExtensionSetupPanel.tsx';

type AccountsSecurityTab = 'accounts' | 'setup' | 'notifications' | 'alerts';

interface GovernanceSectionProps {
  onSummaryChange?: (summary: { unreadNotifications: number; unresolvedAlerts: number }) => void;
}

const EVENT_LABELS: Array<[keyof OwnerNotificationSettingsDto['events'], string]> = [
  ['account_added', 'Account added'],
  ['account_modified', 'Account modified / removed'],
  ['pipeline_created', 'Pipeline created'],
  ['campaign_started', 'Campaign started / controlled'],
  ['sending_error', 'Sending / sync errors'],
  ['config_changed', 'Account, login email, 2FA & config changes'],
  ['employee_offboarded', 'Employee offboarded'],
];

const ALERT_TYPE_LABELS: Record<string, string> = {
  failed_login: 'Failed Login',
  disabled_login: 'Disabled Account Login',
  unauthorized_admin_access: 'Unauthorized Admin Access',
  unauthorized_download_access: 'Unauthorized Download',
  unauthorized_pipeline_access: 'Unauthorized Pipeline Access',
  unauthorized_account_access: 'Unauthorized Account Access',
  two_factor_failure: '2FA Verification Failure',
  two_factor_enabled: '2FA Enabled',
  two_factor_disabled: '2FA Disabled',
  login_email_changed: 'Login Email Changed',
  password_changed: 'Password Changed',
  notification_settings_changed: 'Notification Settings Changed',
  repeated_failed_requests: 'Repeated Failed Requests',
  quota_reservation_resolved: 'Quota Reservation Resolved',
};

function fmtDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function GovernanceSection({ onSummaryChange }: GovernanceSectionProps) {
  const [tab, setTab] = useState<AccountsSecurityTab>('accounts');
  const [loading, setLoading] = useState(true);

  const [notifications, setNotifications] = useState<OwnerNotificationDto[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifSettings, setNotifSettings] = useState<OwnerNotificationSettingsDto | null>(null);
  const [alerts, setAlerts] = useState<SecurityAlertDto[]>([]);
  const [unresolvedCount, setUnresolvedCount] = useState(0);
  const [gmailAccounts, setGmailAccounts] = useState<Array<{ id: string; name?: string; email: string; enabled: boolean }>>([]);

  const [unreadOnly, setUnreadOnly] = useState(false);
  const [eventFilter, setEventFilter] = useState('all');
  const [unresolvedOnly, setUnresolvedOnly] = useState(true);
  const [severityFilter, setSeverityFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [savingSettings, setSavingSettings] = useState(false);
  const [sendingTestEmail, setSendingTestEmail] = useState(false);

  const loadGovernance = useCallback(async () => {
    setLoading(true);
    try {
      const [notifRes, alertRes, accRes] = await Promise.all([
        api.getGovernanceNotifications({
          unreadOnly,
          event: eventFilter !== 'all' ? eventFilter : undefined,
        }),
        api.getGovernanceSecurityAlerts({
          unresolvedOnly,
          severity: severityFilter,
          type: typeFilter !== 'all' ? typeFilter : undefined,
        }),
        api.getGmailAccounts().catch(() => ({ accounts: [] })),
      ]);
      setNotifications(notifRes.notifications);
      setUnreadCount(notifRes.unreadCount);
      setNotifSettings(notifRes.settings);
      setAlerts(alertRes.alerts);
      setUnresolvedCount(alertRes.unresolvedCount);
      setGmailAccounts(
        (accRes.accounts ?? []).map((a) => ({
          id: a.id,
          name: a.name,
          email: a.email,
          enabled: a.enabled,
        }))
      );
      onSummaryChange?.({
        unreadNotifications: notifRes.unreadCount,
        unresolvedAlerts: alertRes.unresolvedCount,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load Accounts & Security data.');
    } finally {
      setLoading(false);
    }
  }, [unreadOnly, eventFilter, unresolvedOnly, severityFilter, typeFilter, onSummaryChange]);

  useEffect(() => {
    void loadGovernance();
  }, [loadGovernance]);

  const handleSaveSettings = async () => {
    if (!notifSettings) return;
    setSavingSettings(true);
    try {
      const res = await api.updateGovernanceNotificationSettings(notifSettings);
      setNotifSettings(res.settings);
      showToast('Notification settings saved.');
      void loadGovernance();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save notification settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSendTestEmail = async () => {
    setSendingTestEmail(true);
    try {
      await api.sendTestOwnerAlertEmail();
      showToast('Test email alert queued through the selected Apps Script account.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Test email failed.');
    } finally {
      setSendingTestEmail(false);
    }
  };

  const handleMarkRead = async (id: string) => {
    try {
      await api.markGovernanceNotificationRead(id);
      void loadGovernance();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to mark notification read.');
    }
  };

  const handleMarkAllRead = async () => {
    try {
      const res = await api.markAllGovernanceNotificationsRead();
      showToast(`Marked ${res.updated} notification(s) as read.`);
      void loadGovernance();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to mark notifications read.');
    }
  };

  const handleResolveAlert = async (id: string) => {
    try {
      await api.resolveSecurityAlert(id);
      showToast('Security alert resolved.');
      void loadGovernance();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to resolve security alert.');
    }
  };

  const handleResolveAllAlerts = async () => {
    try {
      const res = await api.resolveAllSecurityAlerts();
      showToast(`Resolved ${res.updated} security alert(s).`);
      void loadGovernance();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to resolve security alerts.');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1 overflow-x-auto max-w-full">
          {(
            [
              ['accounts', 'Manage Accounts', Users, 0],
              ['setup', 'Extension & Apps Script', Download, 0],
              ['notifications', 'Owner Notifications', Bell, unreadCount],
              ['alerts', 'Security Alerts', ShieldAlert, unresolvedCount],
            ] as const
          ).map(([id, label, Icon, badge]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3 sm:px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                tab === id
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{label}</span>
              {badge > 0 && (
                <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                  {badge}
                </span>
              )}
            </button>
          ))}
        </div>
        {(tab === 'notifications' || tab === 'alerts') && (
          <button
            type="button"
            onClick={() => void loadGovernance()}
            disabled={loading}
            className="self-start sm:self-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        )}
      </div>

      {/* TAB 1: MANAGE ACCOUNTS */}
      {tab === 'accounts' && (
        <GmailAccountsPanel onAccountsChanged={() => void loadGovernance()} />
      )}

      {/* TAB 2: EXTENSION & APPS SCRIPT */}
      {tab === 'setup' && (
        <ExtensionSetupPanel onOpenAccounts={() => setTab('accounts')} />
      )}

      {/* TAB 3: OWNER NOTIFICATIONS */}
      {tab === 'notifications' && (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] 2xl:grid-cols-[minmax(0,1fr)_360px] gap-5 items-start">
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={unreadOnly}
                    onChange={(e) => setUnreadOnly(e.target.checked)}
                  />
                  <span>Unread only</span>
                </label>
                <select
                  value={eventFilter}
                  onChange={(e) => setEventFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                >
                  <option value="all">All events</option>
                  {EVENT_LABELS.map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={unreadCount === 0}
                onClick={() => void handleMarkAllRead()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Mark all read</span>
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 sm:gap-3 px-4 py-3 text-xs ${
                    n.read ? 'opacity-70' : 'bg-blue-50/30 dark:bg-blue-950/15'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{n.title}</p>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          n.severity === 'critical'
                            ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                            : n.severity === 'warning'
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {n.severity}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">{n.message}</p>
                    <p className="text-[11px] text-slate-500">
                      {fmtDateTime(n.createdAt)} · {n.actorName || 'System'}
                      {n.emailStatus === 'sent'
                        ? ' · Email sent'
                        : n.emailStatus === 'failed'
                          ? ` · Email failed${n.emailError ? `: ${n.emailError}` : ''}`
                          : ''}
                    </p>
                  </div>
                  {!n.read && (
                    <button
                      type="button"
                      onClick={() => void handleMarkRead(n.id)}
                      className="shrink-0 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Mark read
                    </button>
                  )}
                </div>
              ))}
              {notifications.length === 0 && (
                <div className="py-10 px-4 text-center text-xs text-slate-500 space-y-1">
                  <p className="font-medium text-slate-700 dark:text-slate-300">No owner notifications yet.</p>
                  <p>Real events such as account edits, pipeline creation, campaigns, login email changes, password resets, and 2FA updates appear here automatically.</p>
                </div>
              )}
            </div>
          </div>

          {/* Optional Email Alert Config */}
          {notifSettings && (
            <aside className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4 h-fit">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Mail className="h-4 w-4" aria-hidden="true" />
                <span>In-App &amp; Optional Email Alerts</span>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={notifSettings.inAppEnabled}
                  onChange={(e) =>
                    setNotifSettings({ ...notifSettings, inAppEnabled: e.target.checked })
                  }
                />
                <span>Enable in-app notifications</span>
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={notifSettings.emailEnabled}
                  onChange={(e) =>
                    setNotifSettings({ ...notifSettings, emailEnabled: e.target.checked })
                  }
                />
                <span>Also send optional email alerts ($0 via Apps Script)</span>
              </label>

              <div className="space-y-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">
                    Sender Gmail Account
                  </label>
                  <select
                    value={notifSettings.senderAccountId}
                    onChange={(e) =>
                      setNotifSettings({ ...notifSettings, senderAccountId: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                  >
                    <option value="">Select company account...</option>
                    {gmailAccounts
                      .filter((a) => a.enabled)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name ? `${a.name} (${a.email})` : a.email}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">
                    Owner Alert Recipient Email
                  </label>
                  <input
                    type="email"
                    placeholder="owner@company.com"
                    value={notifSettings.recipientEmail}
                    onChange={(e) =>
                      setNotifSettings({ ...notifSettings, recipientEmail: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">
                    Email cooldown (minutes per event)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={notifSettings.cooldownMinutes}
                    onChange={(e) =>
                      setNotifSettings({
                        ...notifSettings,
                        cooldownMinutes: Math.max(1, Number(e.target.value) || 15),
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-1.5 border-t border-slate-100 dark:border-slate-800 pt-3">
                <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Notify on events
                </p>
                {EVENT_LABELS.map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={notifSettings.events[key]}
                      onChange={(e) =>
                        setNotifSettings({
                          ...notifSettings,
                          events: { ...notifSettings.events, [key]: e.target.checked },
                        })
                      }
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={() => void handleSaveSettings()}
                  className="btn-brand-primary flex-1 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {savingSettings ? 'Saving...' : 'Save Settings'}
                </button>
                <button
                  type="button"
                  disabled={sendingTestEmail}
                  onClick={() => void handleSendTestEmail()}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  {sendingTestEmail ? 'Sending...' : 'Test Email'}
                </button>
              </div>
            </aside>
          )}
        </div>
      )}

      {/* TAB 4: SECURITY ALERTS */}
      {tab === 'alerts' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={unresolvedOnly}
                  onChange={(e) => setUnresolvedOnly(e.target.checked)}
                />
                <span>Unresolved only</span>
              </label>
              <select
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
              >
                <option value="all">All severities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
              >
                <option value="all">All alert types</option>
                {Object.entries(ALERT_TYPE_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={unresolvedCount === 0}
              onClick={() => void handleResolveAllAlerts()}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              Resolve all
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
            {alerts.map((a) => (
              <div key={a.id} className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 sm:gap-3 px-4 py-3 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        a.severity === 'critical' || a.severity === 'high'
                          ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                          : a.severity === 'medium'
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {a.severity}
                    </span>
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      {ALERT_TYPE_LABELS[a.type] || a.type}
                    </span>
                    {a.resolved && (
                      <span className="text-[11px] text-emerald-700 dark:text-emerald-400">Resolved</span>
                    )}
                  </div>
                  <p className="text-slate-900 dark:text-slate-100 font-medium">{a.message}</p>
                  <p className="text-[11px] text-slate-500">
                    {fmtDateTime(a.createdAt)}
                    {a.method && a.path ? ` · ${a.method} ${a.path}` : ''}
                    {a.actorEmail ? ` · ${a.actorEmail}` : ''}
                    {a.ip ? ` · ${a.ip}` : ''}
                  </p>
                </div>
                {!a.resolved && (
                  <button
                    type="button"
                    onClick={() => void handleResolveAlert(a.id)}
                    className="shrink-0 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Resolve
                  </button>
                )}
              </div>
            ))}
            {alerts.length === 0 && (
              <div className="py-10 px-4 text-center text-xs text-slate-500 space-y-1">
                <p className="font-medium text-slate-700 dark:text-slate-300">No security alerts match your filter.</p>
                <p>Failed sign-ins, 2FA changes, login email or password updates, and unauthorized access attempts are logged here in real time.</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
