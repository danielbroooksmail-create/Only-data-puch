import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Mail,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client.ts';
import type { DashboardSection, PipelineSheetSummary } from '../types/management.ts';
import { showToast } from '../utils/toast.ts';
import { useScrollLock } from '../utils/useScrollLock.ts';
import {
  statusBadgeClasses,
  type BatchPushResult,
  type GmailAccountPublic,
} from './gmail/gmailSyncShared.ts';

interface GmailSyncModalProps {
  open: boolean;
  onClose: () => void;
  summaries: PipelineSheetSummary[];
  initialPipelineId?: string | null;
  onNavigateSection?: (section: DashboardSection) => void;
}

export function GmailSyncModal({
  open,
  onClose,
  summaries,
  initialPipelineId,
  onNavigateSection,
}: GmailSyncModalProps) {
  useScrollLock(open);

  const [accounts, setAccounts] = useState<GmailAccountPublic[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [employeeRestricted, setEmployeeRestricted] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedPipelineIds, setSelectedPipelineIds] = useState<Set<string>>(new Set());
  const [pushMode, setPushMode] = useState<'replace' | 'append'>('replace');
  const [distribution, setDistribution] = useState<'mirror' | 'split'>('split');
  const [search, setSearch] = useState('');
  const [pushing, setPushing] = useState(false);
  const [batchResults, setBatchResults] = useState<BatchPushResult[]>([]);

  const loadAccountsFromServer = useCallback(async () => {
    setLoadingAccounts(true);
    setLoadError(null);
    try {
      const res = await api.listGmailAccounts();
      setAccounts(res.accounts);
      setEmployeeRestricted(Boolean(res.restricted));
      setSelectedIds(new Set(res.accounts.filter((a) => a.enabled).map((a) => a.id)));
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setLoadError('Only Admin or authorized Editor roles can push pipelines to Gmail.');
      } else {
        setLoadError(err instanceof Error ? err.message : 'Failed to load Gmail accounts.');
      }
    } finally {
      setLoadingAccounts(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setBatchResults([]);
    void loadAccountsFromServer();
  }, [open, loadAccountsFromServer]);

  useEffect(() => {
    if (!open) return;
    if (initialPipelineId && summaries.some((s) => s.id === initialPipelineId)) {
      setSelectedPipelineIds(new Set([initialPipelineId]));
    } else if (summaries.length > 0) {
      setSelectedPipelineIds((prev) => {
        const valid = [...prev].filter((id) => summaries.some((s) => s.id === id));
        return valid.length > 0 ? new Set(valid) : new Set([summaries[0].id]);
      });
    }
  }, [open, initialPipelineId, summaries]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts
      .slice()
      .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email))
      .filter((a) => {
        if (!q) return true;
        return `${a.name || ''} ${a.email} ${a.group || ''} ${a.status}`.toLowerCase().includes(q);
      });
  }, [accounts, search]);

  if (!open) return null;

  const selectedEnabledAccounts = accounts.filter((a) => selectedIds.has(a.id) && a.enabled);
  const selectedPipelines = summaries.filter((s) => selectedPipelineIds.has(s.id));
  const totalSelectedRows = selectedPipelines.reduce((sum, s) => sum + s.rowCount, 0);

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const togglePipelineSelected = (id: string) => {
    setSelectedPipelineIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatchPush = async () => {
    if (selectedEnabledAccounts.length === 0) {
      showToast('Select at least one enabled Gmail account.');
      return;
    }
    if (selectedPipelines.length === 0) {
      showToast('Select at least one pipeline to push.');
      return;
    }
    setPushing(true);
    setBatchResults([]);
    try {
      const res = await api.pushPipelineBatchToGmail({
        accountIds: selectedEnabledAccounts.map((a) => a.id),
        sheetIds: selectedPipelines.map((s) => s.id),
        mode: pushMode,
        distribution,
      });
      setBatchResults(res.results);
      const okCount = res.results.filter((r) => r.ok).length;
      const failCount = res.results.length - okCount;
      const pipelineLabel =
        selectedPipelines.length > 1
          ? `${selectedPipelines.length} pipelines`
          : `"${res.pipelineName}"`;
      showToast(
        `Pushed ${pipelineLabel} (${res.distribution}) — ${okCount}/${res.results.length} succeeded${failCount ? `, ${failCount} failed` : ''}.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Batch push failed.');
    } finally {
      setPushing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Push Pipeline to Gmail"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[92dvh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 flex items-center justify-center shrink-0">
              <Mail className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Push Pipeline to Gmail
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Send pipeline leads to one or more connected Gmail accounts
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-5 space-y-4 text-xs">
          {loadError && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2.5 text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{loadError}</span>
            </div>
          )}

          {/* Quick links to moved dashboards */}
          {onNavigateSection && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 px-3.5 py-2.5">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">
                Campaigns, accounts, and setup live in dedicated sidebar dashboards.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateSection('campaigns');
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Send className="h-3 w-3" aria-hidden="true" /> Campaigns
                </button>
                {!employeeRestricted && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateSection('governance');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" /> Accounts &amp; Security
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Account picker */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-800 dark:text-slate-100">
                Target Gmail Accounts ({selectedEnabledAccounts.length} selected)
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter accounts..."
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-[11px]"
                />
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(new Set(filteredAccounts.filter((a) => a.enabled).map((a) => a.id)))
                  }
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 max-h-40 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {loadingAccounts ? (
                <div className="p-4 text-center text-slate-500">Loading accounts...</div>
              ) : filteredAccounts.length === 0 ? (
                <div className="p-4 text-center text-slate-500">
                  No Gmail accounts found. Add one in Accounts &amp; Security → Manage Accounts.
                </div>
              ) : (
                filteredAccounts.map((a) => (
                  <label
                    key={a.id}
                    className={`flex items-center justify-between gap-2 px-3 py-2 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                      !a.enabled ? 'opacity-50' : ''
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        disabled={!a.enabled}
                        checked={selectedIds.has(a.id)}
                        onChange={() => toggleSelected(a.id)}
                        className="accent-blue-600"
                      />
                      <span className="font-medium truncate">
                        {a.name && a.name !== a.email ? `${a.name} (${a.email})` : a.email}
                      </span>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${statusBadgeClasses(a.status)}`}>
                        {a.status}
                      </span>
                    </span>
                    <span className="text-[11px] text-slate-500 shrink-0">
                      {a.effectiveRemaining ?? a.lastQuota ?? '?'} left
                    </span>
                  </label>
                ))
              )}
            </div>
          </div>

          {/* Pipeline picker */}
          <div className="space-y-2">
            <span className="font-semibold text-slate-800 dark:text-slate-100">
              Select Pipeline(s) ({selectedPipelines.length} · {totalSelectedRows} rows)
            </span>
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
              {summaries.map((s) => {
                const checked = selectedPipelineIds.has(s.id);
                return (
                  <label
                    key={s.id}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 cursor-pointer ${
                      checked
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-200'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => togglePipelineSelected(s.id)}
                      className="accent-blue-600"
                    />
                    <span>
                      {s.name} ({s.rowCount})
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Push options */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-slate-600 dark:text-slate-300">Sync Mode</span>
              <select
                value={pushMode}
                onChange={(e) => setPushMode(e.target.value as 'replace' | 'append')}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              >
                <option value="replace">Replace (mirror current pipeline rows)</option>
                <option value="append">Append (add new rows only)</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-slate-600 dark:text-slate-300">Distribution</span>
              <select
                value={distribution}
                onChange={(e) => setDistribution(e.target.value as 'mirror' | 'split')}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              >
                <option value="split">Split rows evenly across selected accounts</option>
                <option value="mirror">Mirror all rows to every selected account</option>
              </select>
            </label>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={pushing || selectedEnabledAccounts.length === 0 || selectedPipelines.length === 0}
              onClick={() => void handleBatchPush()}
              className="btn-brand-primary w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              {pushing ? 'Pushing...' : 'Push Pipeline Now'}
            </button>
          </div>

          {batchResults.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
              {batchResults.map((r, i) => (
                <div key={`${r.email}-${r.pipelineId || ''}-${i}`} className="flex items-center justify-between gap-2 px-3 py-2">
                  <div className="min-w-0">
                    <span className="font-medium text-slate-900 dark:text-slate-100">{r.email}</span>
                    {r.pipelineName && (
                      <span className="ml-1.5 text-slate-500">· {r.pipelineName}</span>
                    )}
                    <div className="text-[11px] text-slate-500">
                      {r.ok
                        ? `${r.rowCount} rows synced${typeof r.inserted === 'number' ? ` (+${r.inserted} new, ${r.updated ?? 0} updated)` : ''}`
                        : r.error || 'Failed'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        r.ok
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                      }`}
                    >
                      {r.ok ? 'OK' : 'ERROR'}
                    </span>
                    {r.sheetUrl && (
                      <a
                        href={r.sheetUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-500 hover:text-blue-600"
                        title="Open Google Sheet"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
