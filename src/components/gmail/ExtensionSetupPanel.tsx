import { useState } from 'react';
import { Check, Copy, Download, ExternalLink } from 'lucide-react';
import { api } from '../../api/client.ts';
import { showToast } from '../../utils/toast.ts';
import { downloadBlob, downloadText } from './gmailSyncShared.ts';

interface ExtensionSetupPanelProps {
  onOpenAccounts?: () => void;
}

export function ExtensionSetupPanel({ onOpenAccounts }: ExtensionSetupPanelProps) {
  const [copiedScript, setCopiedScript] = useState(false);
  const [loadingScript, setLoadingScript] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);

  const handleCopyScript = async () => {
    setLoadingScript(true);
    try {
      const code = await api.getGmailAppsScriptCode();
      await navigator.clipboard.writeText(code);
      setCopiedScript(true);
      showToast('Copied Apps Script Code.gs v2.1.1 to clipboard.');
      window.setTimeout(() => setCopiedScript(false), 2500);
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
        `Downloaded ledgerops-gmail-extension.zip (${Math.round(bytes.length / 1024)} KB).`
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

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5 text-xs">
      <div>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Extension &amp; Apps Script Setup
        </h3>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
          Download the Chrome Extension for native Gmail compose variables and deploy the Apps Script backend for each sending account.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          disabled={downloadingZip}
          onClick={() => void handleDownloadExtensionZip()}
          className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/50 p-4 text-left hover:border-blue-500 transition-colors disabled:opacity-60"
        >
          <div>
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              1. Download Chrome Extension
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {downloadingZip
                ? 'Verifying & downloading archive...'
                : 'Windows-compatible ZIP · Native Gmail Compose variables · Sync Bundle'}
            </div>
          </div>
          <Download className="h-4 w-4 text-blue-600 shrink-0" aria-hidden="true" />
        </button>

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/50 p-4">
          <div>
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              2. Apps Script Code.gs (v2.1)
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              Idempotent create, reconciliation, quota recovery, CC/BCC &amp; delete support
            </div>
          </div>
          <div className="flex gap-1.5 shrink-0">
            <button
              type="button"
              disabled={loadingScript}
              onClick={() => void handleCopyScript()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {copiedScript ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {copiedScript ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadScriptFile()}
              className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Download Code.gs"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 p-3.5 text-[11px] leading-relaxed text-amber-900 dark:text-amber-200 space-y-1.5">
        <div>
          <strong>Syncing accounts between LedgerOps &amp; Chrome Extension:</strong>{' '}
          Browser storage and server storage do not auto-sync. Manage your encrypted master list in{' '}
          {onOpenAccounts ? (
            <button
              type="button"
              onClick={onOpenAccounts}
              className="font-semibold underline hover:no-underline"
            >
              Manage Accounts
            </button>
          ) : (
            <strong>Manage Accounts</strong>
          )}
          , then export a <strong>Sync Bundle v2.1</strong> to import into each Chrome profile (and delete the downloaded bundle immediately).
        </div>
        <div>
          <strong>Upgrading Code.gs:</strong> Replace <code>Code.gs</code>, create a{' '}
          <strong>New version</strong> deployment, keep the same <code>SECRET_TOKEN</code>, and reload the Chrome Extension.
        </div>
      </div>

      <div>
        <div className="font-semibold text-slate-800 dark:text-slate-200 mb-2">
          3. Open Standalone Apps Script Inside the Current Chrome Profile (u/0–u/9)
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 xl:grid-cols-10 gap-2">
          {Array.from({ length: 10 }, (_, idx) => (
            <a
              key={idx}
              href={`https://script.google.com/home?authuser=${idx}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-2 font-medium hover:border-blue-500 hover:text-blue-600 transition-colors"
            >
              u/{idx} (Acct #{idx + 1})
              <ExternalLink className="h-3 w-3 opacity-60" aria-hidden="true" />
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}
