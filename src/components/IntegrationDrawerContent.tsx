import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Key,
  RefreshCw,
  Send,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client.ts';
import { showToast } from '../utils/toast.ts';
import type {
  IntegrationAppId,
  IntegrationOverviewResponse,
  OAuthClientCreateResponse,
  WordPressPairingStartResponse,
} from '../types/management.ts';

interface IntegrationDrawerContentProps {
  provider: IntegrationAppId;
  overview: IntegrationOverviewResponse | null;
  onRefresh: () => Promise<void>;
}

const MAKE_MODULES = {
  triggers: [
    'Watch New Leads (lead.created)',
    'Watch Updated Leads (lead.updated)',
    'Watch New Accounts (account.created)',
    'Watch New Pipeline Records (pipeline.record_created)',
    'Watch Updated Pipeline Records (pipeline.record_updated)',
    'Watch New Form Submissions (form.submitted)',
    'Watch New Custom Events (custom.event)',
  ],
  actions: [
    'Create a Lead',
    'Update a Lead',
    'Delete a Lead',
    'Create an Account',
    'Create a Pipeline Record',
    'Update a Pipeline Record',
    'Send a Custom Event',
  ],
  searches: ['Find a Lead', 'Find an Account', 'Find a Pipeline Record'],
};

const ZAPIER_MODULES = {
  triggers: [
    'New Lead (REST Hook)',
    'Updated Lead (REST Hook)',
    'New Account (REST Hook)',
    'New Pipeline Record (REST Hook)',
    'Updated Pipeline Record (REST Hook)',
    'New Form Submission (REST Hook)',
    'New Custom Event (REST Hook)',
  ],
  actions: [
    'Create Lead',
    'Update Lead',
    'Delete Lead',
    'Create Account',
    'Create Pipeline Record',
    'Update Pipeline Record',
    'Send Custom Event',
  ],
  searches: ['Find Lead', 'Find Account', 'Find Pipeline Record'],
};

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard.writeText(value);
    setCopied(true);
    showToast(`${label} copied to clipboard.`);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span>{copied ? 'Copied' : 'Copy'}</span>
    </button>
  );
}

export function IntegrationDrawerContent({
  provider,
  overview,
  onRefresh,
}: IntegrationDrawerContentProps) {
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [healthMessage, setHealthMessage] = useState<string | null>(null);

  // WordPress local drawer state
  const [wpPairingData, setWpPairingData] =
    useState<WordPressPairingStartResponse | null>(null);
  const [wpTrackingEnabled, setWpTrackingEnabled] = useState(true);
  const [wpTrackPageViews, setWpTrackPageViews] = useState(true);
  const [wpTrackForms, setWpTrackForms] = useState(true);
  const [wpTrackUsers, setWpTrackUsers] = useState(true);
  const [wpRespectDnt, setWpRespectDnt] = useState(true);
  const [wpRequireConsent, setWpRequireConsent] = useState(false);
  const [wpSyncForms, setWpSyncForms] = useState(true);
  const [wpSyncLeads, setWpSyncLeads] = useState(true);
  const [wpSyncSiteInfo, setWpSyncSiteInfo] = useState(true);
  const [wpWooEnabled, setWpWooEnabled] = useState(false);
  const [wpTargetSheet, setWpTargetSheet] = useState('sales');

  // GTM local drawer state
  const [gtmTrackForms, setGtmTrackForms] = useState(false);
  const [gtmRespectDnt, setGtmRespectDnt] = useState(true);
  const [gtmRequireConsent, setGtmRequireConsent] = useState(false);
  const [gtmTargetSheet, setGtmTargetSheet] = useState('sales');

  // OAuth (Make / Zapier) local drawer state
  const [customRedirectUri, setCustomRedirectUri] = useState('');
  const [newClientCredentials, setNewClientCredentials] =
    useState<OAuthClientCreateResponse | null>(null);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-app-domain.com';

  useEffect(() => {
    setErrorMsg(null);
    setHealthMessage(null);
    setNewClientCredentials(null);
    setCustomRedirectUri('');

    if (overview?.wordpress) {
      setWpTrackingEnabled(overview.wordpress.trackingEnabled);
      setWpTrackPageViews(overview.wordpress.trackPageViews);
      setWpTrackForms(overview.wordpress.trackForms);
      setWpTrackUsers(overview.wordpress.trackUsers);
      setWpRespectDnt(overview.wordpress.respectDnt);
      setWpRequireConsent(overview.wordpress.requireConsent);
      setWpSyncForms(overview.wordpress.syncForms);
      setWpSyncLeads(overview.wordpress.syncLeads);
      setWpSyncSiteInfo(overview.wordpress.syncSiteInfo);
      setWpWooEnabled(overview.wordpress.woocommerceEnabled);
      setWpTargetSheet(overview.wordpress.targetSheet || 'sales');
    }
    if (overview?.gtm) {
      setGtmTrackForms(overview.gtm.trackForms);
      setGtmRespectDnt(overview.gtm.respectDnt);
      setGtmRequireConsent(overview.gtm.requireConsent);
      setGtmTargetSheet(overview.gtm.targetSheet || 'sales');
    }
  }, [provider, overview]);

  const inputClass =
    'w-full h-9 px-3 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400';

  const handleHealthCheck = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await api.checkIntegrationHealth(provider);
      setHealthMessage(res.status);
      await onRefresh();
      showToast(res.healthy ? 'Connection verified.' : 'Connection check complete.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Health check failed.');
    } finally {
      setBusy(false);
    }
  };

  // =========================================================================
  // 1. WORDPRESS PLUGIN DRAWER
  // =========================================================================
  if (provider === 'wordpress') {
    const wp = overview?.wordpress;
    return (
      <div className="px-7 py-6 space-y-6 text-xs">
        {errorMsg && (
          <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3.5 py-2.5 text-red-700 dark:text-red-300 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Connection status card */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {wp?.connected ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              ) : (
                <AlertCircle className="h-4 w-4 text-slate-400" />
              )}
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {wp?.connected ? 'Connected WordPress Site' : 'WordPress Plugin Not Paired'}
              </span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleHealthCheck()}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Check Health</span>
            </button>
          </div>

          {wp?.connected ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px] text-slate-600 dark:text-slate-300">
              <div>
                <span className="text-slate-400">Site:</span>{' '}
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {wp.siteName || wp.siteUrl}
                </span>
              </div>
              <div>
                <span className="text-slate-400">Site ID:</span>{' '}
                <code className="font-mono">{wp.siteId}</code>
              </div>
              <div>
                <span className="text-slate-400">URL:</span>{' '}
                <code className="font-mono">{wp.siteUrl}</code>
              </div>
              <div>
                <span className="text-slate-400">Versions:</span>{' '}
                <span>
                  WP {wp.wpVersion || '—'} · PHP {wp.phpVersion || '—'} · Plugin{' '}
                  {wp.pluginVersion || '1.1.0'}
                </span>
              </div>
              <div>
                <span className="text-slate-400">Last Sync:</span>{' '}
                <span>
                  {wp.lastSyncAt
                    ? new Date(wp.lastSyncAt).toLocaleString()
                    : 'Not synced yet'}
                </span>
              </div>
              <div>
                <span className="text-slate-400">Events Received:</span>{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {wp.totalEvents}
                </strong>
              </div>
              <div>
                <span className="text-slate-400">WooCommerce:</span>{' '}
                <span>
                  {wp.woocommerceInstalled
                    ? wp.woocommerceEnabled
                      ? 'Installed (Order Sync Active)'
                      : 'Installed (Optional Sync Off)'
                    : 'Not Installed (Optional)'}
                </span>
              </div>
              <div>
                <span className="text-slate-400">Form Plugins:</span>{' '}
                <span>
                  {wp.activeFormPlugins.length > 0
                    ? wp.activeFormPlugins.join(', ')
                    : 'Standard HTML / Custom Hook'}
                </span>
              </div>
            </div>
          ) : (
            <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
              Download and upload <code className="font-mono">ledgerops-connector.zip</code> in WordPress, activate it, then open the top-level <strong>LedgerOps</strong> menu in your WordPress dashboard to connect using a Pairing Code or API Access Token.
            </p>
          )}

          {healthMessage && (
            <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 pt-1">
              {healthMessage}
            </p>
          )}
          {wp?.lastError && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400 pt-1">
              Last warning: {wp.lastError}
            </p>
          )}
        </div>

        {/* Step 1: Download plugin */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                1. Install LedgerOps Connector Plugin
              </h4>
              <p className="mt-1 text-slate-500 dark:text-slate-400 leading-relaxed">
                Upload <code className="font-mono">ledgerops-connector.zip</code> via{' '}
                <strong>Plugins → Add New → Upload Plugin</strong>, click <strong>Activate</strong>, and open <strong>LedgerOps</strong> in your WordPress admin sidebar.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErrorMsg(null);
                try {
                  const candidates = [
                    '/api/integrations/wordpress/download',
                  ];
                  let verifiedBytes: Uint8Array | null = null;
                  let lastStatus = 0;
                  for (const url of candidates) {
                    const res = await fetch(url, {
                      credentials: 'same-origin',
                      cache: 'no-store',
                    });
                    lastStatus = res.status;
                    if (!res.ok) continue;
                    const buf = await res.arrayBuffer();
                    const bytes = new Uint8Array(buf);
                    // Reject HTML/text responses; require genuine PKZIP signature (PK\x03\x04)
                    if (
                      bytes.length >= 22 &&
                      bytes[0] === 0x50 &&
                      bytes[1] === 0x4b &&
                      bytes[2] === 0x03 &&
                      bytes[3] === 0x04
                    ) {
                      verifiedBytes = bytes;
                      break;
                    }
                  }
                  if (!verifiedBytes) {
                    if (lastStatus === 401) {
                      throw new Error('Authentication required. Please sign in as an Admin to download the WordPress connector.');
                    }
                    if (lastStatus === 403) {
                      throw new Error('Admin permission is required to download the WordPress connector.');
                    }
                    throw new Error(
                      'Server returned a non-ZIP response (please ensure you are signed in as an Admin and try again).'
                    );
                  }
                  const blob = new Blob([verifiedBytes.buffer as ArrayBuffer], {
                    type: 'application/zip',
                  });
                  const blobUrl = URL.createObjectURL(blob);
                  const link = document.createElement('a');
                  link.href = blobUrl;
                  link.download = 'ledgerops-connector.zip';
                  document.body.appendChild(link);
                  link.click();
                  link.remove();
                  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
                  showToast('Downloaded verified ledgerops-connector.zip archive.');
                } catch (err) {
                  setErrorMsg(
                    err instanceof Error ? err.message : 'Unable to download plugin archive.'
                  );
                } finally {
                  setBusy(false);
                }
              }}
              className="btn-brand-primary inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg text-xs font-semibold shrink-0 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download .zip</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Workspace package path:{' '}
            <code className="font-mono text-slate-700 dark:text-slate-300">
              integrations/wordpress-plugin/ledgerops-connector.zip
            </code>
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Includes lightweight frontend tracking (<code className="font-mono">page.view</code>,{' '}
            <code className="font-mono">landing_page.view</code>,{' '}
            <code className="font-mono">user.registered</code>), Contact Form 7, WPForms, Gravity Forms,{' '}
            <code className="font-mono">ledgerops_send_lead</code> hook, and optional WooCommerce tracking.
          </p>
        </div>

        {/* Step 2: Single-use Pairing Code or API Token */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                2. Connect WordPress Website
              </h4>
              <p className="mt-0.5 text-slate-500 dark:text-slate-400">
                Generate a single-use pairing code (valid 10 minutes), or paste an active API Access Token from <strong>Profile → API Access Tokens</strong> into the WordPress plugin.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErrorMsg(null);
                try {
                  const res = await api.startWordPressPairing(wpTargetSheet);
                  setWpPairingData(res);
                  await onRefresh();
                  showToast('Generated single-use WordPress pairing code.');
                } catch (err) {
                  setErrorMsg(
                    err instanceof Error ? err.message : 'Unable to start pairing.'
                  );
                } finally {
                  setBusy(false);
                }
              }}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 font-semibold hover:opacity-90 disabled:opacity-50 shrink-0"
            >
              <Key className="h-3.5 w-3.5" />
              <span>{wp?.connected ? 'Re-pair Site' : 'Generate Pairing Code'}</span>
            </button>
          </div>

          <div className="space-y-2">
            <div>
              <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                LedgerOps API Base URL
              </span>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 font-mono text-[11px] text-slate-900 dark:text-slate-100 truncate">
                  {origin}
                </code>
                <CopyButton value={origin} label="LedgerOps API Base URL" />
              </div>
            </div>

            {wpPairingData && (
              <div className="rounded-lg border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-800 dark:text-emerald-300">
                    Single-Use Pairing Code (Expires in 10 min)
                  </span>
                  <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                    {new Date(wpPairingData.expiresAt).toLocaleTimeString()}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-emerald-200 dark:border-emerald-800 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {wpPairingData.pairingCode}
                  </code>
                  <CopyButton value={wpPairingData.pairingCode} label="Pairing code" />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Step 3: Tracking & Synchronization settings */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            3. Tracking &amp; Synchronization Settings
          </h4>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Target Pipeline Sheet
            </label>
            <select
              value={wpTargetSheet}
              onChange={(e) => setWpTargetSheet(e.target.value)}
              className={inputClass}
            >
              <option value="sales">Sales</option>
              <option value="orders">Orders</option>
              <option value="projects">Projects</option>
              <option value="partnerships">Partnerships</option>
              <option value="support-tickets">Support Tickets</option>
            </select>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {[
              {
                label: 'Enable Frontend Event Tracking',
                desc: 'Allow lightweight telemetry relay through WordPress REST API.',
                checked: wpTrackingEnabled,
                onChange: setWpTrackingEnabled,
              },
              {
                label: 'Track Page & Landing Page Views',
                desc: 'Capture page.view and first-touch landing_page.view events.',
                checked: wpTrackPageViews,
                onChange: setWpTrackPageViews,
              },
              {
                label: 'Track Opt-in Frontend Forms',
                desc: 'Capture non-sensitive forms marked with data-ledgerops-track.',
                checked: wpTrackForms,
                onChange: setWpTrackForms,
              },
              {
                label: 'Track WordPress User Registrations',
                desc: 'Send user.registered events when new WordPress accounts are created.',
                checked: wpTrackUsers,
                onChange: setWpTrackUsers,
              },
              {
                label: 'Respect Do Not Track & Require Consent',
                desc: 'Honor browser Do Not Track headers for public visitor tracking.',
                checked: wpRespectDnt,
                onChange: setWpRespectDnt,
              },
              {
                label: 'Require Explicit Consent Banner Signal',
                desc: 'Wait for LedgerOpsWP.setConsent(true) or WP Consent API opt-in.',
                checked: wpRequireConsent,
                onChange: setWpRequireConsent,
              },
              {
                label: 'Sync Form Plugin Submissions',
                desc: 'Contact Form 7, WPForms, and Gravity Forms server-side webhooks.',
                checked: wpSyncForms,
                onChange: setWpSyncForms,
              },
              {
                label: 'Sync Leads & Developer Hooks',
                desc: 'Receive events dispatched via ledgerops_send_lead / ledgerops_track_event.',
                checked: wpSyncLeads,
                onChange: setWpSyncLeads,
              },
              {
                label: 'Sync Site Metadata',
                desc: 'Keep site title, WordPress, PHP, and plugin versions updated.',
                checked: wpSyncSiteInfo,
                onChange: setWpSyncSiteInfo,
              },
              {
                label: 'Optional WooCommerce Order Tracking',
                desc: 'Capture checkout/completed orders only when WooCommerce is active.',
                checked: wpWooEnabled,
                onChange: setWpWooEnabled,
              },
            ].map((toggle) => (
              <label
                key={toggle.label}
                className="py-2.5 flex items-center justify-between gap-3 cursor-pointer"
              >
                <div>
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    {toggle.label}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {toggle.desc}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={toggle.checked}
                  onChange={(e) => toggle.onChange(e.target.checked)}
                  className="h-4 w-4 accent-slate-900 dark:accent-slate-100 rounded"
                />
              </label>
            ))}
          </div>

          {wp?.connected && (
            <div className="flex items-center justify-between gap-3 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setErrorMsg(null);
                  try {
                    await api.disconnectWordPress();
                    setWpPairingData(null);
                    await onRefresh();
                    showToast('WordPress disconnected and credentials revoked.');
                  } catch (err) {
                    setErrorMsg(
                      err instanceof Error ? err.message : 'Unable to disconnect.'
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Disconnect &amp; Revoke</span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setErrorMsg(null);
                  try {
                    await api.updateWordPressSettings({
                      trackingEnabled: wpTrackingEnabled,
                      trackPageViews: wpTrackPageViews,
                      trackForms: wpTrackForms,
                      trackUsers: wpTrackUsers,
                      respectDnt: wpRespectDnt,
                      requireConsent: wpRequireConsent,
                      syncForms: wpSyncForms,
                      syncLeads: wpSyncLeads,
                      syncSiteInfo: wpSyncSiteInfo,
                      woocommerceEnabled: wpWooEnabled,
                      targetSheet: wpTargetSheet,
                    });
                    await onRefresh();
                    showToast('WordPress tracking and sync settings saved.');
                  } catch (err) {
                    setErrorMsg(
                      err instanceof Error ? err.message : 'Unable to save settings.'
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
                className="btn-brand-primary px-4 py-2 rounded-lg font-semibold disabled:opacity-50"
              >
                Save Sync Settings
              </button>
            </div>
          )}
        </div>

        {/* Recent events */}
        {wp && wp.recentEvents.length > 0 && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Recent WordPress Events
            </h4>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {wp.recentEvents.slice(0, 5).map((evt) => (
                <div key={evt.id} className="py-2 flex items-center justify-between gap-2">
                  <div>
                    <code className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {evt.event}
                    </code>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {new Date(evt.timestamp).toLocaleString()}
                    </p>
                  </div>
                  <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                    {evt.deliveryStatus}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // 2. GOOGLE TAG MANAGER TRACKING SCRIPT DRAWER (Sender-style)
  // =========================================================================
  if (provider === 'google-tag-manager') {
    const gtm = overview?.gtm;
    const siteId = gtm?.siteId || 'lops_gtm_pending';
    const trackingScriptSnippet = `<script\n  src="${origin}/integration/tracking.js"\n  data-site-id="${siteId}"\n  data-track-forms="${gtmTrackForms}"\n  data-respect-dnt="${gtmRespectDnt}"\n  data-require-consent="${gtmRequireConsent}"\n  async>\n</script>`;

    return (
      <div className="px-7 py-6 space-y-6 text-xs">
        {errorMsg && (
          <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3.5 py-2.5 text-red-700 dark:text-red-300 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Verification status banner */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {gtm?.installed ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              ) : (
                <AlertCircle className="h-4 w-4 text-amber-500" />
              )}
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {gtm?.installed
                  ? 'Tracking Verified'
                  : 'Awaiting First Verified Event'}
              </span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleHealthCheck()}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Check Status</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-slate-600 dark:text-slate-300">
            <div>
              <span className="text-slate-400">Site ID:</span>{' '}
              <code className="font-mono text-slate-900 dark:text-slate-100">{siteId}</code>
            </div>
            <div>
              <span className="text-slate-400">Events Received:</span>{' '}
              <strong className="text-slate-900 dark:text-slate-100">
                {gtm?.totalEvents ?? 0}
              </strong>
            </div>
            <div>
              <span className="text-slate-400">Last Event:</span>{' '}
              <span>
                {gtm?.lastEventAt
                  ? new Date(gtm.lastEventAt).toLocaleString()
                  : 'None yet'}
              </span>
            </div>
          </div>

          {!gtm?.installed && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Copying the script does not mark GTM as active. Status switches to{' '}
              <strong>Verified</strong> only once{' '}
              <code className="font-mono">/integration/tracking.js</code> or a test event delivers data to your collector.
            </p>
          )}
          {healthMessage && (
            <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
              {healthMessage}
            </p>
          )}
        </div>

        {/* Tracking script snippet */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                1. Copy Your GTM Tracking Script
              </h4>
              <p className="mt-0.5 text-slate-500 dark:text-slate-400">
                Served from <code className="font-mono">/integration/tracking.js</code> — no Google OAuth required.
              </p>
            </div>
            <CopyButton value={trackingScriptSnippet} label="GTM script" />
          </div>

          <pre className="p-3.5 rounded-lg bg-slate-950 text-slate-100 font-mono text-[11px] overflow-x-auto leading-relaxed">
            {trackingScriptSnippet}
          </pre>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Browser helper: <code className="font-mono">window.OurAppTracking.track(&apos;lead_created&apos;, &#123; ... &#125;)</code>
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErrorMsg(null);
                try {
                  const res = await api.collectGtmEvent({
                    siteId,
                    eventId: `test_${Date.now().toString(36)}`,
                    event: 'lead_created',
                    pageUrl: `${origin}/gtm-verification`,
                    pageTitle: 'LedgerOps GTM Test Event',
                    properties: {
                      name: 'GTM Verification Lead',
                      source: 'Google Tag Manager Test',
                    },
                  });
                  await onRefresh();
                  showToast(
                    `Test event delivered (total events: ${res.totalEvents}).`
                  );
                } catch (err) {
                  setErrorMsg(
                    err instanceof Error ? err.message : 'Unable to send test event.'
                  );
                } finally {
                  setBusy(false);
                }
              }}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 font-semibold hover:opacity-90 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Send Test Event</span>
            </button>
          </div>
        </div>

        {/* 8-Step GTM Custom HTML Installation Guide */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            2. Google Tag Manager Installation Guide
          </h4>
          <ol className="space-y-1.5 pl-4 list-decimal text-slate-600 dark:text-slate-300 leading-relaxed">
            <li>Log in to your Google Tag Manager account and select your container workspace.</li>
            <li>Click <strong>Tags</strong> in the left navigation, then click <strong>New</strong>.</li>
            <li>Name the tag (for example, <strong>LedgerOps Tracking Script</strong>).</li>
            <li>Click <strong>Tag Configuration</strong> and choose <strong>Custom HTML</strong>.</li>
            <li>Paste the tracking script snippet copied above into the HTML editor.</li>
            <li>Click <strong>Triggering</strong> and select <strong>All Pages</strong> (Page View trigger).</li>
            <li>Save the tag, then click <strong>Submit → Publish</strong> in Google Tag Manager.</li>
            <li>Load your website (or click <strong>Send Test Event</strong> above) to verify delivery.</li>
          </ol>
        </div>

        {/* Privacy & Tracking Preferences */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            3. Privacy &amp; Event Routing Preferences
          </h4>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Target Pipeline Sheet
            </label>
            <select
              value={gtmTargetSheet}
              onChange={(e) => setGtmTargetSheet(e.target.value)}
              className={inputClass}
            >
              <option value="sales">Sales</option>
              <option value="orders">Orders</option>
              <option value="projects">Projects</option>
              <option value="partnerships">Partnerships</option>
              <option value="support-tickets">Support Tickets</option>
            </select>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {[
              {
                label: 'Opt-in Form Capture ([data-track-field] / [data-track-fields])',
                desc: 'Capture non-sensitive form fields explicitly marked for tracking alongside automatic page_view & landing_page_view events.',
                checked: gtmTrackForms,
                onChange: setGtmTrackForms,
              },
              {
                label: 'Respect Do Not Track (DNT)',
                desc: 'Skip automatic tracking when navigator.doNotTrack is enabled.',
                checked: gtmRespectDnt,
                onChange: setGtmRespectDnt,
              },
              {
                label: 'Require Explicit Consent',
                desc: 'Wait for window.OurAppTracking.setConsent(true) before transmitting events.',
                checked: gtmRequireConsent,
                onChange: setGtmRequireConsent,
              },
            ].map((item) => (
              <label
                key={item.label}
                className="py-2.5 flex items-center justify-between gap-3 cursor-pointer"
              >
                <div>
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    {item.label}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {item.desc}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={item.checked}
                  onChange={(e) => item.onChange(e.target.checked)}
                  className="h-4 w-4 accent-slate-900 dark:accent-slate-100 rounded"
                />
              </label>
            ))}
          </div>
          <div className="flex justify-end pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErrorMsg(null);
                try {
                  await api.updateGtmSettings({
                    trackForms: gtmTrackForms,
                    respectDnt: gtmRespectDnt,
                    requireConsent: gtmRequireConsent,
                    targetSheet: gtmTargetSheet,
                  });
                  await onRefresh();
                  showToast('GTM tracking settings saved.');
                } catch (err) {
                  setErrorMsg(
                    err instanceof Error ? err.message : 'Unable to save GTM settings.'
                  );
                } finally {
                  setBusy(false);
                }
              }}
              className="btn-brand-primary px-4 py-2 rounded-lg font-semibold disabled:opacity-50"
            >
              Save Tracking Settings
            </button>
          </div>
        </div>

        {/* Recent GTM events */}
        {gtm && gtm.recentEvents.length > 0 && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Recent Tracking Events
            </h4>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {gtm.recentEvents.slice(0, 6).map((evt) => (
                <div key={evt.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <code className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {evt.event}
                    </code>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {String(evt.data.pageUrl || evt.timestamp)}
                    </p>
                  </div>
                  <span className="text-[10px] font-mono text-slate-400 shrink-0">
                    {new Date(evt.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // 3 & 4. MAKE CUSTOM APP & ZAPIER PLATFORM APP DRAWERS (OAuth 2.0)
  // =========================================================================
  const oauthProvider = provider === 'make' ? 'make' : 'zapier';
  const state = overview?.[oauthProvider];
  const isMake = oauthProvider === 'make';
  const modules = isMake ? MAKE_MODULES : ZAPIER_MODULES;
  const sourceDir = isMake ? 'integrations/make/' : 'integrations/zapier/';
  const defaultRedirectPlaceholder = isMake
    ? 'https://www.make.com/oauth/cb/app'
    : 'https://zapier.com/dashboard/auth/oauth/return/AppCLIAPI/';

  return (
    <div className="px-7 py-6 space-y-6 text-xs">
      {errorMsg && (
        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3.5 py-2.5 text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Auth & Connection status */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {state?.authenticated ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            ) : (
              <ShieldCheck className="h-4 w-4 text-slate-400" />
            )}
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {state?.authenticated
                ? `${isMake ? 'Make' : 'Zapier'} OAuth 2.0 Connected`
                : state?.hasClient
                  ? 'OAuth Client Registered — Awaiting Authorization'
                  : 'OAuth 2.0 Client Not Created'}
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleHealthCheck()}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Test Connection</span>
          </button>
        </div>

        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          Source package: <code className="font-mono text-slate-700 dark:text-slate-200">{sourceDir}</code>.{' '}
          {isMake
            ? 'Private Make Custom App ready for scenario testing; public listing in the Make Marketplace requires a Make Developer account and review.'
            : 'Zapier Platform CLI TypeScript app ready for private push (zapier push); public listing requires a Zapier Developer account and directory review.'}
        </p>

        {healthMessage && (
          <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
            {healthMessage}
          </p>
        )}
      </div>

      {/* OAuth 2.0 Credentials Generator */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3.5">
        <div>
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            1. OAuth 2.0 App Credentials
          </h4>
          <p className="mt-0.5 text-slate-500 dark:text-slate-400">
            Configure your {isMake ? 'Make Custom App' : 'Zapier CLI app'} with these OAuth endpoints and client credentials.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3 font-mono text-[11px]">
          <div>
            <span className="text-slate-400">Authorize URL:</span> {origin}/api/oauth/authorize
          </div>
          <div>
            <span className="text-slate-400">Token URL:</span> {origin}/api/oauth/token
          </div>
          <div>
            <span className="text-slate-400">Verify User URL:</span> {origin}/api/integrations/oauth/me
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="url"
            value={customRedirectUri}
            onChange={(e) => setCustomRedirectUri(e.target.value)}
            placeholder={`Optional redirect URI (default: ${defaultRedirectPlaceholder})`}
            className={`${inputClass} font-mono`}
          />
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setErrorMsg(null);
              try {
                const creds = await api.createOAuthClient(
                  oauthProvider,
                  customRedirectUri.trim() || undefined
                );
                setNewClientCredentials(creds);
                await onRefresh();
                showToast(
                  `Generated OAuth 2.0 credentials for ${isMake ? 'Make' : 'Zapier'}.`
                );
              } catch (err) {
                setErrorMsg(
                  err instanceof Error
                    ? err.message
                    : 'Unable to create OAuth credentials.'
                );
              } finally {
                setBusy(false);
              }
            }}
            className="btn-brand-primary h-9 px-4 rounded-lg font-semibold whitespace-nowrap disabled:opacity-50 shrink-0"
          >
            {state?.hasClient ? 'Rotate Client Credentials' : 'Generate OAuth Credentials'}
          </button>
        </div>

        {newClientCredentials && (
          <div className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 space-y-2.5">
            <p className="font-semibold text-amber-900 dark:text-amber-300">
              Save your Client Secret now — it is shown once and stored hashed on the server.
            </p>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <code className="flex-1 px-2.5 py-1.5 rounded bg-white dark:bg-slate-950 border border-amber-200 dark:border-amber-800 font-mono text-[11px] truncate">
                  CLIENT_ID={newClientCredentials.clientId}
                </code>
                <CopyButton value={newClientCredentials.clientId} label="Client ID" />
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-2.5 py-1.5 rounded bg-white dark:bg-slate-950 border border-amber-200 dark:border-amber-800 font-mono text-[11px] truncate">
                  CLIENT_SECRET={newClientCredentials.clientSecret}
                </code>
                <CopyButton
                  value={newClientCredentials.clientSecret}
                  label="Client Secret"
                />
              </div>
            </div>
          </div>
        )}

        {state?.hasClient && !newClientCredentials && (
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Client ID:</span>
              <code className="font-mono text-slate-900 dark:text-slate-100">
                {state.clientId}
              </code>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Client Secret:</span>
              <code className="font-mono text-slate-500">{state.clientSecretMask}</code>
            </div>
            {state.tokenMask && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Active Access Token:</span>
                <code className="font-mono text-emerald-700 dark:text-emerald-400">
                  {state.tokenMask} ({state.activeTokenCount} active)
                </code>
              </div>
            )}
          </div>
        )}

        {state && (state.authenticated || state.hasClient) && (
          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErrorMsg(null);
                try {
                  await api.revokeOAuthClient(oauthProvider);
                  setNewClientCredentials(null);
                  await onRefresh();
                  showToast(`Revoked ${isMake ? 'Make' : 'Zapier'} OAuth tokens.`);
                } catch (err) {
                  setErrorMsg(
                    err instanceof Error ? err.message : 'Unable to revoke OAuth tokens.'
                  );
                } finally {
                  setBusy(false);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Revoke Tokens &amp; Webhooks</span>
            </button>
          </div>
        )}
      </div>

      {/* Supported Triggers, Actions & Searches */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-slate-500" />
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            2. Supported Modules (7 Triggers · 7 Actions · 3 Searches)
          </h4>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[11px]">
          <div className="space-y-1.5">
            <p className="font-semibold text-slate-800 dark:text-slate-200">
              Triggers (7)
            </p>
            <ul className="space-y-1 text-slate-500 dark:text-slate-400">
              {modules.triggers.map((t) => (
                <li key={t}>• {t}</li>
              ))}
            </ul>
          </div>
          <div className="space-y-1.5">
            <p className="font-semibold text-slate-800 dark:text-slate-200">
              Actions (7)
            </p>
            <ul className="space-y-1 text-slate-500 dark:text-slate-400">
              {modules.actions.map((a) => (
                <li key={a}>• {a}</li>
              ))}
            </ul>
          </div>
          <div className="space-y-1.5">
            <p className="font-semibold text-slate-800 dark:text-slate-200">
              Searches (3)
            </p>
            <ul className="space-y-1 text-slate-500 dark:text-slate-400">
              {modules.searches.map((s) => (
                <li key={s}>• {s}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* Active Webhook Subscriptions */}
      {state && state.webhooks.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Active Webhook Subscriptions ({state.activeWebhookCount})
          </h4>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {state.webhooks.map((sub) => (
              <div key={sub.id} className="py-2 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <code className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                    {sub.event}
                  </code>
                  <span className="text-[10px] text-slate-400">
                    Failures: {sub.failureCount}
                  </span>
                </div>
                <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {sub.targetUrl}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
