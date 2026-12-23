import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, ApiError } from '../../api/client.ts';
import { showToast } from '../../utils/toast.ts';
import {
  clearLegacyTargets,
  downloadBlob,
  generateStrongSecret,
  loadLegacyTargets,
  parseCsvLines,
  runPool,
  statusBadgeClasses,
  validateAppsScriptUrlClient,
  type DirectoryUser,
  type GmailAccountPublic,
  type LegacySavedTarget,
} from './gmailSyncShared.ts';

interface GmailAccountsPanelProps {
  onAccountsChanged?: () => void;
}

export function GmailAccountsPanel({ onAccountsChanged }: GmailAccountsPanelProps) {
  const [accounts, setAccounts] = useState<GmailAccountPublic[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [encryptionKeyConfigured, setEncryptionKeyConfigured] = useState(true);
  const [adminRestricted, setAdminRestricted] = useState(false);
  const [directoryUsers, setDirectoryUsers] = useState<DirectoryUser[]>([]);
  const [legacyTargets, setLegacyTargets] = useState<LegacySavedTarget[]>([]);
  const [migratingLegacy, setMigratingLegacy] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('');

  // Add account state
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

  // Bulk import / export
  const [bulkText, setBulkText] = useState('');
  const [importMode, setImportMode] = useState<'skip' | 'merge' | 'overwrite'>('skip');
  const [importingBulk, setImportingBulk] = useState(false);
  const [importSummary, setImportSummary] = useState<{
    added: number;
    updated: number;
    skipped: number;
    failed: Array<{ email: string; error: string }>;
  } | null>(null);

  // Bulk quota & per-account edit modal
  const [customBulkQuota, setCustomBulkQuota] = useState('90');
  const [applyingBulkQuota, setApplyingBulkQuota] = useState(false);
  const [editingAccount, setEditingAccount] = useState<GmailAccountPublic | null>(null);
  const [editAccountName, setEditAccountName] = useState('');
  const [editAccountType, setEditAccountType] = useState<'free_gmail' | 'workspace'>('free_gmail');
  const [editDailyLimit, setEditDailyLimit] = useState('90');
  const [editAssignedIds, setEditAssignedIds] = useState<string[]>([]);
  const [savingAccountMeta, setSavingAccountMeta] = useState(false);

  // Verify / busy state
  const [testingBatch, setTestingBatch] = useState(false);
  const [testProgress, setTestProgress] = useState('');
  const [busyAccountIds, setBusyAccountIds] = useState<Set<string>>(new Set());

  // Confirmations
  const [confirmExportOpen, setConfirmExportOpen] = useState(false);
  const [exportingBundle, setExportingBundle] = useState(false);
  const [pendingDeleteAccount, setPendingDeleteAccount] = useState<GmailAccountPublic | null>(null);

  const loadAccountsFromServer = useCallback(async (keepSelection: boolean) => {
    setLoadingAccounts(true);
    setLoadError(null);
    try {
      const res = await api.listGmailAccounts();
      setAccounts(res.accounts);
      setEncryptionKeyConfigured(res.encryptionKeyConfigured);
      setAdminRestricted(Boolean(res.restricted));
      if (!res.restricted) {
        api
          .getUserDirectory()
          .then((dir) => {
            if (dir.ok) setDirectoryUsers(dir.users);
          })
          .catch(() => {});
      }
      setSelectedIds((prev) => {
        if (keepSelection && prev.size > 0) {
          const valid = new Set(res.accounts.map((a) => a.id));
          return new Set([...prev].filter((id) => valid.has(id)));
        }
        return new Set(res.accounts.filter((a) => a.enabled).map((a) => a.id));
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setAdminRestricted(true);
        setLoadError('Only Admin users can manage Gmail account credentials.');
      } else {
        setLoadError(err instanceof Error ? err.message : 'Failed to load Gmail accounts.');
      }
    } finally {
      setLoadingAccounts(false);
    }
  }, []);

  useEffect(() => {
    setLegacyTargets(loadLegacyTargets());
    void loadAccountsFromServer(false);
  }, [loadAccountsFromServer]);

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
        if (groupFilter && (a.group || '') !== groupFilter) return false;
        if (q) {
          const hay = `${a.name || ''} ${a.email} ${a.group || ''} ${a.profile || ''} ${a.status} ${a.url || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
  }, [accounts, search, groupFilter]);

  const fleetQuota = useMemo(() => {
    let effectiveTotal = 0;
    let verifiedEnabled = 0;
    let unverifiedEnabled = 0;
    let disabledCount = 0;
    for (const a of accounts) {
      if (!a.enabled) {
        disabledCount++;
        continue;
      }
      if (typeof a.effectiveRemaining === 'number') {
        effectiveTotal += a.effectiveRemaining;
      }
      if (a.lastQuotaIsReliable && typeof a.lastQuota === 'number') {
        verifiedEnabled++;
      } else {
        unverifiedEnabled++;
      }
    }
    return { effectiveTotal, verifiedEnabled, unverifiedEnabled, disabledCount };
  }, [accounts]);

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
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
          `Migrated ${res.added} account(s) to encrypted server store (${res.skipped} already existed).`
        );
      } else {
        showToast(
          `Migrated ${res.added} account(s); ${res.failed.length} failed.`
        );
      }
      onAccountsChanged?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Migration failed.');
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
          onAccountsChanged?.();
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
      onAccountsChanged?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save account.');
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
      onAccountsChanged?.();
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
      onAccountsChanged?.();
      showToast(`Updated ${res.account.name || res.account.email} (cap ${clampedLimit}/day).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update account settings.');
    } finally {
      setSavingAccountMeta(false);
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
      onAccountsChanged?.();
      showToast(
        `Import (${importMode}): +${res.added} added, ${res.updated} updated, ${res.skipped} skipped, ${res.failed.length} failed.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bulk import failed.');
    } finally {
      setImportingBulk(false);
    }
  };

  const handleVerifySingle = async (account: GmailAccountPublic) => {
    setAccountBusy(account.id, true);
    try {
      const res = await api.verifyGmailAccount(account.id);
      setAccounts((prev) => prev.map((a) => (a.id === account.id ? res.account : a)));
      onAccountsChanged?.();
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
      onAccountsChanged?.();
      showToast(`${account.email} ${res.account.enabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update account.');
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
      onAccountsChanged?.();
      showToast(`Removed ${target.email}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to remove account.');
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
    onAccountsChanged?.();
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
      showToast(err instanceof Error ? err.message : 'Failed to export Sync Bundle.');
    } finally {
      setExportingBundle(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Fleet Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Saved Accounts</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {accounts.length}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Verified / Pending</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {fleetQuota.verifiedEnabled} / {fleetQuota.unverifiedEnabled}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Effective Quota Left</p>
          <p className="mt-1 text-2xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {fleetQuota.effectiveTotal.toLocaleString()}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Disabled</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {fleetQuota.disabledCount}
          </p>
        </div>
      </div>

      {!encryptionKeyConfigured && (
        <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-4 py-3 text-xs text-red-800 dark:text-red-300 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            Server encryption key (<code>INTEGRATIONS_ENCRYPTION_KEY</code>) is not configured. Set a 32-byte key in your environment before storing account tokens.
          </span>
        </div>
      )}

      {loadError && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          {loadError}
        </div>
      )}

      {legacyTargets.length > 0 && !adminRestricted && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2">
          <span className="text-blue-900 dark:text-blue-200">
            Found <strong>{legacyTargets.length}</strong> legacy browser-stored Gmail account(s). Migrate them to the encrypted server store.
          </span>
          <button
            type="button"
            disabled={migratingLegacy}
            onClick={() => void handleMigrateLegacy()}
            className="btn-brand-primary rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
          >
            {migratingLegacy ? 'Migrating...' : 'Migrate Now'}
          </button>
        </div>
      )}

      {/* Add & Bulk Import */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
            Add Single Account (AES-256-GCM Encrypted)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Account Name (shown to staff)"
              className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 sm:py-1.5 text-xs"
            />
            <select
              value={newAccountType}
              onChange={(e) => {
                const next = e.target.value as 'free_gmail' | 'workspace';
                setNewAccountType(next);
                setNewDailyLimit(next === 'workspace' ? '1500' : '90');
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-2 sm:py-1.5 text-xs"
              aria-label="Account type"
            >
              <option value="free_gmail">Free Gmail</option>
              <option value="workspace">Workspace</option>
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="sales1@gmail.com"
              className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 sm:py-1.5 text-xs"
            />
            <input
              type="number"
              min={1}
              max={2000}
              value={newDailyLimit}
              onChange={(e) => setNewDailyLimit(e.target.value)}
              placeholder="Daily cap"
              title="Daily send cap (Free Gmail ~100/day, Workspace ~1500/day)"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 sm:py-1.5 text-xs"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="url"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder="https://script.google.com/macros/s/.../exec"
              className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 sm:py-1.5 text-xs font-mono"
            />
            <input
              type="text"
              value={newGroup}
              onChange={(e) => setNewGroup(e.target.value)}
              placeholder="Group"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 sm:py-1.5 text-xs"
            />
          </div>
          <div className="flex gap-1.5">
            <input
              type="password"
              value={newToken}
              onChange={(e) => setNewToken(e.target.value)}
              placeholder="SECRET_TOKEN (24+ chars)"
              minLength={24}
              className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono"
            />
            <button
              type="button"
              onClick={() => {
                const secret = generateStrongSecret();
                setNewToken(secret);
                void navigator.clipboard?.writeText(secret).catch(() => {});
                showToast('Generated 32-byte secret & copied to clipboard!');
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap"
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
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300'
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
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-1">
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
              className="btn-brand-primary w-full sm:w-auto inline-flex items-center justify-center gap-1 rounded-lg px-3.5 py-2 sm:py-1.5 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Save Account
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              Bulk Import / Sync Bundle v2.1
            </span>
            <div className="flex flex-wrap gap-1.5">
              <label className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-[11px] font-medium cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-700">
                <Upload className="h-3 w-3" aria-hidden="true" /> File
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
                <Download className="h-3 w-3" aria-hidden="true" /> Export Sync Bundle
              </button>
            </div>
          </div>
          <textarea
            rows={4}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={'email,url,token,group,profile\nsales1@gmail.com,https://script.google.com/macros/s/.../exec,secret24chars...,Group A,Profile 1'}
            className="w-full flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-[11px] font-mono"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select
              value={importMode}
              onChange={(e) => setImportMode(e.target.value as 'skip' | 'merge' | 'overwrite')}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-[11px]"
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
              className="btn-brand-primary rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
            >
              {importingBulk ? 'Importing...' : 'Import Accounts'}
            </button>
          </div>
        </div>
      </div>

      {/* Bulk Quota Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 text-xs">
        <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
          Bulk Quota Preset ({selectedIds.size > 0 ? `${selectedIds.size} selected` : `${filteredAccounts.length} filtered`}):
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={applyingBulkQuota || adminRestricted}
            onClick={() => void handleBulkQuotaPreset('free_gmail', 90)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1 text-[11px] font-medium hover:border-blue-500 disabled:opacity-50"
          >
            Free Gmail (90/day)
          </button>
          <button
            type="button"
            disabled={applyingBulkQuota || adminRestricted}
            onClick={() => void handleBulkQuotaPreset('workspace', 1000)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1 text-[11px] font-medium hover:border-blue-500 disabled:opacity-50"
          >
            Workspace (1000/day)
          </button>
          <button
            type="button"
            disabled={applyingBulkQuota || adminRestricted}
            onClick={() => void handleBulkQuotaPreset('workspace', 1500)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1 text-[11px] font-medium hover:border-blue-500 disabled:opacity-50"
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
            className="w-16 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-[11px]"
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
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2.5 text-[11px] space-y-1">
          <div>
            <strong>Last import:</strong> +{importSummary.added} added • {importSummary.updated}{' '}
            updated • {importSummary.skipped} skipped • {importSummary.failed.length} failed
          </div>
          {importSummary.failed.length > 0 && (
            <div className="text-red-600 dark:text-red-400 space-y-0.5 max-h-24 overflow-y-auto">
              {importSummary.failed.slice(0, 10).map((f, i) => (
                <div key={`${f.email}-${i}`}>
                  {f.email}: {f.error}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Search / Filter / Verify */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name/email/group/status..."
            className="w-full sm:w-56 md:w-64 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs"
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
          <button
            type="button"
            onClick={() => setSelectedIds(new Set(filteredAccounts.map((a) => a.id)))}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Select Filtered
          </button>
          {selectedIds.size > 0 && (
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Clear ({selectedIds.size})
            </button>
          )}
        </div>
        <button
          type="button"
          disabled={testingBatch || filteredAccounts.filter((a) => a.enabled).length === 0}
          onClick={() => void handleBatchHealthCheck()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${testingBatch ? 'animate-spin' : ''}`} aria-hidden="true" />
          Verify Filtered ({filteredAccounts.filter((a) => a.enabled).length})
        </button>
      </div>

      {testProgress && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs">
          {testProgress}
        </div>
      )}

      {/* Accounts List */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
        {loadingAccounts ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading accounts...</div>
        ) : filteredAccounts.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No saved Gmail accounts yet. Add one above to get started.
          </div>
        ) : (
          filteredAccounts.map((a) => {
            const isBusy = busyAccountIds.has(a.id);
            const assignedCount = a.assignedUserIds?.length ?? 0;
            return (
              <div
                key={a.id}
                className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-3 px-4 py-3 text-xs ${
                  !a.enabled ? 'opacity-65 bg-slate-50/50 dark:bg-slate-950/30' : ''
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <input
                    type="checkbox"
                    checked={selectedIds.has(a.id)}
                    onChange={() => toggleSelected(a.id)}
                    className="mt-1 accent-blue-600"
                    aria-label={`Select ${a.email}`}
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-slate-900 dark:text-slate-100 break-all sm:break-normal sm:truncate">
                        {a.name && a.name !== a.email ? `${a.name} (${a.email})` : a.email}
                      </span>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${statusBadgeClasses(a.status)}`}>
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
                    <div className="text-[11px] text-slate-500 break-words sm:truncate">
                      {a.lastError ? (
                        <span className="text-red-600 dark:text-red-400">{a.lastError}</span>
                      ) : (
                        <span>
                          Cap: {a.sentToday ?? 0}/{a.dailyLimit ?? 90} • Google left:{' '}
                          {a.lastQuota ?? '?'} • Eff. remaining:{' '}
                          <strong>{a.effectiveRemaining ?? a.lastQuota ?? '?'}</strong> • token{' '}
                          {a.secretMask || '••••'}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0 pl-6 sm:pl-0 flex-wrap">
                  <button
                    type="button"
                    disabled={isBusy || adminRestricted}
                    onClick={() => openEditAccountMeta(a)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[10px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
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
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={isBusy || !a.enabled}
                    onClick={() => void handleVerifySingle(a)}
                    className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/30 disabled:opacity-40"
                    title="Verify connection & identity"
                  >
                    <ShieldCheck className={`h-3.5 w-3.5 ${isBusy ? 'animate-pulse' : ''}`} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={isBusy || adminRestricted}
                    onClick={() => void handleToggleEnabled(a)}
                    className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                    title={a.enabled ? 'Disable account' : 'Enable account'}
                  >
                    <Power className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={isBusy || adminRestricted}
                    onClick={() => setPendingDeleteAccount(a)}
                    className="rounded-lg p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-40"
                    title="Remove account"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Export Sync Bundle Confirmation */}
      {confirmExportOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Export Contains Plaintext Secret Tokens
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  The Sync Bundle v2.1 file contains unencrypted Apps Script secret tokens for{' '}
                  <strong>{selectedIds.size > 0 ? selectedIds.size : accounts.length}</strong>{' '}
                  account(s). Import it directly into your Chrome Extension and delete the downloaded file immediately.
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
              This removes the account from the LedgerOps server store. It does not delete your Google Sheet, Apps Script deployment, or Chrome Extension copy.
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

      {/* Edit Account Quota & Staff Modal */}
      {editingAccount && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-2xl space-y-3 text-xs">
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
                <X className="h-4 w-4" aria-hidden="true" />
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

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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
              Google live remaining: <strong>{editingAccount.lastQuota ?? '?'}</strong> • Effective cap enforced is always the lower of your configured cap and Google&apos;s live quota.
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
