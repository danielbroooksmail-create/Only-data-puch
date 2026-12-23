import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Download,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import { api, ApiError } from '../../api/client.ts';
import type { PipelineSheetSummary } from '../../types/management.ts';
import { showToast } from '../../utils/toast.ts';
import {
  downloadText,
  resultBadgeClasses,
  runPool,
  toCsvCell,
  type GmailAccountPublic,
  type PullResultRow,
} from '../gmail/gmailSyncShared.ts';

type CampaignsTab = 'launch' | 'results';

interface CampaignsDashboardProps {
  isAdmin: boolean;
  onNavigateToAccounts?: () => void;
}

export function CampaignsDashboard({
  isAdmin,
  onNavigateToAccounts,
}: CampaignsDashboardProps) {
  const [tab, setTab] = useState<CampaignsTab>('launch');
  const [accounts, setAccounts] = useState<GmailAccountPublic[]>([]);
  const [summaries, setSummaries] = useState<PipelineSheetSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [employeeRestricted, setEmployeeRestricted] = useState(false);

  // Launch campaign state
  const [campaignAccountId, setCampaignAccountId] = useState('');
  const [campaignPipelineId, setCampaignPipelineId] = useState('');
  const [campaignName, setCampaignName] = useState('');
  const [campaignEmailCol, setCampaignEmailCol] = useState('');
  const [campaignSubject, setCampaignSubject] = useState('');
  const [campaignBody, setCampaignBody] = useState('');
  const [campaignIsHtml, setCampaignIsHtml] = useState(false);
  const [campaignSenderName, setCampaignSenderName] = useState('');
  const [campaignReplyTo, setCampaignReplyTo] = useState('');
  const [campaignDelaySeconds, setCampaignDelaySeconds] = useState('30');
  const [campaignMaxEmails, setCampaignMaxEmails] = useState('');
  const [campaignSkipSent, setCampaignSkipSent] = useState(true);
  const [schedulingCampaign, setSchedulingCampaign] = useState(false);
  const [campaignsList, setCampaignsList] = useState<Array<Record<string, unknown>>>([]);
  const [campaignsQuota, setCampaignsQuota] = useState<number | null>(null);
  const [loadingCampaigns, setLoadingCampaigns] = useState(false);
  const [controllingCampaignId, setControllingCampaignId] = useState<string | null>(null);

  // Pull send results state
  const [selectedResultAccountIds, setSelectedResultAccountIds] = useState<Set<string>>(new Set());
  const [resultsPipelineFilter, setResultsPipelineFilter] = useState('');
  const [pulling, setPulling] = useState(false);
  const [results, setResults] = useState<PullResultRow[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [acctRes, sheetRes] = await Promise.all([
        api.listGmailAccounts(),
        api.getPipelineSheets(),
      ]);
      setAccounts(acctRes.accounts);
      setEmployeeRestricted(Boolean(acctRes.restricted));
      setSummaries(sheetRes);
      const enabledIds = acctRes.accounts.filter((a) => a.enabled).map((a) => a.id);
      setCampaignAccountId((prev) =>
        prev && acctRes.accounts.some((a) => a.id === prev && a.enabled)
          ? prev
          : enabledIds[0] || ''
      );
      setSelectedResultAccountIds((prev) => {
        if (prev.size > 0) {
          const valid = new Set(acctRes.accounts.map((a) => a.id));
          const kept = [...prev].filter((id) => valid.has(id));
          if (kept.length > 0) return new Set(kept);
        }
        return new Set(acctRes.accounts.map((a) => a.id));
      });
      setCampaignPipelineId((prev) =>
        prev && sheetRes.some((s) => s.id === prev) ? prev : sheetRes[0]?.id || ''
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setLoadError('Your account does not have access to Gmail sending campaigns.');
      } else {
        setLoadError(err instanceof Error ? err.message : 'Unable to load campaign data.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const enabledAccounts = useMemo(
    () => accounts.filter((a) => a.enabled),
    [accounts]
  );

  const selectedSenderAccount = useMemo(
    () => accounts.find((a) => a.id === campaignAccountId) ?? null,
    [accounts, campaignAccountId]
  );

  const handleRefreshCampaigns = async (accountId?: string) => {
    const id = accountId || campaignAccountId;
    if (!id) {
      showToast('Select an enabled Gmail account first.');
      return;
    }
    setLoadingCampaigns(true);
    try {
      const res = await api.listGmailCampaigns(id);
      setCampaignsList(res.campaigns || []);
      setCampaignsQuota(res.remainingQuota ?? null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load campaigns.');
    } finally {
      setLoadingCampaigns(false);
    }
  };

  const handleScheduleCampaign = async () => {
    if (!campaignAccountId) {
      showToast('Select an enabled Gmail account.');
      return;
    }
    if (!campaignPipelineId) {
      showToast('Select a pipeline.');
      return;
    }
    if (!campaignName.trim() || !campaignSubject.trim() || !campaignBody.trim()) {
      showToast('Campaign name, subject, and message body are required.');
      return;
    }
    setSchedulingCampaign(true);
    try {
      const parsedMax = campaignMaxEmails.trim() ? Number(campaignMaxEmails) : undefined;
      const res = await api.scheduleGmailCampaign({
        accountId: campaignAccountId,
        pipelineId: campaignPipelineId,
        campaignName: campaignName.trim(),
        emailColumn: campaignEmailCol.trim() || undefined,
        subjectTemplate: campaignSubject,
        bodyTemplate: campaignBody,
        isHtml: campaignIsHtml,
        senderName: campaignSenderName.trim() || undefined,
        replyTo: campaignReplyTo.trim() || undefined,
        delaySeconds: Math.max(5, Number(campaignDelaySeconds) || 30),
        maxEmails: parsedMax && Number.isFinite(parsedMax) ? Math.floor(parsedMax) : undefined,
        skipAlreadySent: campaignSkipSent,
      });
      showToast(
        `Scheduled "${campaignName.trim()}" (${res.queuedCount} queued, cap ${res.appliedDailyCap}/day).`
      );
      setCampaignName('');
      await Promise.all([handleRefreshCampaigns(campaignAccountId), loadData()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to schedule campaign.');
    } finally {
      setSchedulingCampaign(false);
    }
  };

  const handleControlCampaign = async (
    action: 'pause' | 'resume' | 'cancel',
    campaignId: string
  ) => {
    if (!campaignAccountId) return;
    setControllingCampaignId(`${action}:${campaignId}`);
    try {
      await api.controlGmailCampaign(action, campaignAccountId, campaignId);
      showToast(`Campaign ${action} requested.`);
      await handleRefreshCampaigns(campaignAccountId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Failed to ${action} campaign.`);
    } finally {
      setControllingCampaignId(null);
    }
  };

  const handlePullBatchResults = async () => {
    const list =
      selectedResultAccountIds.size > 0
        ? accounts.filter((a) => selectedResultAccountIds.has(a.id))
        : accounts;
    if (list.length === 0) {
      showToast('Select or add at least one Gmail account.');
      return;
    }
    setPulling(true);
    const collected: PullResultRow[] = [];
    let failedAccts = 0;

    await runPool(list, 5, async (acct) => {
      try {
        const res = await api.pullGmailSyncResults({
          accountId: acct.id,
          pipelineId: resultsPipelineFilter || undefined,
        });
        (res.results || []).forEach((r) => {
          collected.push({ ...r, accountEmail: acct.email });
        });
      } catch {
        failedAccts++;
      }
    });

    setResults(collected);
    setPulling(false);
    showToast(
      `Loaded ${collected.length} result(s) across ${list.length - failedAccts}/${list.length} account(s).`
    );
  };

  const handleExportResultsCsv = () => {
    const lines = ['accountEmail,campaignId,pipelineId,recipient,status,reconcileStatus,sentAt,error'];
    results.forEach((r) => {
      lines.push(
        [
          r.accountEmail,
          r.campaignId,
          r.pipelineId,
          r.recipient,
          r.status,
          r.reconcileStatus || '',
          r.sentAt,
          r.error || '',
        ]
          .map(toCsvCell)
          .join(',')
      );
    });
    downloadText('ledgerops-gmail-results.csv', lines.join('\n'), 'text/csv;charset=utf-8;');
  };

  const toggleResultAccount = (id: string) => {
    setSelectedResultAccountIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1 overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => setTab('launch')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'launch'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Launch Campaign</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('results')}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'results'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Pull Send Results</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && onNavigateToAccounts && (
            <button
              type="button"
              onClick={onNavigateToAccounts}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Manage Accounts</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {loadError && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          {loadError}
        </div>
      )}

      {tab === 'launch' && (
        <div className="space-y-4">
          {enabledAccounts.length === 0 ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-xs text-slate-600 dark:text-slate-300 space-y-3">
              <p>
                {employeeRestricted
                  ? 'No enabled Gmail accounts are assigned to you yet. Ask an Admin to assign an account in Accounts & Security.'
                  : 'No enabled Gmail accounts configured yet. Add and verify an account in Accounts & Security → Manage Accounts.'}
              </p>
              {isAdmin && onNavigateToAccounts && (
                <button
                  type="button"
                  onClick={onNavigateToAccounts}
                  className="btn-brand-primary rounded-lg px-3.5 py-2 text-xs font-semibold"
                >
                  Open Accounts &amp; Security
                </button>
              )}
            </div>
          ) : (
            <>
              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Schedule Campaign
                    </h2>
                    <p className="text-[11px] text-slate-500">
                      Sent through your verified Apps Script account with zero browser credential exposure.
                    </p>
                  </div>
                  {selectedSenderAccount && (
                    <span className="text-[11px] text-slate-500">
                      Cap: <strong>{selectedSenderAccount.dailyLimit ?? 90}/day</strong> • Sent today:{' '}
                      <strong>{selectedSenderAccount.sentToday ?? 0}</strong> • Google left:{' '}
                      <strong>{selectedSenderAccount.lastQuota ?? '?'}</strong> • Effective remaining:{' '}
                      <strong className="text-emerald-600 dark:text-emerald-400">
                        {selectedSenderAccount.effectiveRemaining ?? selectedSenderAccount.lastQuota ?? '?'}
                      </strong>
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      Sender Account
                    </span>
                    <select
                      value={campaignAccountId}
                      onChange={(e) => setCampaignAccountId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                    >
                      {enabledAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name && a.name !== a.email ? `${a.name} — ${a.email}` : a.email}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      Pipeline
                    </span>
                    <select
                      value={campaignPipelineId}
                      onChange={(e) => setCampaignPipelineId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                    >
                      {summaries.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.rowCount} rows)
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    value={campaignName}
                    onChange={(e) => setCampaignName(e.target.value)}
                    placeholder="Campaign name"
                    className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                  <input
                    type="text"
                    value={campaignEmailCol}
                    onChange={(e) => setCampaignEmailCol(e.target.value)}
                    placeholder="Email column (auto)"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </div>

                <input
                  type="text"
                  value={campaignSubject}
                  onChange={(e) => setCampaignSubject(e.target.value)}
                  placeholder="Subject template (e.g. Quick question for {{Company}})"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />

                <textarea
                  rows={5}
                  value={campaignBody}
                  onChange={(e) => setCampaignBody(e.target.value)}
                  placeholder="Message body (supports {{column}} merge tags)..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <input
                    type="text"
                    value={campaignSenderName}
                    onChange={(e) => setCampaignSenderName(e.target.value)}
                    placeholder="Sender name (opt)"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                  />
                  <input
                    type="email"
                    value={campaignReplyTo}
                    onChange={(e) => setCampaignReplyTo(e.target.value)}
                    placeholder="Reply-To (opt)"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                  />
                  <input
                    type="number"
                    min={5}
                    max={3600}
                    value={campaignDelaySeconds}
                    onChange={(e) => setCampaignDelaySeconds(e.target.value)}
                    placeholder="Delay (sec)"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                  />
                  <input
                    type="number"
                    min={1}
                    max={2000}
                    value={campaignMaxEmails}
                    onChange={(e) => setCampaignMaxEmails(e.target.value)}
                    placeholder="Max emails (auto cap)"
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
                  />
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-600 dark:text-slate-300">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={campaignIsHtml}
                        onChange={(e) => setCampaignIsHtml(e.target.checked)}
                        className="accent-blue-600"
                      />
                      HTML email
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={campaignSkipSent}
                        onChange={(e) => setCampaignSkipSent(e.target.checked)}
                        className="accent-blue-600"
                      />
                      Skip already sent
                    </label>
                  </div>
                  <button
                    type="button"
                    disabled={schedulingCampaign || !campaignAccountId || !campaignPipelineId}
                    onClick={() => void handleScheduleCampaign()}
                    className="btn-brand-primary w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    {schedulingCampaign ? 'Scheduling...' : 'Launch Campaign'}
                  </button>
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Campaigns on Selected Account
                    {campaignsQuota !== null ? ` (${campaignsQuota} Google quota left)` : ''}
                  </span>
                  <button
                    type="button"
                    disabled={loadingCampaigns || !campaignAccountId}
                    onClick={() => void handleRefreshCampaigns()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingCampaigns ? 'animate-spin' : ''}`} aria-hidden="true" />
                    Load Campaigns
                  </button>
                </div>

                {campaignsList.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    Click &quot;Load Campaigns&quot; to inspect or control campaigns on this account.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[540px] text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800 text-slate-500">
                        <tr>
                          <th className="px-4 py-2.5 font-semibold">Campaign</th>
                          <th className="px-3 py-2.5 font-semibold">Status</th>
                          <th className="px-3 py-2.5 font-semibold">Progress</th>
                          <th className="px-4 py-2.5 font-semibold text-right">Controls</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {campaignsList.map((c, idx) => {
                          const cid = String(c.id || c.campaignId || idx);
                          const status = String(c.status || 'UNKNOWN').toUpperCase();
                          const sent = Number(c.sentCount ?? c.sent ?? 0);
                          const total = Number(c.totalQueued ?? c.total ?? 0);
                          return (
                            <tr key={cid}>
                              <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                                {String(c.name || cid)}
                              </td>
                              <td className="px-3 py-2.5">
                                <span
                                  className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${resultBadgeClasses(status)}`}
                                >
                                  {status}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                                {sent} / {total}
                              </td>
                              <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                                {status !== 'PAUSED' && status !== 'CANCELLED' && status !== 'COMPLETED' && (
                                  <button
                                    type="button"
                                    disabled={controllingCampaignId === `pause:${cid}`}
                                    onClick={() => void handleControlCampaign('pause', cid)}
                                    className="rounded border border-slate-200 dark:border-slate-700 px-2 py-0.5 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    Pause
                                  </button>
                                )}
                                {status === 'PAUSED' && (
                                  <button
                                    type="button"
                                    disabled={controllingCampaignId === `resume:${cid}`}
                                    onClick={() => void handleControlCampaign('resume', cid)}
                                    className="rounded border border-emerald-300 dark:border-emerald-800 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
                                  >
                                    Resume
                                  </button>
                                )}
                                {status !== 'CANCELLED' && status !== 'COMPLETED' && (
                                  <button
                                    type="button"
                                    disabled={controllingCampaignId === `cancel:${cid}`}
                                    onClick={() => void handleControlCampaign('cancel', cid)}
                                    className="rounded border border-red-200 dark:border-red-900/60 px-2 py-0.5 text-[11px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                                  >
                                    Cancel
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {tab === 'results' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={resultsPipelineFilter}
                  onChange={(e) => setResultsPipelineFilter(e.target.value)}
                  className="w-full sm:w-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  <option value="">All pipelines</option>
                  {summaries.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <span className="text-[11px] text-slate-500">
                  {selectedResultAccountIds.size} / {accounts.length} account(s) selected
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {results.length > 0 && (
                  <button
                    type="button"
                    onClick={handleExportResultsCsv}
                    className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" /> Export CSV
                  </button>
                )}
                <button
                  type="button"
                  disabled={pulling || accounts.length === 0}
                  onClick={() => void handlePullBatchResults()}
                  className="btn-brand-primary flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${pulling ? 'animate-spin' : ''}`} aria-hidden="true" />
                  {pulling ? 'Pulling...' : 'Pull Results'}
                </button>
              </div>
            </div>

            {accounts.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {accounts.map((a) => {
                  const checked = selectedResultAccountIds.has(a.id);
                  return (
                    <label
                      key={a.id}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] cursor-pointer ${
                        checked
                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-200'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleResultAccount(a.id)}
                        className="accent-blue-600"
                      />
                      <span>{a.name && a.name !== a.email ? a.name : a.email}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {results.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Click &quot;Pull Results&quot; to gather Sent / Failed / Unknown logs across your selected accounts.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
                <table className="w-full min-w-[680px] text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 text-slate-500">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold">Sender</th>
                      <th className="px-3 py-2.5 font-semibold">Recipient</th>
                      <th className="px-3 py-2.5 font-semibold">Status</th>
                      <th className="px-3 py-2.5 font-semibold">Reconcile</th>
                      <th className="px-3 py-2.5 font-semibold">Sent At</th>
                      <th className="px-3 py-2.5 font-semibold">Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {results.map((r, i) => (
                      <tr key={`${r.accountEmail}-${r.campaignId}-${r.rowId}-${i}`}>
                        <td className="px-3 py-2 text-slate-500">{r.accountEmail}</td>
                        <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{r.recipient}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${resultBadgeClasses(r.status)}`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          {r.reconcileStatus ? (
                            <span
                              className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${resultBadgeClasses(r.reconcileStatus)}`}
                            >
                              {r.reconcileStatus}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-500 whitespace-nowrap">
                          {r.sentAt ? new Date(r.sentAt).toLocaleString() : '—'}
                        </td>
                        <td className="px-3 py-2 text-slate-500">{r.error || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
