import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  CheckCheck,
  Mail,
  RefreshCw,
  ShieldAlert,
  Users,
} from 'lucide-react';
import {
  api,
  type EmployeePerformanceDto,
  type OwnerNotificationDto,
  type OwnerNotificationSettingsDto,
  type SecurityAlertDto,
} from '../api/client.ts';
import { showToast } from '../utils/toast.ts';

type GovernanceTab = 'performance' | 'notifications' | 'alerts';

interface GovernanceSectionProps {
  onSummaryChange?: (summary: { unreadNotifications: number; unresolvedAlerts: number }) => void;
}

const EVENT_LABELS: Array<[keyof OwnerNotificationSettingsDto['events'], string]> = [
  ['account_added', 'Account added'],
  ['account_modified', 'Account modified / removed'],
  ['pipeline_created', 'Pipeline created'],
  ['campaign_started', 'Campaign started'],
  ['sending_error', 'Sending / sync errors'],
  ['config_changed', 'Configuration / sharing changes'],
  ['employee_offboarded', 'Employee offboarded'],
];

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
  const [tab, setTab] = useState<GovernanceTab>('performance');
  const [loading, setLoading] = useState(true);

  const [employees, setEmployees] = useState<EmployeePerformanceDto[]>([]);
  const [notifications, setNotifications] = useState<OwnerNotificationDto[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifSettings, setNotifSettings] = useState<OwnerNotificationSettingsDto | null>(null);
  const [alerts, setAlerts] = useState<SecurityAlertDto[]>([]);
  const [unresolvedCount, setUnresolvedCount] = useState(0);
  const [gmailAccounts, setGmailAccounts] = useState<Array<{ id: string; name?: string; email: string; enabled: boolean }>>([]);

  const [unreadOnly, setUnreadOnly] = useState(false);
  const [unresolvedOnly, setUnresolvedOnly] = useState(true);
  const [severityFilter, setSeverityFilter] = useState('all');
  const [savingSettings, setSavingSettings] = useState(false);
  const [sendingTestEmail, setSendingTestEmail] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [perfRes, notifRes, alertRes, accRes] = await Promise.all([
        api.getGovernancePerformance(),
        api.getGovernanceNotifications({ unreadOnly }),
        api.getGovernanceSecurityAlerts({ unresolvedOnly, severity: severityFilter }),
        api.getGmailAccounts().catch(() => ({ accounts: [] })),
      ]);
      setEmployees(perfRes.employees);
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
      showToast(err instanceof Error ? err.message : 'Unable to load Team & Security data.');
    } finally {
      setLoading(false);
    }
  }, [unreadOnly, unresolvedOnly, severityFilter, onSummaryChange]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveSettings = async () => {
    if (!notifSettings) return;
    setSavingSettings(true);
    try {
      const res = await api.updateGovernanceNotificationSettings(notifSettings);
      setNotifSettings(res.settings);
      showToast('Notification settings saved.');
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

  const totalSent = employees.reduce((s, e) => s + e.emailsSent, 0);
  const totalFailed = employees.reduce((s, e) => s + e.failedEmails, 0);
  const totalReplies = employees.reduce((s, e) => s + e.replies, 0);
  const totalCampaigns = employees.reduce((s, e) => s + e.campaignsExecuted, 0);

  return (
    <div className="space-y-5">
      {/* Header tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1">
          {(
            [
              ['performance', 'Performance', Users, 0],
              ['notifications', 'Owner Notifications', Bell, unreadCount],
              ['alerts', 'Security Alerts', ShieldAlert, unresolvedCount],
            ] as const
          ).map(([id, label, Icon, badge]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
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
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {/* TAB 1: EMPLOYEE PERFORMANCE */}
      {tab === 'performance' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              ['Campaigns Executed', totalCampaigns],
              ['Emails Sent', totalSent],
              ['Failed Emails', totalFailed],
              ['Replies', totalReplies],
            ].map(([label, val]) => (
              <div
                key={String(label)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4"
              >
                <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
                <p className="mt-1 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                  {Number(val).toLocaleString()}
                </p>
              </div>
            ))}
          </div>

          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[760px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Employee</th>
                  <th className="py-3 px-3">Role / Status</th>
                  <th className="py-3 px-3 text-right">Pipelines</th>
                  <th className="py-3 px-3 text-right">Campaigns</th>
                  <th className="py-3 px-3 text-right">Sent</th>
                  <th className="py-3 px-3 text-right">Failed</th>
                  <th className="py-3 px-3 text-right">Replies</th>
                  <th className="py-3 px-4">Last Activity</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {employees.map((emp) => (
                  <tr key={emp.userId} className={emp.offboarded ? 'opacity-65' : ''}>
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{emp.userName}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">{emp.userEmail}</p>
                    </td>
                    <td className="py-3 px-3">
                      <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                        <span>{emp.role}</span>
                        {emp.offboarded && (
                          <span className="rounded bg-slate-200 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:text-slate-300">
                            Offboarded
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right tabular-nums">{emp.pipelinesCreated}</td>
                    <td className="py-3 px-3 text-right tabular-nums">{emp.campaignsExecuted}</td>
                    <td className="py-3 px-3 text-right tabular-nums font-medium text-emerald-700 dark:text-emerald-400">
                      {emp.emailsSent}
                    </td>
                    <td className="py-3 px-3 text-right tabular-nums text-red-700 dark:text-red-400">
                      {emp.failedEmails}
                    </td>
                    <td className="py-3 px-3 text-right tabular-nums text-blue-700 dark:text-blue-400">
                      {emp.replies}
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {fmtDateTime(emp.lastActivityAt)}
                    </td>
                  </tr>
                ))}
                {employees.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      No employee activity recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </section>

          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2">
            <h3 className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
              <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Recent Employee Activity</span>
            </h3>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {employees
                .flatMap((e) => e.recentActivity)
                .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
                .slice(0, 12)
                .map((act) => (
                  <div key={act.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="text-slate-800 dark:text-slate-200">
                      <strong>{act.userName}</strong> — {act.action}: <span className="text-slate-500">{act.target}</span>
                    </span>
                    <span className="text-[11px] text-slate-500 whitespace-nowrap">{fmtDateTime(act.createdAt)}</span>
                  </div>
                ))}
              {employees.every((e) => e.recentActivity.length === 0) && (
                <p className="py-3 text-slate-500">No recent employee actions logged.</p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: OWNER NOTIFICATIONS */}
      {tab === 'notifications' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={unreadOnly}
                  onChange={(e) => setUnreadOnly(e.target.checked)}
                />
                <span>Unread only</span>
              </label>
              <button
                type="button"
                disabled={unreadCount === 0}
                onClick={async () => {
                  await api.markAllGovernanceNotificationsRead();
                  void loadAll();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Mark all read</span>
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`flex items-start justify-between gap-3 px-4 py-3 text-xs ${
                    n.read ? 'opacity-70' : 'bg-blue-50/30 dark:bg-blue-950/15'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">{n.title}</p>
                    <p className="text-slate-600 dark:text-slate-300">{n.message}</p>
                    <p className="text-[11px] text-slate-500">
                      {fmtDateTime(n.createdAt)} · {n.actorName || 'System'}
                      {n.emailStatus === 'sent' ? ' · Email sent' : n.emailStatus === 'failed' ? ' · Email failed' : ''}
                    </p>
                  </div>
                  {!n.read && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.markGovernanceNotificationRead(n.id);
                        void loadAll();
                      }}
                      className="shrink-0 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Mark read
                    </button>
                  )}
                </div>
              ))}
              {notifications.length === 0 && (
                <p className="py-10 text-center text-xs text-slate-500">No owner notifications.</p>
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

      {/* TAB 3: SECURITY ALERTS */}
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
            </div>
            <button
              type="button"
              disabled={unresolvedCount === 0}
              onClick={async () => {
                await api.resolveAllSecurityAlerts();
                void loadAll();
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              Resolve all
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
            {alerts.map((a) => (
              <div key={a.id} className="flex items-start justify-between gap-3 px-4 py-3 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        a.severity === 'critical' || a.severity === 'high'
                          ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                      }`}
                    >
                      {a.severity}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">{a.type}</span>
                    {a.resolved && (
                      <span className="text-[11px] text-emerald-700 dark:text-emerald-400">Resolved</span>
                    )}
                  </div>
                  <p className="text-slate-900 dark:text-slate-100 font-medium">{a.message}</p>
                  <p className="text-[11px] text-slate-500">
                    {fmtDateTime(a.createdAt)}
                    {a.method && a.path ? ` · ${a.method} ${a.path}` : ''}
                    {a.actorEmail ? ` · ${a.actorEmail}` : ''}
                  </p>
                </div>
                {!a.resolved && (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.resolveSecurityAlert(a.id);
                      void loadAll();
                    }}
                    className="shrink-0 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Resolve
                  </button>
                )}
              </div>
            ))}
            {alerts.length === 0 && (
              <p className="py-10 text-center text-xs text-slate-500">No security alerts match your filter.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
