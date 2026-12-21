import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Mail,
  Plus,
  Power,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, ApiError } from '../api/client.ts';
import type { PipelineSheetSummary } from '../types/management.ts';
import { showToast } from '../utils/toast.ts';
import { useScrollLock } from '../utils/useScrollLock.ts';

type GmailAccountStatus =
  | 'Connected'
  | 'Not verified'
  | 'Verification pending'
  | 'Authentication failed'
  | 'Network error'
  | 'Deployment error'
  | 'Disabled';

interface GmailAccountPublic {
  id: string;
  name?: string;
  email: string;
  group?: string;
  profile?: string;
  accountType?: 'free_gmail' | 'workspace';
  dailyLimit?: number;
  sentToday?: number;
  effectiveRemaining?: number | null;
  assignedUserIds?: string[];
  url?: string;
  secretMask?: string;
  hasToken?: boolean;
  enabled: boolean;
  status: GmailAccountStatus;
  verifiedEmail?: string;
  lastVerifiedAt?: string;
  lastError?: string;
  lastQuota: number | null;
  lastQuotaIsReliable?: boolean;
  sheetUrl?: string;
  sheetName?: string;
  activeTriggers?: number | null;
  scriptVersion?: string;
  createdAt?: string;
  updatedAt?: string;
  configRevision?: number;
}

interface DirectoryUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

interface LegacySavedTarget {
  id?: string;
  email: string;
  url: string;
  token: string;
  group?: string;
}

interface BatchPushResult {
  accountId?: string;
  email: string;
  pipelineId?: string;
  pipelineName?: string;
  ok: boolean;
  rowCount: number;
  inserted?: number;
  updated?: number;
  skipped?: number;
  deleted?: number;
  sheetUrl?: string;
  error?: string;
}

interface PullResultRow {
  accountEmail: string;
  campaignId: string;
  pipelineId: string;
  rowId: string;
  recipient: string;
  status: string;
  sentAt: string;
  error: string;
  reconcileStatus?: string;
}

const LEGACY_STORAGE_KEY = 'ledgerops-gmail-sync-targets';
const APPS_SCRIPT_URL_RE =
  /^https:\/\/script\.google\.com(?:\/a\/macros\/[A-Za-z0-9.-]+)?\/macros\/s\/[A-Za-z0-9_-]{10,}\/exec$/;

function loadLegacyTargets(): LegacySavedTarget[] {
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LegacySavedTarget =>
        Boolean(item) &&
        typeof item.email === 'string' &&
        typeof item.url === 'string' &&
        typeof item.token === 'string'
    );
  } catch {
    return [];
  }
}

function clearLegacyTargets(): void {
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

function validateAppsScriptUrlClient(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Web App URL is required.';
  if (!APPS_SCRIPT_URL_RE.test(trimmed)) {
    return 'URL must match https://script.google.com/macros/s/<deploymentId>/exec (no query string or editor URL).';
  }
  return null;
}

function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function toCsvCell(val: string): string {
  const safe = /^[\s\u00A0]*[=+\-@\t\r]/.test(val) ? `'${val}` : val;
  if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

function generateStrongSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function downloadText(filename: string, content: string, mime: string): void {
  downloadBlob(filename, new Blob([content], { type: mime }));
}

async function runPool<T>(
  items: T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

function statusBadgeClasses(status: GmailAccountStatus): string {
  switch (status) {
    case 'Connected':
      return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300';
    case 'Not verified':
    case 'Verification pending':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300';
    case 'Authentication failed':
    case 'Deployment error':
    case 'Network error':
      return 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300';
    case 'Disabled':
    default:
      return 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
  }
}

function resultBadgeClasses(status: string): string {
  const upper = status.toUpperCase();
  if (upper === 'SENT' || upper === 'CONFIRMED_SENT') {
    return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300';
  }
  if (upper === 'UNKNOWN_VERIFY' || upper === 'AMBIGUOUS' || upper === 'SENDING') {
    return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300';
  }
  if (upper === 'PENDING' || upper === 'NOT_FOUND') {
    return 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300';
  }
  if (upper === 'CANCELLED' || upper === 'SKIPPED') {
    return 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
  }
  return 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300';
}

interface GmailSyncModalProps {
  open: boolean;
  onClose: () => void;
  summaries: PipelineSheetSummary[];
  initialPipelineId?: string | null;
}

export function GmailSyncModal({
  open,
  onClose,
  summaries,
  initialPipelineId,
}: GmailSyncModalProps) {
  useScrollLock(open);

  const [tab, setTab] = useState<'push' | 'campaigns' | 'results' | 'accounts' | 'setup'>('push');
  const [accounts, setAccounts] = useState<GmailAccountPublic[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [encryptionKeyConfigured, setEncryptionKeyConfigured] = useState(true);
  const [adminRestricted, setAdminRestricted] = useState(false);
  const [employeeRestricted, setEmployeeRestricted] = useState(false);
  const [directoryUsers, setDirectoryUsers] = useState<DirectoryUser[]>([]);
  const [legacyTargets, setLegacyTargets] = useState<LegacySavedTarget[]>([]);
  const [migratingLegacy, setMigratingLegacy] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedPipelineIds, setSelectedPipelineIds] = useState<Set<string>>(new Set());
  const [resultsPipelineFilter, setResultsPipelineFilter] = useState('');
  const [pushMode, setPushMode] = useState<'replace' | 'append'>('replace');
  const [distribution, setDistribution] = useState<'mirror' | 'split'>('split');

  // Filtering (60+ accounts)
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('');

  // Add account / bulk import (Admin only)
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newGroup, setNewGroup] = useState('');
  const [newProfile, setNewProfile] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newToken, setNewToken] = useState('');
  const [newAccountType, setNewAccountType] = useState<'free_gmail' | 'workspace'>('free_gmail');
  const [newDailyLimit, setNewDailyLimit] = useState('90');
  const [newAssignedUserIds, setNewAssignedUserIds] = useState<string[]>([]);
  const [verifyOnSave, setVerifyOnSave] = useState(true);
  const [bulkText, setBulkText] = useState('');
  const [importMode, setImportMode] = useState<'skip' | 'merge' | 'overwrite'>('skip');
  const [importingBulk, setImportingBulk] = useState(false);
  const [importSummary, setImportSummary] = useState<{
    added: number;
    updated: number;
    skipped: number;
    failed: Array<{ email: string; error: string }>;
  } | null>(null);

  // Bulk quota & per-account access/quota editing (Admin only)
  const [customBulkQuota, setCustomBulkQuota] = useState('90');
  const [applyingBulkQuota, setApplyingBulkQuota] = useState(false);
  const [editingAccount, setEditingAccount] = useState<GmailAccountPublic | null>(null);
  const [editAccountName, setEditAccountName] = useState('');
  const [editAccountType, setEditAccountType] = useState<'free_gmail' | 'workspace'>('free_gmail');
  const [editDailyLimit, setEditDailyLimit] = useState('90');
  const [editAssignedIds, setEditAssignedIds] = useState<string[]>([]);
  const [savingAccountMeta, setSavingAccountMeta] = useState(false);

  // Server-proxied Launch Campaign tab (Admin & assigned Editors)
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

  // Batch verify & per-account busy state
  const [testingBatch, setTestingBatch] = useState(false);
  const [testProgress, setTestProgress] = useState('');
  const [busyAccountIds, setBusyAccountIds] = useState<Set<string>>(new Set());

  // Confirmation dialogs (no window.confirm)
  const [confirmExportOpen, setConfirmExportOpen] = useState(false);
  const [exportingBundle, setExportingBundle] = useState(false);
  const [pendingDeleteAccount, setPendingDeleteAccount] = useState<GmailAccountPublic | null>(null);

  // Push & Pull state
  const [pushing, setPushing] = useState(false);
  const [batchResults, setBatchResults] = useState<BatchPushResult[]>([]);
  const [pulling, setPulling] = useState(false);
  const [results, setResults] = useState<PullResultRow[]>([]);

  // Setup download state
  const [copiedScript, setCopiedScript] = useState(false);
  const [loadingScript, setLoadingScript] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);

  const loadAccountsFromServer = useCallback(async (keepSelection: boolean) => {
    setLoadingAccounts(true);
    setLoadError(null);
    try {
      const res = await api.listGmailAccounts();
      const isRestricted = Boolean(res.restricted);
      setAccounts(res.accounts);
      setEncryptionKeyConfigured(res.encryptionKeyConfigured);
      setEmployeeRestricted(isRestricted);
      setAdminRestricted(false);
      if (isRestricted) {
        setTab((prev) => (prev === 'accounts' || prev === 'setup' ? 'push' : prev));
      } else {
        api
          .getUserDirectory()
          .then((dir) => {
            if (dir.ok) setDirectoryUsers(dir.users);
          })
          .catch(() => {});
      }
      const enabledIds = res.accounts.filter((a) => a.enabled).map((a) => a.id);
      setSelectedIds((prev) => {
        if (keepSelection && prev.size > 0) {
          const valid = new Set(res.accounts.map((a) => a.id));
          return new Set([...prev].filter((id) => valid.has(id)));
        }
        return new Set(enabledIds);
      });
      setCampaignAccountId((prev) => {
        if (prev && res.accounts.some((a) => a.id === prev && a.enabled)) return prev;
        return enabledIds[0] || '';
      });
      if (res.accounts.length === 0 && !isRestricted) {
        setTab((prev) => (prev === 'setup' ? prev : 'accounts'));
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setAdminRestricted(true);
        setLoadError('Only Admin or authorized Editor roles can access Gmail Sync accounts.');
      } else {
        setLoadError(err instanceof Error ? err.message : 'Failed to load Gmail accounts.');
      }
    } finally {
      setLoadingAccounts(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setLegacyTargets(loadLegacyTargets());
    setBatchResults([]);
    setImportSummary(null);
    setConfirmExportOpen(false);
    setPendingDeleteAccount(null);
    void loadAccountsFromServer(false);
  }, [open, loadAccountsFromServer]);

  useEffect(() => {
    if (!open) return;
    if (initialPipelineId && summaries.some((s) => s.id === initialPipelineId)) {
      setSelectedPipelineIds(new Set([initialPipelineId]));
      setResultsPipelineFilter(initialPipelineId);
      setCampaignPipelineId(initialPipelineId);
    } else if (summaries.length > 0) {
      setSelectedPipelineIds((prev) => {
        const valid = [...prev].filter((id) => summaries.some((s) => s.id === id));
        return valid.length > 0 ? new Set(valid) : new Set([summaries[0].id]);
      });
      setCampaignPipelineId((prev) =>
        prev && summaries.some((s) => s.id === prev) ? prev : summaries[0].id
      );
    }
  }, [open, initialPipelineId, summaries]);

  const groups = useMemo(() => {
    const set = new Set<string>();
    accounts.forEach((a) => {
      if (a.group) set.add(a.group);
    });
    return Array.from(set).sort();
  }, [accounts]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts
      .slice()
      .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email))
      .filter((a) => {
        if (!employeeRestricted && groupFilter && (a.group || '') !== groupFilter) return false;
        if (q) {
          const hay = employeeRestricted
            ? `${a.name || ''} ${a.email} ${a.status}`.toLowerCase()
            : `${a.name || ''} ${a.email} ${a.group || ''} ${a.profile || ''} ${a.status} ${a.url || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
  }, [accounts, search, groupFilter, employeeRestricted]);

  const fleetQuota = useMemo(() => {
    let reliableTotal = 0;
    let effectiveTotal = 0;
    let verifiedEnabled = 0;
    let unverifiedEnabled = 0;
    let disabledCount = 0;
    let outdatedCount = 0;
    for (const a of accounts) {
      if (!a.enabled) {
        disabledCount++;
        continue;
      }
      if (typeof a.effectiveRemaining === 'number') {
        effectiveTotal += a.effectiveRemaining;
      }
      if ((a.lastQuotaIsReliable || employeeRestricted) && typeof a.lastQuota === 'number') {
        reliableTotal += a.lastQuota;
        verifiedEnabled++;
      } else {
        unverifiedEnabled++;
      }
      if (!employeeRestricted && a.scriptVersion && a.scriptVersion !== '2.1.1') {
        outdatedCount++;
      }
    }
    return {
      reliableTotal,
      effectiveTotal,
      verifiedEnabled,
      unverifiedEnabled,
      disabledCount,
      outdatedCount,
    };
  }, [accounts, employeeRestricted]);

  if (!open) return null;

  const selectedAccounts = accounts.filter((a) => selectedIds.has(a.id));
  const selectedEnabledAccounts = selectedAccounts.filter((a) => a.enabled);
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

  const selectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      filteredAccounts.forEach((a) => {
        if (a.enabled || tab === 'results') next.add(a.id);
      });
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const togglePipelineSelected = (id: string) => {
    setSelectedPipelineIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const setAccountBusy = (id: string, busy: boolean) => {
    setBusyAccountIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleMigrateLegacy = async () => {
    if (legacyTargets.length === 0) return;
    setMigratingLegacy(true);
    try {
      const res = await api.importGmailAccounts({
        accounts: legacyTargets.map((t) => ({
          email: t.email,
          url: t.url,
          token: t.token,
          group: t.group || 'General',
        })),
        mode: 'skip',
      });
      setAccounts(res.accounts);
      setEncryptionKeyConfigured(res.encryptionKeyConfigured);
      setSelectedIds(new Set(res.accounts.filter((a) => a.enabled).map((a) => a.id)));
      setImportSummary({
        added: res.added,
        updated: res.updated,
        skipped: res.skipped,
        failed: res.failed,
      });
      if (res.failed.length === 0) {
        clearLegacyTargets();
        setLegacyTargets([]);
        showToast(
          `Migrated ${res.added} account(s) to encrypted server store (${res.skipped} already existed). Legacy browser copy cleared.`
        );
      } else {
        showToast(
          `Migrated ${res.added} account(s); ${res.failed.length} failed. Legacy browser copy kept until resolved.`
        );
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setAdminRestricted(true);
        showToast('Only Admin users can migrate account credentials to the server store.');
      } else {
        showToast(err instanceof Error ? err.message : 'Migration failed.');
      }
    } finally {
      setMigratingLegacy(false);
    }
  };

  const handleAddAccount = async () => {
    const email = newEmail.trim().toLowerCase();
    const name = newName.trim();
    const url = newUrl.trim();
    const token = newToken.trim();
    const group = newGroup.trim() || 'General';
    const profile = newProfile.trim();
    const parsedLimit = Math.max(
      1,
      Math.min(2000, Number(newDailyLimit) || (newAccountType === 'workspace' ? 1500 : 90))
    );

    if (!email || !email.includes('@')) {
      showToast('Enter a valid Gmail address.');
      return;
    }
    const urlErr = validateAppsScriptUrlClient(url);
    if (urlErr) {
      showToast(urlErr);
      return;
    }
    if (token.length < 24 || /\s/.test(token)) {
      showToast('SECRET_TOKEN must be at least 24 characters with no spaces.');
      return;
    }

    setTestingBatch(true);
    try {
      const saved = await api.saveGmailAccount({
        name: name || email,
        email,
        url,
        token,
        group,
        profile,
        accountType: newAccountType,
        dailyLimit: parsedLimit,
        assignedUserIds: newAssignedUserIds,
        enabled: true,
        allowOverwrite: false,
      });
      setEncryptionKeyConfigured(saved.encryptionKeyConfigured);
      let finalAccount: GmailAccountPublic = saved.account;
      if (verifyOnSave) {
        try {
          const verified = await api.verifyGmailAccount(saved.account.id);
          finalAccount = verified.account;
          showToast(
            `Saved & verified ${finalAccount.email} (${verified.ping.remainingQuota ?? '?'} emails left today).`
          );
        } catch (verifyErr) {
          await loadAccountsFromServer(true);
          showToast(
            `Saved ${saved.account.email}, but verification failed: ${verifyErr instanceof Error ? verifyErr.message : 'Check deployment'}`
          );
          setNewName('');
          setNewEmail('');
          setNewGroup('');
          setNewProfile('');
          setNewUrl('');
          setNewToken('');
          setNewAssignedUserIds([]);
          return;
        }
      } else {
        showToast(`Saved ${finalAccount.email} (Not verified yet).`);
      }

      setAccounts((prev) =>
        [...prev.filter((a) => a.id !== finalAccount.id), finalAccount].sort((a, b) =>
          (a.name || a.email).localeCompare(b.name || b.email)
        )
      );
      setSelectedIds((prev) => new Set([...prev, finalAccount.id]));
      setNewName('');
      setNewEmail('');
      setNewGroup('');
      setNewProfile('');
      setNewUrl('');
      setNewToken('');
      setNewAssignedUserIds([]);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setAdminRestricted(true);
        showToast('Only Admin users can add or edit Gmail accounts.');
      } else {
        showToast(err instanceof Error ? err.message : 'Failed to save account.');
      }
    } finally {
      setTestingBatch(false);
    }
  };

  const handleBulkQuotaPreset = async (
    accountType: 'free_gmail' | 'workspace' | undefined,
    dailyLimit: number
  ) => {
    const targetIds =
      selectedIds.size > 0
        ? Array.from(selectedIds)
        : filteredAccounts.map((a) => a.id);
    if (targetIds.length === 0) {
      showToast('Select or filter at least one Gmail account first.');
      return;
    }
    const clamped = Math.max(1, Math.min(2000, Math.round(dailyLimit)));
    setApplyingBulkQuota(true);
    try {
      const res = await api.bulkUpdateGmailQuota({
        ids: targetIds,
        accountType,
        dailyLimit: clamped,
      });
      await loadAccountsFromServer(true);
      showToast(`Updated daily cap to ${clamped}/day on ${res.updatedCount} account(s).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update daily caps.');
    } finally {
      setApplyingBulkQuota(false);
    }
  };

  const openEditAccountMeta = (acct: GmailAccountPublic) => {
    setEditingAccount(acct);
    setEditAccountName(acct.name || acct.email);
    setEditAccountType(acct.accountType || 'free_gmail');
    setEditDailyLimit(
      String(acct.dailyLimit ?? (acct.accountType === 'workspace' ? 1500 : 90))
    );
    setEditAssignedIds(acct.assignedUserIds ?? []);
  };

  const handleSaveAccountMeta = async () => {
    if (!editingAccount) return;
    const clampedLimit = Math.max(1, Math.min(2000, Math.round(Number(editDailyLimit) || 90)));
    setSavingAccountMeta(true);
    try {
      const res = await api.updateGmailAccount(editingAccount.id, {
        name: editAccountName.trim() || editingAccount.email,
        accountType: editAccountType,
        dailyLimit: clampedLimit,
        assignedUserIds: editAssignedIds,
      });
      setAccounts((prev) =>
        prev.map((a) => (a.id === editingAccount.id ? res.account : a))
      );
      setEditingAccount(null);
      showToast(`Updated ${res.account.name || res.account.email} (cap ${clampedLimit}/day).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update account settings.');
    } finally {
      setSavingAccountMeta(false);
    }
  };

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
      await Promise.all([
        handleRefreshCampaigns(campaignAccountId),
        loadAccountsFromServer(true),
      ]);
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

  const handleBulkImport = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      showToast('Paste CSV, JSON, or a Sync Bundle first.');
      return;
    }

    let records: Array<{
      email: string;
      url: string;
      token?: string;
      group?: string;
      profile?: string;
      enabled?: boolean;
      sheetUrl?: string;
      sheetName?: string;
    }> = [];

    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed.accounts)
            ? parsed.accounts
            : Object.values(parsed);
        records = list.map((rec: Record<string, unknown>) => ({
          email: String(rec.email || '').trim().toLowerCase(),
          url: String(rec.url || '').trim(),
          token: rec.token ? String(rec.token).trim() : undefined,
          group: rec.group ? String(rec.group).trim() : undefined,
          profile: rec.profile ? String(rec.profile).trim() : undefined,
          enabled: typeof rec.enabled === 'boolean' ? rec.enabled : undefined,
          sheetUrl: rec.sheetUrl ? String(rec.sheetUrl).trim() : undefined,
          sheetName: rec.sheetName ? String(rec.sheetName).trim() : undefined,
        }));
      } catch {
        showToast('Invalid JSON or Sync Bundle format.');
        return;
      }
    } else {
      const rows = parseCsvLines(trimmed);
      if (rows.length === 0) return;
      const first = rows[0].map((c) => c.trim().toLowerCase());
      const hasHeader = first.includes('email') && first.includes('url');
      const startIdx = hasHeader ? 1 : 0;
      const eIdx = hasHeader ? first.indexOf('email') : 0;
      const uIdx = hasHeader ? first.indexOf('url') : 1;
      const tIdx = hasHeader ? first.indexOf('token') : 2;
      const gIdx = hasHeader ? first.indexOf('group') : 3;
      const pIdx = hasHeader ? first.indexOf('profile') : 4;
      records = rows.slice(startIdx).map((r) => ({
        email: String(r[eIdx] || '').trim().toLowerCase(),
        url: String(r[uIdx] || '').trim(),
        token: tIdx >= 0 && r[tIdx] ? String(r[tIdx]).trim() : undefined,
        group: gIdx >= 0 && r[gIdx] ? String(r[gIdx]).trim() : undefined,
        profile: pIdx >= 0 && r[pIdx] ? String(r[pIdx]).trim() : undefined,
      }));
    }

    if (records.length === 0) {
      showToast('No account rows found to import.');
      return;
    }

    setImportingBulk(true);
    try {
      const res = await api.importGmailAccounts({ accounts: records, mode: importMode });
      setAccounts(res.accounts);
      setEncryptionKeyConfigured(res.encryptionKeyConfigured);
      setSelectedIds(new Set(res.accounts.filter((a) => a.enabled).map((a) => a.id)));
      setImportSummary({
        added: res.added,
        updated: res.updated,
        skipped: res.skipped,
        failed: res.failed,
      });
      setBulkText('');
      showToast(
        `Import (${importMode}): +${res.added} added, ${res.updated} updated, ${res.skipped} skipped, ${res.failed.length} failed.`
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setAdminRestricted(true);
        showToast('Only Admin users can bulk-import Gmail accounts.');
      } else {
        showToast(err instanceof Error ? err.message : 'Bulk import failed.');
      }
    } finally {
      setImportingBulk(false);
    }
  };

  const handleVerifySingle = async (account: GmailAccountPublic) => {
    setAccountBusy(account.id, true);
    try {
      const res = await api.verifyGmailAccount(account.id);
      setAccounts((prev) => prev.map((a) => (a.id === account.id ? res.account : a)));
      showToast(
        `Verified ${account.email}: ${res.ping.remainingQuota ?? '?'} left today (v${res.ping.version || '?'}).`
      );
    } catch (err) {
      await loadAccountsFromServer(true);
      showToast(
        `${account.email}: ${err instanceof Error ? err.message : 'Verification failed.'}`
      );
    } finally {
      setAccountBusy(account.id, false);
    }
  };

  const handleToggleEnabled = async (account: GmailAccountPublic) => {
    setAccountBusy(account.id, true);
    try {
      const res = await api.updateGmailAccount(account.id, { enabled: !account.enabled });
      setAccounts((prev) => prev.map((a) => (a.id === account.id ? res.account : a)));
      if (!res.account.enabled) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(account.id);
          return next;
        });
      }
      showToast(`${account.email} ${res.account.enabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setAdminRestricted(true);
        showToast('Only Admin users can enable or disable Gmail accounts.');
      } else {
        showToast(err instanceof Error ? err.message : 'Failed to update account.');
      }
    } finally {
      setAccountBusy(account.id, false);
    }
  };

  const handleConfirmDeleteAccount = async () => {
    const target = pendingDeleteAccount;
    if (!target) return;
    setAccountBusy(target.id, true);
    try {
      await api.deleteGmailAccount(target.id);
      setAccounts((prev) => prev.filter((a) => a.id !== target.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(target.id);
        return next;
      });
      setPendingDeleteAccount(null);
      showToast(`Removed ${target.email}.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setAdminRestricted(true);
        showToast('Only Admin users can remove Gmail accounts.');
      } else {
        showToast(err instanceof Error ? err.message : 'Failed to remove account.');
      }
    } finally {
      setAccountBusy(target.id, false);
    }
  };

  const handleBatchHealthCheck = async () => {
    const list = filteredAccounts.filter((a) => a.enabled);
    if (list.length === 0) {
      showToast('No enabled accounts in the current filter.');
      return;
    }
    setTestingBatch(true);
    let done = 0;
    let ok = 0;
    let failed = 0;
    let quota = 0;

    setTestProgress(`Verifying 0 / ${list.length} enabled account(s) (5 parallel)...`);
    await runPool(list, 5, async (acct) => {
      try {
        const res = await api.verifyGmailAccount(acct.id);
        quota += Number(res.ping.remainingQuota || 0);
        ok++;
      } catch {
        failed++;
      } finally {
        done++;
        setTestProgress(
          `Verified ${done} / ${list.length} • ${ok} connected (${quota.toLocaleString()} quota left) • ${failed} error(s)`
        );
      }
    });

    await loadAccountsFromServer(true);
    setTestingBatch(false);
    showToast(`Verification complete: ${ok} connected, ${failed} failed.`);
  };

  const handleConfirmExportBundle = async () => {
    setExportingBundle(true);
    try {
      const ids = selectedIds.size > 0 ? Array.from(selectedIds) : undefined;
      const blob = await api.exportGmailSyncBundle(ids);
      downloadBlob('ledgerops-gmail-sync-bundle-v2.1.json', blob);
      setConfirmExportOpen(false);
      showToast('Exported Sync Bundle v2.1. Import into Chrome Extension, then delete the file.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setAdminRestricted(true);
        showToast('Only Admin users can export credential Sync Bundles.');
      } else {
        showToast(err instanceof Error ? err.message : 'Failed to export Sync Bundle.');
      }
    } finally {
      setExportingBundle(false);
    }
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
        selectedPipelines.length > 1 ? `${selectedPipelines.length} pipelines` : `"${res.pipelineName}"`;
      showToast(
        `Pushed ${pipelineLabel} (${res.distribution}) — ${okCount}/${res.results.length} succeeded${failCount ? `, ${failCount} failed` : ''}.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Batch push failed.');
    } finally {
      setPushing(false);
    }
  };

  const handlePullBatchResults = async () => {
    const list = selectedAccounts.length > 0 ? selectedAccounts : filteredAccounts;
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

  const handleCopyScript = async () => {
    setLoadingScript(true);
    try {
      const code = await api.getGmailAppsScriptCode();
      await navigator.clipboard.writeText(code);
      setCopiedScript(true);
      showToast('Copied Apps Script Code.gs v2.1.1 to clipboard.');
      setTimeout(() => setCopiedScript(false), 2500);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to copy script.');
    } finally {
      setLoadingScript(false);
    }
  };

  const handleDownloadExtensionZip = async () => {
    setDownloadingZip(true);
    try {
      const res = await fetch('/api/gmail-sync/extension.zip', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'X-Requested-With': 'LedgerOps' },
        cache: 'no-store',
      });
      if (!res.ok) {
        throw new Error(`Download failed (HTTP ${res.status}).`);
      }
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (
        bytes.length < 100 ||
        bytes[0] !== 0x50 ||
        bytes[1] !== 0x4b ||
        bytes[2] !== 0x03 ||
        bytes[3] !== 0x04
      ) {
        throw new Error('Server did not return a valid ZIP archive. Please retry.');
      }
      downloadBlob(
        'ledgerops-gmail-extension.zip',
        new Blob([bytes], { type: 'application/zip' })
      );
      showToast(
        `Downloaded ledgerops-gmail-extension.zip v2.1.1 (${Math.round(bytes.length / 1024)} KB).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to download extension ZIP.');
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleDownloadScriptFile = async () => {
    try {
      const code = await api.getGmailAppsScriptCode();
      downloadText('Code.gs', code, 'text/plain;charset=utf-8;');
      showToast('Downloaded Code.gs v2.1.1.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to download Code.gs.');
    }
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="gmail-sync-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 dark:bg-blue-600 text-white">
              <Mail className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="gmail-sync-modal-title"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                {employeeRestricted
                  ? 'Gmail Campaigns'
                  : 'Gmail Sync & Serverless Scheduler v2.1 (60+ Accounts)'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {employeeRestricted
                  ? `${accounts.length} assigned account(s) • Available quota: ${fleetQuota.effectiveTotal.toLocaleString()}`
                  : `${accounts.length} account(s) • Google quota left: ${fleetQuota.reliableTotal.toLocaleString()} (${fleetQuota.verifiedEnabled} verified${fleetQuota.unverifiedEnabled > 0 ? `, ${fleetQuota.unverifiedEnabled} unverified` : ''}${fleetQuota.disabledCount > 0 ? `, ${fleetQuota.disabledCount} disabled` : ''})`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Gmail Sync modal"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800 px-5 pt-2">
          {(
            employeeRestricted
              ? ([
                  ['push', `Push Pipeline (${selectedEnabledAccounts.length} selected)`],
                  ['campaigns', 'Launch Campaign'],
                  ['results', 'Pull Send Results'],
                ] as const)
              : ([
                  ['push', `Push Pipeline (${selectedEnabledAccounts.length} selected)`],
                  ['campaigns', 'Launch Campaign'],
                  ['results', 'Pull Send Results'],
                  ['accounts', `Manage Accounts (${accounts.length})`],
                  ['setup', 'Extension & Script Setup'],
                ] as const)
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`border-b-2 px-3 py-2 text-xs font-semibold transition-colors ${
                tab === id
                  ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="max-h-[72vh] overflow-y-auto px-5 py-4 space-y-4">
          {/* Security / Migration / Error Banners (Admin only) */}
          {!employeeRestricted && !encryptionKeyConfigured && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
              <div>
                <strong>Temporary encryption key in use.</strong> Set{' '}
                <code className="font-mono">INTEGRATIONS_ENCRYPTION_KEY</code> in Settings → Secrets
                so encrypted Gmail tokens survive server restarts.
              </div>
            </div>
          )}

          {!employeeRestricted && fleetQuota.outdatedCount > 0 && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600" />
              <span>
                {fleetQuota.outdatedCount} connected account(s) report an older Apps Script version.
                Open <strong>Extension &amp; Script Setup</strong> to upgrade to <strong>Code.gs v2.1.1</strong>.
              </span>
            </div>
          )}

          {!employeeRestricted && legacyTargets.length > 0 && !adminRestricted && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/80 dark:bg-blue-950/30 px-3.5 py-2.5 text-xs text-blue-900 dark:text-blue-200">
              <div>
                <strong>{legacyTargets.length} legacy browser account(s) detected</strong> in
                localStorage. Migrate them into the encrypted server store (existing server accounts
                will not be overwritten).
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={migratingLegacy}
                  onClick={() => void handleMigrateLegacy()}
                  className="btn-brand-primary rounded-lg px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50"
                >
                  {migratingLegacy ? 'Migrating...' : 'Migrate to Server Store'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    clearLegacyTargets();
                    setLegacyTargets([]);
                    showToast('Cleared legacy browser accounts.');
                  }}
                  className="rounded-lg border border-blue-300 dark:border-blue-800 px-2.5 py-1.5 text-[11px] font-medium hover:bg-blue-100/60 dark:hover:bg-blue-900/30"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {loadError && (
            <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
              {loadError}
            </div>
          )}

          {/* Shared Filter / Account Checklist Bar for Push & Results */}
          {(tab === 'push' || tab === 'results') && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={
                      employeeRestricted ? 'Filter assigned accounts...' : 'Filter 60+ accounts...'
                    }
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                  />
                  {!employeeRestricted && (
                    <select
                      value={groupFilter}
                      onChange={(e) => setGroupFilter(e.target.value)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                    >
                      <option value="">All groups</option>
                      {groups.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={selectAllFiltered}
                    className="font-semibold text-blue-600 hover:underline"
                  >
                    Select filtered
                  </button>
                  <span className="text-slate-300 dark:text-slate-700">|</span>
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="font-medium text-slate-500 hover:underline"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {loadingAccounts ? (
                <div className="text-xs text-slate-500 py-2">Loading accounts...</div>
              ) : filteredAccounts.length === 0 ? (
                <div className="text-xs text-slate-500 py-2">
                  {employeeRestricted ? (
                    'No Gmail accounts are assigned to you yet. Ask an Admin to assign an account.'
                  ) : (
                    <>
                      No accounts match. Open <strong>Manage Accounts</strong> to add or import
                      Gmail accounts.
                    </>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-40 overflow-y-auto pr-1">
                  {filteredAccounts.map((a) => (
                    <label
                      key={a.id}
                      className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer transition-colors ${
                        !a.enabled ? 'opacity-55' : ''
                      } ${
                        selectedIds.has(a.id)
                          ? 'border-blue-500/60 bg-blue-50/70 dark:bg-blue-950/30'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={selectedIds.has(a.id)}
                        disabled={tab === 'push' && !a.enabled}
                        onChange={() => toggleSelected(a.id)}
                        className="accent-blue-600"
                      />
                      <span
                        className="truncate flex-1 min-w-0"
                        title={`${a.name ? `${a.name} — ` : ''}${a.email} (${a.status})`}
                      >
                        {a.name && a.name !== a.email ? (
                          <>
                            <span className="font-medium">{a.name}</span>{' '}
                            <span className="text-[10px] text-slate-500">({a.email})</span>
                          </>
                        ) : (
                          a.email
                        )}
                      </span>
                      <span
                        className={`rounded px-1 py-0.5 text-[9px] font-semibold shrink-0 ${statusBadgeClasses(a.status)}`}
                        title={
                          typeof a.effectiveRemaining === 'number'
                            ? `Effective remaining: ${a.effectiveRemaining} (Google: ${a.lastQuota ?? '?'}, Cap: ${a.dailyLimit ?? '?'})`
                            : a.lastError || a.status
                        }
                      >
                        {typeof a.effectiveRemaining === 'number'
                          ? `${a.effectiveRemaining}`
                          : a.lastQuotaIsReliable && typeof a.lastQuota === 'number'
                            ? `${a.lastQuota}`
                            : a.status === 'Connected'
                              ? 'OK'
                              : a.status === 'Disabled'
                                ? 'OFF'
                                : '!'}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* PUSH TAB */}
          {tab === 'push' && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    Pipelines to Push ({selectedPipelines.length} selected)
                  </span>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSelectedPipelineIds(new Set(summaries.map((s) => s.id)))}
                      className="font-semibold text-blue-600 hover:underline"
                    >
                      All
                    </button>
                    <span className="text-slate-300 dark:text-slate-700">|</span>
                    <button
                      type="button"
                      onClick={() => setSelectedPipelineIds(new Set())}
                      className="font-medium text-slate-500 hover:underline"
                    >
                      None
                    </button>
                  </div>
                </div>
                {summaries.length === 0 ? (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs text-slate-500">
                    No pipelines available.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-28 overflow-y-auto">
                    {summaries.map((s) => (
                      <label
                        key={s.id}
                        className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                          selectedPipelineIds.has(s.id)
                            ? 'border-blue-500/60 bg-blue-50/70 dark:bg-blue-950/30'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={selectedPipelineIds.has(s.id)}
                          onChange={() => togglePipelineSelected(s.id)}
                          className="accent-blue-600"
                        />
                        <span className="truncate flex-1">{s.name}</span>
                        <span className="text-[10px] font-mono text-slate-500 shrink-0">
                          {s.rowCount}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Distribution Across Accounts
                  </span>
                  <select
                    value={distribution}
                    onChange={(e) => setDistribution(e.target.value as 'mirror' | 'split')}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                  >
                    <option value="split">Auto-Split Evenly (no duplicate leads)</option>
                    <option value="mirror">Mirror All Rows to Every Account</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Sheet Write Mode
                  </span>
                  <select
                    value={pushMode}
                    onChange={(e) => setPushMode(e.target.value as 'replace' | 'append')}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                  >
                    <option value="replace">Replace rows in Sheet</option>
                    <option value="append">Append &amp; deduplicate by _rowId</option>
                  </select>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {selectedPipelines.length > 0 && selectedEnabledAccounts.length > 0
                    ? distribution === 'split'
                      ? `~${Math.ceil(totalSelectedRows / selectedEnabledAccounts.length)} row(s) per account (${totalSelectedRows} total across ${selectedPipelines.length} pipeline(s) ÷ ${selectedEnabledAccounts.length} account(s))`
                      : `${totalSelectedRows} row(s) mirrored to each of ${selectedEnabledAccounts.length} account(s)`
                    : 'Tokens stay encrypted on the server; hidden columns for your role are excluded.'}
                </span>
                <button
                  type="button"
                  disabled={pushing || selectedEnabledAccounts.length === 0 || selectedPipelines.length === 0}
                  onClick={() => void handleBatchPush()}
                  className="btn-brand-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {pushing
                    ? `Pushing to ${selectedEnabledAccounts.length} accounts...`
                    : `Push to ${selectedEnabledAccounts.length} Account(s)`}
                </button>
              </div>

              {batchResults.length > 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 max-h-52 overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Account</th>
                        <th className="px-3 py-2 font-semibold">Pipeline</th>
                        <th className="px-3 py-2 font-semibold">Status</th>
                        <th className="px-3 py-2 font-semibold">Sync Stats</th>
                        <th className="px-3 py-2 font-semibold">Detail</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {batchResults.map((r, i) => (
                        <tr key={`${r.email}-${r.pipelineId || i}`}>
                          <td className="px-3 py-1.5 font-medium">{r.email}</td>
                          <td className="px-3 py-1.5 text-slate-500">{r.pipelineName || '—'}</td>
                          <td className="px-3 py-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                r.ok
                                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                              }`}
                            >
                              {r.ok ? 'SYNCED' : 'FAILED'}
                            </span>
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                            {r.ok
                              ? `+${r.inserted ?? r.rowCount} / ~${r.updated ?? 0} / =${r.skipped ?? 0}${
                                  r.deleted ? ` / -${r.deleted}` : ''
                                }`
                              : r.rowCount}
                          </td>
                          <td className="px-3 py-1.5 text-slate-500">
                            {r.ok && r.sheetUrl ? (
                              <a
                                href={r.sheetUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-blue-600 hover:underline"
                              >
                                Sheet <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              r.error || 'OK'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* LAUNCH CAMPAIGN TAB (Server-proxied for Admins & assigned Employees) */}
          {tab === 'campaigns' && (
            <div className="space-y-4">
              {accounts.filter((a) => a.enabled).length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4 text-xs text-slate-600 dark:text-slate-300">
                  {employeeRestricted
                    ? 'No enabled Gmail accounts are assigned to you yet. Ask an Admin to assign an account.'
                    : 'Add and enable at least one Gmail account in Manage Accounts first.'}
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                        Schedule Campaign (Zero credential exposure)
                      </span>
                      {(() => {
                        const acct = accounts.find((a) => a.id === campaignAccountId);
                        if (!acct) return null;
                        return (
                          <span className="text-[11px] text-slate-500">
                            Cap: <strong>{acct.dailyLimit ?? 90}/day</strong> • Sent today:{' '}
                            <strong>{acct.sentToday ?? 0}</strong> • Google left:{' '}
                            <strong>{acct.lastQuota ?? '?'}</strong> • Effective remaining:{' '}
                            <strong className="text-emerald-600 dark:text-emerald-400">
                              {acct.effectiveRemaining ?? acct.lastQuota ?? '?'}
                            </strong>
                          </span>
                        );
                      })()}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                          Sender Account (Name &amp; Email)
                        </span>
                        <select
                          value={campaignAccountId}
                          onChange={(e) => setCampaignAccountId(e.target.value)}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                        >
                          {accounts
                            .filter((a) => a.enabled)
                            .map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name && a.name !== a.email
                                  ? `${a.name} — ${a.email}`
                                  : a.email}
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
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                        >
                          {summaries.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({s.rowCount} rows)
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <input
                        type="text"
                        value={campaignName}
                        onChange={(e) => setCampaignName(e.target.value)}
                        placeholder="Campaign name"
                        className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                      />
                      <input
                        type="text"
                        value={campaignEmailCol}
                        onChange={(e) => setCampaignEmailCol(e.target.value)}
                        placeholder="Email column (auto)"
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                      />
                    </div>

                    <input
                      type="text"
                      value={campaignSubject}
                      onChange={(e) => setCampaignSubject(e.target.value)}
                      placeholder="Subject template (e.g. Quick question for {{Company}})"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                    />

                    <textarea
                      rows={4}
                      value={campaignBody}
                      onChange={(e) => setCampaignBody(e.target.value)}
                      placeholder="Message body (supports {{column}} merge tags)..."
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                    />

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <input
                        type="text"
                        value={campaignSenderName}
                        onChange={(e) => setCampaignSenderName(e.target.value)}
                        placeholder="Sender name (opt)"
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                      />
                      <input
                        type="email"
                        value={campaignReplyTo}
                        onChange={(e) => setCampaignReplyTo(e.target.value)}
                        placeholder="Reply-To (opt)"
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                      />
                      <input
                        type="number"
                        min={5}
                        max={3600}
                        value={campaignDelaySeconds}
                        onChange={(e) => setCampaignDelaySeconds(e.target.value)}
                        placeholder="Delay (sec)"
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                      />
                      <input
                        type="number"
                        min={1}
                        max={2000}
                        value={campaignMaxEmails}
                        onChange={(e) => setCampaignMaxEmails(e.target.value)}
                        placeholder="Max emails (auto cap)"
                        className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-4 text-[11px] text-slate-600 dark:text-slate-300">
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
                        className="btn-brand-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50"
                      >
                        <Send className="h-3.5 w-3.5" />
                        {schedulingCampaign ? 'Scheduling...' : 'Launch Campaign'}
                      </button>
                    </div>
                  </div>

                  {/* Active Campaigns for Selected Account */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                        Campaigns on Selected Account
                        {campaignsQuota !== null ? ` (${campaignsQuota} Google quota left)` : ''}
                      </span>
                      <button
                        type="button"
                        disabled={loadingCampaigns || !campaignAccountId}
                        onClick={() => void handleRefreshCampaigns()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3 w-3 ${loadingCampaigns ? 'animate-spin' : ''}`} />
                        Load Campaigns
                      </button>
                    </div>

                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 max-h-52 overflow-auto">
                      {campaignsList.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-500">
                          Click &quot;Load Campaigns&quot; to inspect or control campaigns on this
                          account.
                        </div>
                      ) : (
                        <table className="w-full text-left text-xs">
                          <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 text-slate-500">
                            <tr>
                              <th className="px-3 py-2 font-semibold">Campaign</th>
                              <th className="px-3 py-2 font-semibold">Status</th>
                              <th className="px-3 py-2 font-semibold">Progress</th>
                              <th className="px-3 py-2 font-semibold text-right">Controls</th>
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
                                  <td className="px-3 py-2 font-medium">
                                    {String(c.name || cid)}
                                  </td>
                                  <td className="px-3 py-2">
                                    <span
                                      className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${resultBadgeClasses(status)}`}
                                    >
                                      {status}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                                    {sent} / {total}
                                  </td>
                                  <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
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
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* RESULTS TAB */}
          {tab === 'results' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                  value={resultsPipelineFilter}
                  onChange={(e) => setResultsPipelineFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                >
                  <option value="">All pipelines</option>
                  {summaries.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-2">
                  {results.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExportResultsCsv}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <Download className="h-3.5 w-3.5" /> Export CSV
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={pulling}
                    onClick={() => void handlePullBatchResults()}
                    className="btn-brand-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${pulling ? 'animate-spin' : ''}`} />
                    {pulling ? 'Pulling...' : 'Pull Results'}
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 max-h-60 overflow-auto">
                {results.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    Click &quot;Pull Results&quot; to gather Sent / Failed / Unknown logs across your selected accounts.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Sender</th>
                        <th className="px-3 py-2 font-semibold">Recipient</th>
                        <th className="px-3 py-2 font-semibold">Status</th>
                        <th className="px-3 py-2 font-semibold">Reconcile</th>
                        <th className="px-3 py-2 font-semibold">Sent At</th>
                        <th className="px-3 py-2 font-semibold">Note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {results.map((r, i) => (
                        <tr key={`${r.accountEmail}-${r.campaignId}-${r.rowId}-${i}`}>
                          <td className="px-3 py-1.5 text-slate-500">{r.accountEmail}</td>
                          <td className="px-3 py-1.5 font-medium">{r.recipient}</td>
                          <td className="px-3 py-1.5">
                            <span
                              className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${resultBadgeClasses(r.status)}`}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td className="px-3 py-1.5">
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
                          <td className="px-3 py-1.5 text-slate-500 whitespace-nowrap">
                            {r.sentAt ? new Date(r.sentAt).toLocaleString() : '—'}
                          </td>
                          <td className="px-3 py-1.5 text-slate-500">{r.error || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* MANAGE ACCOUNTS TAB (ADMIN ONLY - ENCRYPTED SERVER STORE) */}
          {tab === 'accounts' && !employeeRestricted && (
            <div className="space-y-4">
              {adminRestricted && (
                <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                  Admin role required to add, edit, disable, delete, import, or export Gmail account credentials.
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-3.5 space-y-2.5">
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Add Single Account (AES-256-GCM Encrypted)
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Account Name (shown to staff)"
                      className="col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                    />
                    <select
                      value={newAccountType}
                      onChange={(e) => {
                        const next = e.target.value as 'free_gmail' | 'workspace';
                        setNewAccountType(next);
                        setNewDailyLimit(next === 'workspace' ? '1500' : '90');
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-xs"
                      aria-label="Account type"
                    >
                      <option value="free_gmail">Free Gmail</option>
                      <option value="workspace">Workspace</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="email"
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      placeholder="sales1@gmail.com"
                      className="col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="number"
                      min={1}
                      max={2000}
                      value={newDailyLimit}
                      onChange={(e) => setNewDailyLimit(e.target.value)}
                      placeholder="Daily cap"
                      title="Daily send cap (Free Gmail ~100/day, Workspace ~1500/day)"
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="url"
                      value={newUrl}
                      onChange={(e) => setNewUrl(e.target.value)}
                      placeholder="https://script.google.com/macros/s/.../exec"
                      className="col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                    />
                    <input
                      type="text"
                      value={newGroup}
                      onChange={(e) => setNewGroup(e.target.value)}
                      placeholder="Group"
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="password"
                      value={newToken}
                      onChange={(e) => setNewToken(e.target.value)}
                      placeholder="SECRET_TOKEN (24+ chars)"
                      minLength={24}
                      className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const secret = generateStrongSecret();
                        setNewToken(secret);
                        void navigator.clipboard?.writeText(secret).catch(() => {});
                        showToast('Generated 32-byte secret & copied to clipboard!');
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                      title="Generate 32-byte random secret"
                    >
                      Generate
                    </button>
                  </div>
                  {directoryUsers.length > 0 && (
                    <div className="space-y-1">
                      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        Assign to employees (they see Name &amp; Email only)
                      </span>
                      <div className="flex flex-wrap gap-1.5 max-h-16 overflow-y-auto">
                        {directoryUsers.map((u) => {
                          const checked = newAssignedUserIds.includes(u.id);
                          return (
                            <label
                              key={u.id}
                              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] cursor-pointer ${
                                checked
                                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setNewAssignedUserIds((prev) =>
                                    prev.includes(u.id)
                                      ? prev.filter((id) => id !== u.id)
                                      : [...prev, u.id]
                                  )
                                }
                                className="accent-blue-600"
                              />
                              {u.name}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={verifyOnSave}
                        onChange={(e) => setVerifyOnSave(e.target.checked)}
                        className="accent-blue-600"
                      />
                      Verify immediately after saving
                    </label>
                    <button
                      type="button"
                      disabled={testingBatch || adminRestricted}
                      onClick={() => void handleAddAccount()}
                      className="btn-brand-primary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" /> Save Account
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      Bulk Import / Sync Bundle v2.1
                    </span>
                    <div className="flex gap-1.5">
                      <label className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px] font-medium cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800">
                        <Upload className="h-3 w-3" /> File
                        <input
                          type="file"
                          accept=".csv,.json,text/csv,application/json"
                          hidden
                          disabled={adminRestricted}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            const r = new FileReader();
                            r.onload = () => void handleBulkImport(String(r.result || ''));
                            r.readAsText(f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        disabled={adminRestricted || accounts.length === 0}
                        onClick={() => setConfirmExportOpen(true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-2 py-1 text-[11px] font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100 disabled:opacity-50"
                      >
                        <Download className="h-3 w-3" /> Export Sync Bundle
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={3}
                    value={bulkText}
                    onChange={(e) => setBulkText(e.target.value)}
                    placeholder={'email,url,token,group,profile\nsales1@gmail.com,https://script.google.com/macros/s/.../exec,secret24chars...,Group A,Profile 1'}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-mono"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <select
                      value={importMode}
                      onChange={(e) => setImportMode(e.target.value as 'skip' | 'merge' | 'overwrite')}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px]"
                      aria-label="Duplicate import mode"
                    >
                      <option value="skip">Existing: Skip (safest)</option>
                      <option value="merge">Existing: Merge metadata only</option>
                      <option value="overwrite">Existing: Overwrite URL/token</option>
                    </select>
                    <button
                      type="button"
                      disabled={importingBulk || adminRestricted}
                      onClick={() => void handleBulkImport(bulkText)}
                      className="btn-brand-primary rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                    >
                      {importingBulk ? 'Importing...' : 'Import Accounts'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Bulk Daily Send Cap Presets */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 px-3.5 py-2.5 text-xs">
                <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                  Bulk Quota Preset ({selectedIds.size > 0 ? `${selectedIds.size} selected` : `${filteredAccounts.length} filtered`}):
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={applyingBulkQuota || adminRestricted}
                    onClick={() => void handleBulkQuotaPreset('free_gmail', 90)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-medium hover:border-blue-500 disabled:opacity-50"
                  >
                    Free Gmail (90/day)
                  </button>
                  <button
                    type="button"
                    disabled={applyingBulkQuota || adminRestricted}
                    onClick={() => void handleBulkQuotaPreset('workspace', 1000)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-medium hover:border-blue-500 disabled:opacity-50"
                  >
                    Workspace (1000/day)
                  </button>
                  <button
                    type="button"
                    disabled={applyingBulkQuota || adminRestricted}
                    onClick={() => void handleBulkQuotaPreset('workspace', 1500)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-medium hover:border-blue-500 disabled:opacity-50"
                  >
                    Workspace (1500/day)
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={2000}
                    value={customBulkQuota}
                    onChange={(e) => setCustomBulkQuota(e.target.value)}
                    aria-label="Custom daily send cap"
                    className="w-16 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11px]"
                  />
                  <button
                    type="button"
                    disabled={applyingBulkQuota || adminRestricted}
                    onClick={() => void handleBulkQuotaPreset(undefined, Number(customBulkQuota) || 90)}
                    className="btn-brand-primary rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                  >
                    Apply Cap
                  </button>
                </div>
              </div>

              {importSummary && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 px-3.5 py-2 text-[11px] space-y-1">
                  <div>
                    <strong>Last import:</strong> +{importSummary.added} added • {importSummary.updated}{' '}
                    updated • {importSummary.skipped} skipped • {importSummary.failed.length} failed
                  </div>
                  {importSummary.failed.length > 0 && (
                    <div className="text-red-600 dark:text-red-400 space-y-0.5 max-h-20 overflow-y-auto">
                      {importSummary.failed.slice(0, 10).map((f, i) => (
                        <div key={`${f.email}-${i}`}>
                          {f.email}: {f.error}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search name/email/group/status..."
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                  />
                  <select
                    value={groupFilter}
                    onChange={(e) => setGroupFilter(e.target.value)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
                  >
                    <option value="">All groups</option>
                    {groups.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={testingBatch || filteredAccounts.filter((a) => a.enabled).length === 0}
                  onClick={() => void handleBatchHealthCheck()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${testingBatch ? 'animate-spin' : ''}`} />
                  Verify Filtered ({filteredAccounts.filter((a) => a.enabled).length})
                </button>
              </div>

              {testProgress && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 px-3 py-2 text-xs">
                  {testProgress}
                </div>
              )}

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {loadingAccounts ? (
                  <div className="p-6 text-center text-xs text-slate-500">Loading accounts...</div>
                ) : filteredAccounts.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No saved Gmail accounts yet.
                  </div>
                ) : (
                  filteredAccounts.map((a) => {
                    const isBusy = busyAccountIds.has(a.id);
                    const assignedCount = a.assignedUserIds?.length ?? 0;
                    return (
                      <div
                        key={a.id}
                        className={`flex items-center justify-between gap-2 px-3 py-2.5 text-xs ${
                          !a.enabled ? 'opacity-65 bg-slate-50/50 dark:bg-slate-950/30' : ''
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold truncate">
                              {a.name && a.name !== a.email ? `${a.name} (${a.email})` : a.email}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${statusBadgeClasses(a.status)}`}
                            >
                              {a.status}
                            </span>
                            <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                              {a.accountType === 'workspace' ? 'Workspace' : 'Free Gmail'}
                            </span>
                            {a.group && (
                              <span className="rounded bg-blue-100 dark:bg-blue-950/60 px-1.5 py-0.5 text-[10px] text-blue-700 dark:text-blue-300">
                                {a.group}
                              </span>
                            )}
                            {assignedCount > 0 && (
                              <span className="rounded bg-emerald-100 dark:bg-emerald-950/60 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                                {assignedCount} staff
                              </span>
                            )}
                            {a.scriptVersion && (
                              <span className="text-[10px] font-mono text-slate-400">
                                v{a.scriptVersion}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {a.lastError ? (
                              <span className="text-red-600 dark:text-red-400">{a.lastError}</span>
                            ) : (
                              <span>
                                Cap: {a.sentToday ?? 0}/{a.dailyLimit ?? 90} • Google left:{' '}
                                {a.lastQuota ?? '?'} • Eff. remaining:{' '}
                                <strong>{a.effectiveRemaining ?? a.lastQuota ?? '?'}</strong> •
                                token {a.secretMask || '••••'}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy || adminRestricted}
                            onClick={() => openEditAccountMeta(a)}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1 text-[10px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                            title="Edit account name, quota cap & employee assignments"
                          >
                            Quota &amp; Staff
                          </button>
                          {a.sheetUrl && (
                            <a
                              href={a.sheetUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                              title="Open linked Google Sheet"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                          <button
                            type="button"
                            disabled={isBusy || !a.enabled}
                            onClick={() => void handleVerifySingle(a)}
                            className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/30 disabled:opacity-40"
                            title="Verify connection & identity"
                          >
                            <ShieldCheck className={`h-3.5 w-3.5 ${isBusy ? 'animate-pulse' : ''}`} />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || adminRestricted}
                            onClick={() => void handleToggleEnabled(a)}
                            className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                            title={a.enabled ? 'Disable account' : 'Enable account'}
                          >
                            <Power className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || adminRestricted}
                            onClick={() => setPendingDeleteAccount(a)}
                            className="rounded-lg p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40"
                            title="Remove account"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* SETUP TAB (ADMIN ONLY) */}
          {tab === 'setup' && !employeeRestricted && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={downloadingZip}
                  onClick={() => void handleDownloadExtensionZip()}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/50 p-3.5 text-left hover:border-blue-500 transition-colors disabled:opacity-60"
                >
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      1. Download Chrome Extension (v2.1)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {downloadingZip
                        ? 'Verifying & downloading archive...'
                        : 'Windows-compatible ZIP • Strict account detection • Sync Bundle'}
                    </div>
                  </div>
                  <Download className="h-4 w-4 text-blue-600 shrink-0" />
                </button>

                <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/50 p-3.5">
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      2. Apps Script Code.gs (v2.1)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Idempotent create, reconciliation, quota recovery, formula-safe
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={loadingScript}
                      onClick={() => void handleCopyScript()}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      {copiedScript ? (
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedScript ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDownloadScriptFile()}
                      className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
                      title="Download Code.gs"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 p-3 text-[11px] leading-relaxed text-amber-900 dark:text-amber-200 space-y-1">
                <div>
                  <strong>Syncing 60+ accounts between LedgerOps &amp; Chrome Extension:</strong>{' '}
                  Browser storage and server storage do not auto-sync. Manage your encrypted master
                  list in <strong>Manage Accounts</strong>, then export a <strong>Sync Bundle v2.1</strong>{' '}
                  to import into each Chrome profile (and delete the downloaded bundle immediately).
                </div>
                <div>
                  <strong>Upgrading v2.0 → v2.1:</strong> Replace <code>Code.gs</code>, create a{' '}
                  <strong>New version</strong> deployment, keep the same <code>SECRET_TOKEN</code>,
                  and reload the Chrome Extension. Timing note: Apps Script triggers run best-effort
                  (not exact-second), and cancellation stops unsent rows but cannot retract emails
                  already handed to Gmail.
                </div>
              </div>

              <div>
                <div className="font-semibold text-slate-800 dark:text-slate-200 mb-2">
                  3. Open Standalone Apps Script Inside the Current Chrome Profile (u/0–u/9)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {Array.from({ length: 10 }, (_, idx) => (
                    <a
                      key={idx}
                      href={`https://script.google.com/home?authuser=${idx}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-2 font-medium hover:border-blue-500 hover:text-blue-600 transition-colors"
                    >
                      u/{idx} (Acct #{idx + 1})
                      <ExternalLink className="h-3 w-3 opacity-60" />
                    </a>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Explicit Credential Export Confirmation */}
      {confirmExportOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Export Contains Plaintext Secret Tokens
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  The Sync Bundle v2.1 file contains unencrypted Apps Script secret tokens for{' '}
                  <strong>{selectedIds.size > 0 ? selectedIds.size : accounts.length}</strong>{' '}
                  account(s). Import it directly into your Chrome Extension and delete the downloaded
                  file immediately. Do not upload it to shared drives or chat.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmExportOpen(false)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={exportingBundle}
                onClick={() => void handleConfirmExportBundle()}
                className="rounded-lg bg-amber-600 hover:bg-amber-700 text-white px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                {exportingBundle ? 'Exporting...' : 'I Understand, Download Bundle'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Account Removal */}
      {pendingDeleteAccount && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Remove {pendingDeleteAccount.email}?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              This removes the account from the LedgerOps server store. It does not delete your
              Google Sheet, Apps Script deployment, or Chrome Extension copy.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingDeleteAccount(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteAccount()}
                className="rounded-lg bg-red-600 hover:bg-red-700 text-white px-3.5 py-1.5 text-xs font-semibold"
              >
                Remove Account
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Edit Account Name, Daily Cap & Employee Assignment (Admin only) */}
      {editingAccount && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-3 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Account Quota &amp; Staff Access
                </h3>
                <p className="text-[11px] text-slate-500">{editingAccount.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingAccount(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <label className="block space-y-1">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                Account Name (visible to assigned employees)
              </span>
              <input
                type="text"
                value={editAccountName}
                onChange={(e) => setEditAccountName(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              />
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="block space-y-1">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Account Type
                </span>
                <select
                  value={editAccountType}
                  onChange={(e) => {
                    const next = e.target.value as 'free_gmail' | 'workspace';
                    setEditAccountType(next);
                    setEditDailyLimit(next === 'workspace' ? '1500' : '90');
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                >
                  <option value="free_gmail">Free Gmail (~100/day max)</option>
                  <option value="workspace">Google Workspace (~1500/day)</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Daily Send Cap (1–2000)
                </span>
                <input
                  type="number"
                  min={1}
                  max={2000}
                  value={editDailyLimit}
                  onChange={(e) => setEditDailyLimit(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                />
              </label>
            </div>

            <div className="text-[11px] text-slate-500">
              Google live remaining: <strong>{editingAccount.lastQuota ?? '?'}</strong> • Effective
              cap enforced is always the lower of your configured cap and Google&apos;s live quota.
            </div>

            <div className="space-y-1.5">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                Assigned Employees
              </span>
              {directoryUsers.length === 0 ? (
                <div className="text-[11px] text-slate-500">No active users found.</div>
              ) : (
                <div className="max-h-36 overflow-y-auto space-y-1 rounded-lg border border-slate-200 dark:border-slate-800 p-2">
                  {directoryUsers.map((u) => {
                    const checked = editAssignedIds.includes(u.id);
                    return (
                      <label
                        key={u.id}
                        className="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setEditAssignedIds((prev) =>
                                prev.includes(u.id)
                                  ? prev.filter((id) => id !== u.id)
                                  : [...prev, u.id]
                              )
                            }
                            className="accent-blue-600"
                          />
                          <span className="truncate">
                            {u.name} ({u.email})
                          </span>
                        </span>
                        <span className="text-[10px] text-slate-400 shrink-0">{u.role}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingAccount(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingAccountMeta}
                onClick={() => void handleSaveAccountMeta()}
                className="btn-brand-primary rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                {savingAccountMeta ? 'Saving...' : 'Save Settings'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
