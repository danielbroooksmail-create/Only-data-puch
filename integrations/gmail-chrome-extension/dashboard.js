/**
 * LedgerOps Gmail Pipelines — Full Extension Dashboard Logic (v2.1 — 60+ Accounts Ready)
 * Features:
 *   - Strict /macros/s/<id>/exec URL validation & ping.email identity check
 *   - Full context reset + contextEpoch guard on live Gmail account switches (zero stale leakage)
 *   - Client requestId idempotency for Schedule Send (safe retry after timeout)
 *   - Explicit timezone selector with UTC preview
 *   - Normalized {{first_name}} / {{First Name}} matching, HTML-escaped preview, unresolved var warnings
 *   - Sync Bundle v2.1 import/export with credential warning modal
 *   - Account enabled/disabled toggle & fine-grained verification status taxonomy
 */

const STORAGE_KEYS = {
  ACCOUNTS: 'ledgeropsAccounts',
  DRAFTS: 'ledgeropsDrafts',
  SIDEBAR_COLLAPSED: 'ledgeropsSidebarCollapsed',
};

const DEFAULT_FREE_GMAIL_DAILY_LIMIT = 90;
const DEFAULT_WORKSPACE_DAILY_LIMIT = 1500;
const MAX_CONFIGURED_DAILY_LIMIT = 2000;

const HEALTH_CHECK_CONCURRENCY = 5;
const EXEC_PATH_RE = /^(?:\/a\/macros\/[A-Za-z0-9.-]+)?\/macros\/s\/[A-Za-z0-9_-]{10,}\/exec$/;
const MIN_TOKEN_LENGTH = 24;

const params = new URLSearchParams(window.location.search);
const isEmbedded = params.get('embedded') === '1';
const initialEmail = (params.get('email') || '').trim().toLowerCase();
const initialAmbiguous = params.get('ambiguous') === '1';

const state = {
  accounts: {}, // { [email]: { email, url, token, group, enabled, status, verifiedEmail, sheetUrl, lastQuota, lastError, lastChecked } }
  drafts: {},
  activeEmail: initialEmail,
  ambiguousDetection: initialAmbiguous,
  contextEpoch: 0, // Incremented on EVERY account switch to discard stale async responses
  snapshot: null,
  selectedPipelineId: '',
  pipelineData: null,
  sortCol: '',
  sortDir: 'asc',
  previewIndex: 0,
  lastFocusedField: 'composeBody',
  pendingCsv: null,
  pendingConfirmAction: null,
  pendingScheduleRequestId: '',
  batchTesting: false,
  quotaEditEmail: '',
  sidebarCollapsed: false,
  mobileSidebarOpen: false,
};

// ---------------------------------------------------------------------------
// Helpers & Validation
// ---------------------------------------------------------------------------

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpsUrl(raw) {
  try {
    const parsed = new URL(String(raw || ''));
    if (parsed.protocol === 'https:') return parsed.toString();
  } catch {
    // ignore
  }
  return '';
}

function validateAppsScriptUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) throw new Error('Web App URL is required.');
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Web App URL format.');
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'script.google.com') {
    throw new Error('Web App URL must start with https://script.google.com/');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Web App URL must not contain credentials, query parameters, or fragments.');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new Error('Web App URL must use the standard HTTPS port.');
  }
  if (!EXEC_PATH_RE.test(parsed.pathname)) {
    throw new Error('Web App URL must end with /macros/s/<deploymentId>/exec (copy the Web App URL, not the editor URL).');
  }
  return `https://script.google.com${parsed.pathname}`;
}

function isValidEmail(email) {
  const clean = String(email || '').trim();
  if (!clean || clean.length > 254 || /[\s<>(),;:"'[\]\\]/.test(clean)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean);
}

function classifyClientError(err) {
  const msg = String((err && err.message) || err || '').toLowerCase();
  const code = String((err && err.code) || '').toUpperCase();
  if (
    code === 'UNAUTHORIZED' ||
    code === 'INVALID_SIGNATURE' ||
    code === 'REPLAY_DETECTED' ||
    code === 'TOKEN_TOO_SHORT' ||
    code === 'RATE_LIMITED' ||
    msg.includes('unauthorized') ||
    msg.includes('signature') ||
    msg.includes('secret_token') ||
    msg.includes('replay')
  ) {
    return 'Authentication failed';
  }
  if (
    code === 'ACCOUNT_MISMATCH' ||
    code === 'NON_JSON_RESPONSE' ||
    msg.includes('html') ||
    msg.includes('execute as: me') ||
    msg.includes('mismatch') ||
    msg.includes('/macros/s/')
  ) {
    return 'Deployment error';
  }
  if (code === 'TIMEOUT' || code === 'NETWORK_ERROR' || msg.includes('timed out') || msg.includes('network')) {
    return 'Network error';
  }
  return 'Deployment error';
}

function getAccountStatus(acct) {
  if (!acct) return 'Not verified';
  if (acct.enabled === false) return 'Disabled';
  if (acct.status && acct.status !== 'Connected') return acct.status;
  if (acct.lastError) return classifyClientError(acct.lastError);
  if (acct.verifiedEmail && acct.verifiedEmail.toLowerCase() === acct.email.toLowerCase() && acct.lastChecked) {
    return 'Connected';
  }
  return 'Not verified';
}

function normalizeAccountType(raw) {
  return raw === 'workspace' ? 'workspace' : 'free_gmail';
}

function getDefaultDailyLimit(accountType) {
  return normalizeAccountType(accountType) === 'workspace'
    ? DEFAULT_WORKSPACE_DAILY_LIMIT
    : DEFAULT_FREE_GMAIL_DAILY_LIMIT;
}

function normalizeDailyLimit(raw, accountType) {
  const num = Number(raw);
  if (Number.isFinite(num) && num >= 1) {
    return Math.min(MAX_CONFIGURED_DAILY_LIMIT, Math.max(1, Math.floor(num)));
  }
  return getDefaultDailyLimit(accountType);
}

function getEffectiveRemainingQuota(acct, upstreamQuota) {
  const type = normalizeAccountType(acct && acct.accountType);
  const dailyLimit = normalizeDailyLimit(acct && acct.dailyLimit, type);
  const upstream =
    typeof upstreamQuota === 'number' && Number.isFinite(upstreamQuota)
      ? Math.max(0, Math.floor(upstreamQuota))
      : typeof (acct && acct.lastQuota) === 'number' && Number.isFinite(acct.lastQuota)
        ? Math.max(0, Math.floor(acct.lastQuota))
        : null;
  if (upstream === null) return { dailyLimit, accountType: type, upstream: null, effective: null };
  return {
    dailyLimit,
    accountType: type,
    upstream,
    effective: Math.min(upstream, dailyLimit),
  };
}

function parseEmailList(raw) {
  const parts = String(raw || '').split(/[,;\n\r]+/);
  const seen = new Set();
  const out = [];
  parts.forEach((p) => {
    const clean = p.trim();
    if (!clean || !isValidEmail(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  });
  return out;
}

function makeClientRequestId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return 'req_' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function showToast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 4200);
}

function setBanner(html, isError = false) {
  const slot = $('bannerSlot');
  if (!html) {
    slot.innerHTML = '';
    return;
  }
  slot.innerHTML = `<div class="banner ${isError ? 'error' : ''}"><span>${html}</span><button class="btn btn-ghost btn-sm" id="dismissBannerBtn" type="button">Dismiss</button></div>`;
  const btn = $('dismissBannerBtn');
  if (btn) btn.addEventListener('click', () => setBanner(''));
}

function openConfirmModal(title, body, onConfirm, buttonLabel = 'Confirm') {
  $('confirmModalTitle').textContent = title;
  $('confirmModalBody').textContent = body;
  $('okConfirmBtn').textContent = buttonLabel;
  state.pendingConfirmAction = onConfirm;
  $('confirmModal').classList.remove('hidden');
}

function closeConfirmModal() {
  state.pendingConfirmAction = null;
  $('confirmModal').classList.add('hidden');
}

async function runWithConcurrency(items, limit, workerFn) {
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      await workerFn(items[i], i);
    }
  });
  await Promise.all(runners);
}

async function loadStorage() {
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.ACCOUNTS,
    STORAGE_KEYS.DRAFTS,
    STORAGE_KEYS.SIDEBAR_COLLAPSED,
  ]);
  state.accounts = data[STORAGE_KEYS.ACCOUNTS] || {};
  state.drafts = data[STORAGE_KEYS.DRAFTS] || {};
  state.sidebarCollapsed = Boolean(data[STORAGE_KEYS.SIDEBAR_COLLAPSED]);
  applySidebarState();
  if (!state.activeEmail && !state.ambiguousDetection) {
    const keys = Object.keys(state.accounts).sort();
    if (keys.length > 0) state.activeEmail = keys[0];
  }
}

function isMobileViewport() {
  return window.innerWidth <= 900;
}

function applySidebarState() {
  const appEl = $('app');
  const backdrop = $('sidebarBackdrop');
  const mobile = isMobileViewport();
  if (appEl) {
    appEl.classList.toggle('sidebar-collapsed', Boolean(state.sidebarCollapsed));
    appEl.classList.toggle('mobile-sidebar-open', mobile && Boolean(state.mobileSidebarOpen));
  }
  if (backdrop) {
    backdrop.classList.toggle('hidden', !(mobile && state.mobileSidebarOpen));
  }
  const btn = $('sidebarToggleBtn');
  if (btn) {
    const isOpen = mobile ? state.mobileSidebarOpen : !state.sidebarCollapsed;
    btn.title = isOpen ? 'Collapse sidebar' : 'Expand sidebar';
    btn.setAttribute('aria-expanded', String(isOpen));
  }
}

async function saveAccounts() {
  await chrome.storage.local.set({ [STORAGE_KEYS.ACCOUNTS]: state.accounts });
}

async function saveCurrentDraft() {
  if (!state.activeEmail) return;
  state.drafts[state.activeEmail] = {
    campaignName: $('composeCampaignName').value,
    senderName: $('composeSenderName').value,
    replyTo: $('composeReplyTo').value,
    ccCol: $('composeCcCol').value,
    bccCol: $('composeBccCol').value,
    ccExtra: $('composeCcExtra').value,
    bccExtra: $('composeBccExtra').value,
    subject: $('composeSubject').value,
    body: $('composeBody').value,
    isHtml: $('composeIsHtml').checked,
    pipelineId: $('composePipelineSelect').value,
    emailCol: $('composeEmailCol').value,
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.DRAFTS]: state.drafts });
}

function restoreDraftForActiveAccount() {
  const d = (state.activeEmail && state.drafts[state.activeEmail]) || {};
  $('composeCampaignName').value = d.campaignName || '';
  $('composeSenderName').value = d.senderName || '';
  $('composeReplyTo').value = d.replyTo || '';
  $('composeCcExtra').value = d.ccExtra || '';
  $('composeBccExtra').value = d.bccExtra || '';
  $('composeSubject').value = d.subject || '';
  $('composeBody').value = d.body || '';
  $('composeIsHtml').checked = Boolean(d.isHtml);
  state.selectedPipelineId = d.pipelineId || '';
}

/**
 * Fully resets all in-memory & rendered dashboard state for the previous account.
 * Called before switching to any different Gmail account or when detection becomes ambiguous.
 */
function clearAccountContext(nextEmail, ambiguous = false) {
  state.contextEpoch += 1;
  state.activeEmail = (nextEmail || '').trim().toLowerCase();
  state.ambiguousDetection = Boolean(ambiguous);
  state.snapshot = null;
  state.pipelineData = null;
  state.selectedPipelineId = '';
  state.previewIndex = 0;
  state.sortCol = '';
  state.pendingScheduleRequestId = '';

  // Close modals and campaign logs so previous account info never stays visible
  $('scheduleModal').classList.add('hidden');
  $('importModal').classList.add('hidden');
  closeConfirmModal();
  $('campaignLogsPanel').classList.add('hidden');
  $('campaignLogsTable').innerHTML = '';

  // Clear preview and quota chrome immediately
  $('sidebarQuota').textContent = '—';
  $('sidebarQuotaBar').style.width = '0%';
  $('openSheetLink').classList.add('hidden');
  $('openSheetLink').removeAttribute('href');
  $('previewRowMeta').textContent = 'Row 0 of 0';
  $('previewTo').textContent = '—';
  $('previewSubject').textContent = '—';
  $('previewBodyText').textContent = 'Select a pipeline with rows to preview.';
  $('previewBodyText').classList.remove('hidden');
  $('previewBodyHtml').classList.add('hidden');
  $('previewBodyHtml').srcdoc = '';
  $('unresolvedVarsWarn').classList.add('hidden');

  restoreDraftForActiveAccount();
  renderAccountSelector();
  renderOverview();
  renderPipelinesList();
  renderSpreadsheet();
  renderCampaigns();
  populateComposeSelectors();
}

function getActiveAccount() {
  if (!state.activeEmail) return null;
  return state.accounts[state.activeEmail] || null;
}

async function gasCall(action, payload = {}, overrideAccount = null) {
  const acct = overrideAccount || getActiveAccount();
  if (!acct || !acct.url || !acct.token) {
    throw new Error('This Gmail account is not linked yet. Open "Accounts & Setup" to link it.');
  }
  if (acct.enabled === false) {
    throw new Error(`Account "${acct.email}" is disabled. Enable it in Accounts & Setup first.`);
  }
  const response = await chrome.runtime.sendMessage({
    type: 'GAS_REQUEST',
    url: acct.url,
    token: acct.token,
    action,
    payload,
  });
  if (!response) {
    throw new Error('No response from extension background worker.');
  }
  if (!response.ok) {
    const err = new Error((response.data && response.data.error) || response.error || 'Apps Script request failed.');
    err.code = response.code || (response.data && response.data.code) || '';
    err.data = response.data || null;
    throw err;
  }
  return response.data;
}

function normalizeTokenKey(key) {
  return String(key || '').trim().toLowerCase().replace(/[\s_\-]+/g, '_');
}

function applyVariables(template, rowObj, { htmlEscapeValues = false } = {}) {
  const normMap = {};
  Object.keys(rowObj || {}).forEach((k) => {
    normMap[normalizeTokenKey(k)] = rowObj[k];
  });
  const unresolvedSet = new Set();
  const text = String(template || '').replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, rawKey) => {
    const key = String(rawKey || '').trim();
    let val;
    let found = false;
    if (rowObj && Object.prototype.hasOwnProperty.call(rowObj, key)) {
      val = rowObj[key];
      found = true;
    } else {
      const nk = normalizeTokenKey(key);
      if (Object.prototype.hasOwnProperty.call(normMap, nk)) {
        val = normMap[nk];
        found = true;
      }
    }
    if (!found) {
      unresolvedSet.add(key);
      return '';
    }
    const str = String(val ?? '');
    return htmlEscapeValues ? escapeHtml(str) : str;
  });
  return { text, unresolved: Array.from(unresolvedSet) };
}

function formatDateTimeShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Converts a local date+time string in a chosen IANA timezone (or 'local') into a UTC Date.
 */
function zonedDateTimeToUtc(dateStr, timeStr, tz) {
  if (!dateStr || !timeStr) return null;
  if (!tz || tz === 'local') {
    const d = new Date(`${dateStr}T${timeStr}`);
    return isNaN(d.getTime()) ? null : d;
  }
  const [y, m, day] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  if (!y || !m || !day || isNaN(hh) || isNaN(mm)) return null;
  if (tz === 'UTC') {
    return new Date(Date.UTC(y, m - 1, day, hh, mm, 0));
  }
  // Resolve offset using Intl.DateTimeFormat for the target date/time
  const guessUtc = new Date(Date.UTC(y, m - 1, day, hh, mm, 0));
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(guessUtc);
  const getPart = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
  const tzYear = getPart('year');
  const tzMonth = getPart('month');
  const tzDay = getPart('day');
  let tzHour = getPart('hour');
  if (tzHour === 24) tzHour = 0;
  const tzMin = getPart('minute');
  const tzAsUtcMs = Date.UTC(tzYear, tzMonth - 1, tzDay, tzHour, tzMin, 0);
  const offsetMs = tzAsUtcMs - guessUtc.getTime();
  return new Date(guessUtc.getTime() - offsetMs);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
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
  return rows.filter((r) => r.some((cell) => String(cell).trim() !== ''));
}

function neutralizeSpreadsheetCell(val) {
  const s = String(val ?? '');
  return /^[\s\u00A0]*[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

function toCsvCell(val) {
  const s = neutralizeSpreadsheetCell(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Navigation & Header
// ---------------------------------------------------------------------------

const VIEW_META = {
  overview: ['Overview', 'Per-account pipelines, charts & serverless scheduling (v2.2)'],
  pipelines: ['Pipelines', 'Full spreadsheet view backed by your private Google Sheet'],
  compose: ['Compose & Variables', 'Pick a pipeline to turn every column header into a clickable variable'],
  campaigns: ['Campaigns & Queue', 'Runs automatically on Google servers even when your PC is off'],
  accounts: ['Accounts & Setup', 'Manage Gmail accounts, daily send quotas & verification'],
};

function switchView(viewId) {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewId);
  });
  document.querySelectorAll('.view').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${viewId}`);
  });
  const [title, subtitle] = VIEW_META[viewId] || ['Dashboard', ''];
  $('pageTitle').textContent = title;
  $('pageSubtitle').textContent = subtitle;

  if (viewId === 'compose') {
    populateComposeSelectors();
  } else if (viewId === 'campaigns') {
    renderCampaigns();
  } else if (viewId === 'accounts') {
    renderAccountsView();
  }
  if (isMobileViewport() && state.mobileSidebarOpen) {
    state.mobileSidebarOpen = false;
    applySidebarState();
  }
}

function getFleetStats() {
  const all = Object.values(state.accounts);
  const groups = new Set();
  let connected = 0;
  let errors = 0;
  let disabled = 0;
  let totalQuota = 0;
  let reliableQuotaCount = 0;
  all.forEach((a) => {
    if (a.group) groups.add(a.group);
    const st = getAccountStatus(a);
    if (st === 'Disabled') disabled++;
    else if (st === 'Connected') {
      connected++;
      const qInfo = getEffectiveRemainingQuota(a);
      if (qInfo.effective !== null) {
        totalQuota += qInfo.effective;
        reliableQuotaCount++;
      }
    } else if (st === 'Authentication failed' || st === 'Network error' || st === 'Deployment error') {
      errors++;
    }
  });
  return { total: all.length, connected, errors, disabled, totalQuota, reliableQuotaCount, groupCount: groups.size };
}

function renderAccountSelector() {
  const sel = $('activeAccountSelect');
  const q = ($('accountQuickFilter').value || '').trim().toLowerCase();
  const allKeys = Object.keys(state.accounts).sort();
  if (state.activeEmail && !state.accounts[state.activeEmail]) {
    allKeys.unshift(state.activeEmail);
  }
  const filteredKeys = allKeys.filter((email) => {
    if (!q) return true;
    const grp = (state.accounts[email]?.group || '').toLowerCase();
    return email.includes(q) || grp.includes(q);
  });

  $('sidebarAcctCount').textContent = String(Object.keys(state.accounts).length);
  const stats = getFleetStats();
  $('totalFleetQuotaHint').textContent =
    stats.reliableQuotaCount > 0
      ? `Verified fleet: ${stats.totalQuota.toLocaleString()} left (${stats.reliableQuotaCount}/${stats.total})`
      : 'Verify accounts to read live quota';

  sel.innerHTML = '';
  if (state.ambiguousDetection && !state.activeEmail) {
    const promptOpt = document.createElement('option');
    promptOpt.value = '';
    promptOpt.textContent = 'Select Gmail account...';
    promptOpt.selected = true;
    sel.appendChild(promptOpt);
  }
  if (filteredKeys.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = allKeys.length === 0 ? 'No account configured' : 'No match';
    sel.appendChild(opt);
    $('connectionMeta').textContent = allKeys.length === 0 ? 'Go to Accounts & Setup' : 'Clear filter above';
    return;
  }

  filteredKeys.forEach((email) => {
    const opt = document.createElement('option');
    opt.value = email;
    const saved = state.accounts[email];
    const grpPrefix = saved && saved.group ? `[${saved.group}] ` : '';
    const disabledTag = saved && saved.enabled === false ? ' [Disabled]' : '';
    const qInfo = saved ? getEffectiveRemainingQuota(saved) : null;
    const quotaSuffix =
      saved && saved.enabled !== false && getAccountStatus(saved) === 'Connected' && qInfo && qInfo.effective !== null
        ? ` (${qInfo.effective})`
        : '';
    opt.textContent = saved ? `${grpPrefix}${email}${quotaSuffix}${disabledTag}` : `${email} (not linked)`;
    if (email === state.activeEmail) opt.selected = true;
    sel.appendChild(opt);
  });

  const acct = getActiveAccount();
  if (state.ambiguousDetection && !state.activeEmail) {
    $('connectionMeta').textContent = 'Account detection uncertain — choose manually';
  } else if (!acct) {
    $('connectionMeta').textContent = 'Not linked yet';
  } else {
    const st = getAccountStatus(acct);
    const qInfo = getEffectiveRemainingQuota(acct);
    $('connectionMeta').textContent = `${st}${acct.group ? ' • ' + acct.group : ''}${st === 'Connected' && qInfo.effective !== null ? ' • ' + qInfo.effective + '/' + qInfo.dailyLimit + ' cap' : ''}`;
  }
}

// ---------------------------------------------------------------------------
// Data Loading & Snapshot Rendering (Epoch-Guarded)
// ---------------------------------------------------------------------------

async function loadSnapshot({ quiet = false } = {}) {
  const epoch = state.contextEpoch;
  const emailAtStart = state.activeEmail;
  const acct = getActiveAccount();

  if (state.ambiguousDetection && !emailAtStart) {
    setBanner(
      'Active Gmail account could not be confirmed automatically. Select your exact account from the sidebar dropdown before running any action.'
    );
    return;
  }
  if (!acct) {
    state.snapshot = null;
    renderOverview();
    renderPipelinesList();
    renderCampaigns();
    setBanner(
      emailAtStart
        ? `Account <strong>${escapeHtml(emailAtStart)}</strong> is not linked yet. Open <strong>Accounts &amp; Setup</strong> to link it.`
        : 'Welcome! Go to <strong>Accounts &amp; Setup</strong> to link your Gmail accounts.'
    );
    return;
  }
  if (acct.enabled === false) {
    state.snapshot = null;
    renderOverview();
    renderPipelinesList();
    renderCampaigns();
    setBanner(`Account <strong>${escapeHtml(emailAtStart)}</strong> is currently disabled. Enable it in Accounts &amp; Setup to load data.`);
    return;
  }

  try {
    if (!quiet) $('refreshBtn').disabled = true;
    const snap = await gasCall('getDashboardSnapshot', {}, acct);

    // Discard stale responses if the user switched accounts while the request was in flight
    if (epoch !== state.contextEpoch || emailAtStart !== state.activeEmail) {
      return;
    }

    // Verify deployment actually belongs to the active Gmail account
    const reportedEmail = String(snap.email || '').trim().toLowerCase();
    if (reportedEmail && reportedEmail !== emailAtStart.toLowerCase()) {
      const mismatchErr = new Error(
        `Account mismatch: Web App belongs to "${reportedEmail}", not "${emailAtStart}".`
      );
      mismatchErr.code = 'ACCOUNT_MISMATCH';
      throw mismatchErr;
    }

    state.snapshot = snap;
    acct.sheetUrl = snap.sheetUrl || acct.sheetUrl;
    acct.lastQuota = typeof snap.remainingQuota === 'number' ? snap.remainingQuota : null;
    acct.verifiedEmail = reportedEmail || emailAtStart;
    acct.status = 'Connected';
    acct.lastError = '';
    acct.lastChecked = new Date().toISOString();
    await saveAccounts();
    setBanner('');

    const qInfo = getEffectiveRemainingQuota(acct, snap.remainingQuota);
    const q = qInfo.effective ?? 0;
    const pctRef = Math.max(1, qInfo.dailyLimit);
    $('sidebarQuota').textContent = `${q} left today`;
    $('sidebarQuotaBar').style.width = `${Math.max(0, Math.min(100, Math.round((q / pctRef) * 100)))}%`;
    $('totalFleetQuotaHint').textContent = `Cap: ${qInfo.dailyLimit}/day • Google: ${qInfo.upstream ?? '—'}`;
    const safeSheet = safeHttpsUrl(snap.sheetUrl);
    if (safeSheet) {
      $('openSheetLink').href = safeSheet;
      $('openSheetLink').classList.remove('hidden');
    } else {
      $('openSheetLink').classList.add('hidden');
    }

    renderAccountSelector();
    renderOverview();
    renderPipelinesList();
    renderCampaigns();

    if (!state.selectedPipelineId && snap.pipelines.length > 0) {
      state.selectedPipelineId = snap.pipelines[0].id;
    }
    if (state.selectedPipelineId && snap.pipelines.some((p) => p.id === state.selectedPipelineId)) {
      await loadPipelineData(state.selectedPipelineId, true);
    } else {
      state.pipelineData = null;
      renderSpreadsheet();
      populateComposeSelectors();
    }
  } catch (err) {
    if (epoch !== state.contextEpoch || emailAtStart !== state.activeEmail) {
      return;
    }
    acct.status = classifyClientError(err);
    acct.lastError = err.message;
    acct.lastChecked = new Date().toISOString();
    await saveAccounts();
    renderAccountSelector();
    setBanner(`Connection failed (${escapeHtml(acct.status)}): ${escapeHtml(err.message)}`, true);
    if (!quiet) showToast(err.message, true);
  } finally {
    if (!quiet) $('refreshBtn').disabled = false;
  }
}

async function loadPipelineData(pipelineId, quiet = false) {
  if (!pipelineId) return;
  const epoch = state.contextEpoch;
  const emailAtStart = state.activeEmail;
  try {
    const res = await gasCall('getPipeline', { pipelineId });
    if (epoch !== state.contextEpoch || emailAtStart !== state.activeEmail) return;
    state.pipelineData = res.pipeline;
    state.selectedPipelineId = pipelineId;
    state.previewIndex = 0;
    renderSpreadsheet();
    populateComposeSelectors();
  } catch (err) {
    if (epoch !== state.contextEpoch || emailAtStart !== state.activeEmail) return;
    if (!quiet) showToast(err.message, true);
  }
}

// ---------------------------------------------------------------------------
// Overview View
// ---------------------------------------------------------------------------

function renderOverview() {
  const snap = state.snapshot;
  const pipelines = (snap && snap.pipelines) || [];
  const campaigns = (snap && snap.campaigns) || [];
  const logs = (snap && snap.recentLogs) || [];

  const totalLeads = pipelines.reduce((sum, p) => sum + Number(p.rowCount || 0), 0);
  const totalSent = campaigns.reduce((sum, c) => sum + Number(c.sentCount || 0), 0);
  const totalPending = campaigns.reduce((sum, c) => sum + Number(c.pendingCount || 0), 0);
  const totalFailed = campaigns.reduce((sum, c) => sum + Number(c.failedCount || 0), 0);

  $('kpiPipelines').textContent = String(pipelines.length);
  $('kpiLeads').textContent = String(totalLeads);
  $('kpiSentPending').textContent = `${totalSent} / ${totalPending}`;
  $('kpiFailedSub').textContent = `${totalFailed} failed`;
  const activeAcct = getActiveAccount();
  const qInfo = snap && activeAcct ? getEffectiveRemainingQuota(activeAcct, snap.remainingQuota) : null;
  $('kpiQuota').textContent = qInfo && qInfo.effective !== null ? `${qInfo.effective} / ${qInfo.dailyLimit}` : '—';
  $('kpiTriggersSub').textContent = snap
    ? `${snap.activeTriggers || 0} active cloud trigger(s) • Google: ${snap.remainingQuota}`
    : 'Not connected';

  const pBox = $('pipelineChart');
  if (pipelines.length === 0) {
    pBox.innerHTML = '<div class="empty-state">No pipelines yet. Push from LedgerOps or import a CSV in the Pipelines tab.</div>';
  } else {
    const maxRows = Math.max(1, ...pipelines.map((p) => Number(p.rowCount || 0)));
    pBox.innerHTML = pipelines
      .slice(0, 8)
      .map((p) => {
        const count = Number(p.rowCount || 0);
        const pct = Math.max(2, Math.round((count / maxRows) * 100));
        return `<div class="bar-row">
          <div class="bar-label" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          <div class="bar-val">${count}</div>
        </div>`;
      })
      .join('');
  }

  const cBox = $('campaignChart');
  const maxC = Math.max(1, totalSent, totalPending, totalFailed);
  cBox.innerHTML = `
    <div class="bar-row">
      <div class="bar-label">Sent</div>
      <div class="bar-track"><div class="bar-fill ok" style="width:${Math.round((totalSent / maxC) * 100)}%"></div></div>
      <div class="bar-val">${totalSent}</div>
    </div>
    <div class="bar-row">
      <div class="bar-label">Pending Queue</div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.round((totalPending / maxC) * 100)}%"></div></div>
      <div class="bar-val">${totalPending}</div>
    </div>
    <div class="bar-row">
      <div class="bar-label">Failed</div>
      <div class="bar-track"><div class="bar-fill err" style="width:${Math.round((totalFailed / maxC) * 100)}%"></div></div>
      <div class="bar-val">${totalFailed}</div>
    </div>
  `;

  const logBox = $('recentLogsList');
  if (logs.length === 0) {
    logBox.innerHTML = '<div class="empty-state">No execution logs yet.</div>';
  } else {
    logBox.innerHTML = `<table class="data-table">
      <thead><tr><th>Time</th><th>Level</th><th>Action</th><th>Details</th></tr></thead>
      <tbody>
        ${logs
          .slice(0, 20)
          .map(
            (l) => `<tr>
              <td>${escapeHtml(formatDateTimeShort(l.timestamp))}</td>
              <td><span class="status-badge ${l.level === 'ERROR' ? 'FAILED' : l.level === 'WARN' ? 'PAUSED' : 'SENT'}">${escapeHtml(l.level)}</span></td>
              <td>${escapeHtml(l.action)}</td>
              <td title="${escapeHtml(l.details)}">${escapeHtml(l.details)}</td>
            </tr>`
          )
          .join('')}
      </tbody>
    </table>`;
  }
}

// ---------------------------------------------------------------------------
// Pipelines Spreadsheet View
// ---------------------------------------------------------------------------

function renderPipelinesList() {
  const pipelines = (state.snapshot && state.snapshot.pipelines) || [];
  const sel = $('pipelineSelect');
  sel.innerHTML = '';
  if (pipelines.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No pipelines yet';
    sel.appendChild(opt);
    return;
  }
  pipelines.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.name} (${p.rowCount})`;
    if (p.id === state.selectedPipelineId) opt.selected = true;
    sel.appendChild(opt);
  });
}

function getFilteredSortedRows() {
  const p = state.pipelineData;
  if (!p) return [];
  const search = $('pipelineSearch').value.trim().toLowerCase();
  const filterCol = $('pipelineFilterCol').value;
  const filterVal = $('pipelineFilterVal').value.trim().toLowerCase();

  let rows = p.rows.filter((r) => {
    if (search) {
      const hit = p.headers.some((h) => String(r.cells[h] || '').toLowerCase().includes(search));
      if (!hit) return false;
    }
    if (filterCol && filterVal) {
      if (!String(r.cells[filterCol] || '').toLowerCase().includes(filterVal)) return false;
    }
    return true;
  });

  if (state.sortCol) {
    const dir = state.sortDir === 'desc' ? -1 : 1;
    rows = rows.slice().sort((a, b) => {
      const av = String(a.cells[state.sortCol] || '');
      const bv = String(b.cells[state.sortCol] || '');
      const an = Number(av.replace(/[^0-9.-]/g, ''));
      const bn = Number(bv.replace(/[^0-9.-]/g, ''));
      if (av !== '' && bv !== '' && Number.isFinite(an) && Number.isFinite(bn)) {
        return (an - bn) * dir;
      }
      return av.localeCompare(bv) * dir;
    });
  }
  return rows;
}

function renderSpreadsheet() {
  const container = $('spreadsheetContainer');
  const meta = $('pipelineMetaBar');
  const filterSel = $('pipelineFilterCol');
  const p = state.pipelineData;

  if (!p) {
    meta.textContent = 'Select a pipeline, push from LedgerOps, or import a CSV file.';
    container.innerHTML = '<div class="empty-state">No pipeline loaded.</div>';
    filterSel.innerHTML = '<option value="">Filter column...</option>';
    return;
  }

  const prevFilter = filterSel.value;
  filterSel.innerHTML =
    '<option value="">Filter column...</option>' +
    p.headers.map((h) => `<option value="${escapeHtml(h)}" ${h === prevFilter ? 'selected' : ''}>${escapeHtml(h)}</option>`).join('');

  const rows = getFilteredSortedRows();
  meta.textContent = `${p.name} • Showing ${rows.length} of ${p.rows.length} rows • ${p.headers.length} columns • Double-click any cell to edit`;

  if (p.headers.length === 0) {
    container.innerHTML = '<div class="empty-state">Pipeline has no headers yet.</div>';
    return;
  }

  const thead = `<thead><tr>
    <th class="row-num">#</th>
    ${p.headers
      .map((h) => {
        const arrow = state.sortCol === h ? (state.sortDir === 'asc' ? ' ▲' : ' ▼') : '';
        return `<th data-sort-col="${escapeHtml(h)}">${escapeHtml(h)}${arrow}</th>`;
      })
      .join('')}
    <th>Actions</th>
  </tr></thead>`;

  const tbody = rows.length
    ? rows
        .map(
          (r, idx) => `<tr data-row-id="${escapeHtml(r.id)}">
            <td class="row-num">${idx + 1}</td>
            ${p.headers
              .map(
                (h) => `<td class="editable" data-col="${escapeHtml(h)}" title="${escapeHtml(r.cells[h] || '')}">${escapeHtml(r.cells[h] || '')}</td>`
              )
              .join('')}
            <td><button type="button" class="btn btn-danger-ghost btn-sm" data-delete-row="${escapeHtml(r.id)}">Delete</button></td>
          </tr>`
        )
        .join('')
    : `<tr><td colspan="${p.headers.length + 2}" class="empty-state">No matching rows.</td></tr>`;

  container.innerHTML = `<table class="data-table">${thead}<tbody>${tbody}</tbody></table>`;

  container.querySelectorAll('th[data-sort-col]').forEach((th) => {
    th.addEventListener('click', () => {
      const col = th.dataset.sortCol;
      if (state.sortCol === col) {
        state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortCol = col;
        state.sortDir = 'asc';
      }
      renderSpreadsheet();
    });
  });

  container.querySelectorAll('button[data-delete-row]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rowId = btn.dataset.deleteRow;
      try {
        await gasCall('deletePipelineRow', { pipelineId: p.id, rowId });
        p.rows = p.rows.filter((r) => r.id !== rowId);
        renderSpreadsheet();
        showToast('Row deleted');
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  container.querySelectorAll('td.editable').forEach((td) => {
    td.addEventListener('dblclick', () => {
      if (td.querySelector('input')) return;
      const tr = td.closest('tr');
      const rowId = tr.dataset.rowId;
      const col = td.dataset.col;
      const rowObj = p.rows.find((r) => r.id === rowId);
      if (!rowObj) return;
      const original = rowObj.cells[col] || '';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'cell-editor';
      input.value = original;
      td.textContent = '';
      td.appendChild(input);
      input.focus();
      input.select();

      const commit = async () => {
        const nextVal = input.value;
        td.textContent = nextVal;
        td.title = nextVal;
        if (nextVal === original) return;
        rowObj.cells[col] = nextVal;
        try {
          await gasCall('updatePipelineRow', {
            pipelineId: p.id,
            rowId,
            cells: { [col]: nextVal },
          });
          showToast('Saved to Google Sheet');
        } catch (err) {
          rowObj.cells[col] = original;
          td.textContent = original;
          showToast(err.message, true);
        }
      };

      input.addEventListener('blur', commit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') input.blur();
        else if (e.key === 'Escape') {
          input.value = original;
          input.blur();
        }
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Compose & Dynamic {{Header}} Variables (HTML-Safe Preview + Unresolved Warning)
// ---------------------------------------------------------------------------

function populateComposeSelectors() {
  const pipelines = (state.snapshot && state.snapshot.pipelines) || [];
  const pSel = $('composePipelineSelect');
  const prevId = pSel.value || state.selectedPipelineId;
  pSel.innerHTML = '';
  if (pipelines.length === 0) {
    pSel.innerHTML = '<option value="">No pipelines available</option>';
    $('composeEmailCol').innerHTML = '<option value="">—</option>';
    $('variableChips').innerHTML = '<span class="muted">Import or sync a pipeline first.</span>';
    updatePreview();
    return;
  }
  pipelines.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.name} (${p.rowCount} rows)`;
    if (p.id === prevId) opt.selected = true;
    pSel.appendChild(opt);
  });

  if (pSel.value && (!state.pipelineData || state.pipelineData.id !== pSel.value)) {
    void loadPipelineData(pSel.value, true);
    return;
  }

  const headers = (state.pipelineData && state.pipelineData.headers) || [];
  const eSel = $('composeEmailCol');
  const savedDraft = state.drafts[state.activeEmail];
  const prevEmailCol = eSel.value || (savedDraft && savedDraft.emailCol) || '';
  eSel.innerHTML = headers
    .map((h) => `<option value="${escapeHtml(h)}">${escapeHtml(h)}</option>`)
    .join('');
  if (prevEmailCol && headers.includes(prevEmailCol)) {
    eSel.value = prevEmailCol;
  } else {
    const guessed = headers.find((h) => /e-?mail/i.test(h)) || headers[0] || '';
    eSel.value = guessed;
  }

  const ccSel = $('composeCcCol');
  const bccSel = $('composeBccCol');
  const prevCc = ccSel.value || (savedDraft && savedDraft.ccCol) || '';
  const prevBcc = bccSel.value || (savedDraft && savedDraft.bccCol) || '';
  const optHtml = '<option value="">None</option>' + headers.map((h) => `<option value="${escapeHtml(h)}">${escapeHtml(h)}</option>`).join('');
  ccSel.innerHTML = optHtml;
  bccSel.innerHTML = optHtml;
  ccSel.value = prevCc && headers.includes(prevCc) ? prevCc : '';
  bccSel.value = prevBcc && headers.includes(prevBcc) ? prevBcc : '';

  const chips = $('variableChips');
  if (headers.length === 0) {
    chips.innerHTML = '<span class="muted">No columns in selected pipeline.</span>';
  } else {
    chips.innerHTML = headers
      .map(
        (h) =>
          `<button type="button" class="var-chip" data-var="{{${escapeHtml(h)}}}">{{${escapeHtml(h)}}}</button>`
      )
      .join('');
    chips.querySelectorAll('.var-chip').forEach((btn) => {
      btn.addEventListener('click', () => insertVariableAtCursor(btn.dataset.var));
    });
  }

  if (!$('composeCampaignName').value && state.pipelineData) {
    $('composeCampaignName').value = `${state.pipelineData.name} Outreach`;
  }

  updatePreview();
}

function insertVariableAtCursor(tokenText) {
  const field = $(state.lastFocusedField) || $('composeBody');
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? field.value.length;
  field.value = field.value.slice(0, start) + tokenText + field.value.slice(end);
  field.focus();
  const pos = start + tokenText.length;
  field.setSelectionRange(pos, pos);
  state.pendingScheduleRequestId = '';
  void saveCurrentDraft();
  updatePreview();
}

function updatePreview() {
  const p = state.pipelineData;
  const subjectTpl = $('composeSubject').value;
  const bodyTpl = $('composeBody').value;
  const isHtml = $('composeIsHtml').checked;
  const emailCol = $('composeEmailCol').value;
  const ccCol = $('composeCcCol').value;
  const bccCol = $('composeBccCol').value;
  const ccExtra = $('composeCcExtra').value;
  const bccExtra = $('composeBccExtra').value;
  const warnBox = $('unresolvedVarsWarn');

  if (!p || p.rows.length === 0) {
    $('previewRowMeta').textContent = 'Row 0 of 0';
    $('previewTo').textContent = '—';
    $('previewCcLine').classList.add('hidden');
    $('previewBccLine').classList.add('hidden');
    $('previewSubject').textContent = subjectTpl || '—';
    $('previewBodyText').textContent = bodyTpl || 'Select a pipeline with rows to preview.';
    $('previewBodyText').classList.remove('hidden');
    $('previewBodyHtml').classList.add('hidden');
    warnBox.classList.add('hidden');
    return;
  }

  const idx = Math.max(0, Math.min(p.rows.length - 1, state.previewIndex));
  state.previewIndex = idx;
  const row = p.rows[idx].cells;
  $('previewRowMeta').textContent = `Row ${idx + 1} of ${p.rows.length}`;
  $('previewTo').textContent = row[emailCol] || '(empty)';

  const ccRaw = [
    ccExtra ? applyVariables(ccExtra, row, { htmlEscapeValues: false }).text : '',
    ccCol ? String(row[ccCol] || '') : '',
  ].filter(Boolean).join(',');
  const bccRaw = [
    bccExtra ? applyVariables(bccExtra, row, { htmlEscapeValues: false }).text : '',
    bccCol ? String(row[bccCol] || '') : '',
  ].filter(Boolean).join(',');
  const ccList = parseEmailList(ccRaw);
  const bccList = parseEmailList(bccRaw);
  $('previewCcLine').classList.toggle('hidden', ccList.length === 0);
  $('previewCc').textContent = ccList.join(', ');
  $('previewBccLine').classList.toggle('hidden', bccList.length === 0);
  $('previewBcc').textContent = bccList.join(', ');

  const subjRes = applyVariables(subjectTpl, row, { htmlEscapeValues: false });
  const bodyRes = applyVariables(bodyTpl, row, { htmlEscapeValues: isHtml });
  const unresolved = Array.from(new Set([...subjRes.unresolved, ...bodyRes.unresolved]));

  $('previewSubject').textContent = subjRes.text || '—';

  if (unresolved.length > 0) {
    warnBox.textContent = `Unresolved variable(s): ${unresolved.map((v) => `{{${v}}}`).join(', ')} — these will render blank when sent.`;
    warnBox.classList.remove('hidden');
  } else {
    warnBox.classList.add('hidden');
  }

  if (isHtml) {
    $('previewBodyText').classList.add('hidden');
    $('previewBodyHtml').classList.remove('hidden');
    $('previewBodyHtml').srcdoc = bodyRes.text;
  } else {
    $('previewBodyHtml').classList.add('hidden');
    $('previewBodyText').classList.remove('hidden');
    $('previewBodyText').textContent = bodyRes.text || '(empty body)';
  }
}

// ---------------------------------------------------------------------------
// Schedule Send Modal (Timezone-Explicit + Idempotent clientRequestId)
// ---------------------------------------------------------------------------

function openScheduleModal() {
  if (!state.pipelineData || state.pipelineData.rows.length === 0) {
    showToast('Select a pipeline with rows first.', true);
    return;
  }
  if (!$('composeSubject').value.trim() || !$('composeBody').value.trim()) {
    showToast('Enter a subject line and email body first.', true);
    return;
  }

  const start = new Date(Date.now() + 5 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  $('schedDate').value = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
  $('schedTime').value = `${pad(start.getHours())}:${pad(start.getMinutes())}`;
  $('schedTimezone').value = 'local';
  $('schedCount').value = String(Math.min(50, state.pipelineData.rows.length));
  $('schedStartRow').value = '1';
  $('schedStartRow').max = String(state.pipelineData.rows.length);
  state.pendingScheduleRequestId = makeClientRequestId();

  updateScheduleSummary();
  $('scheduleModal').classList.remove('hidden');
}

function parseStrictIntInRange(raw, min, max, label) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || !/^-?\d+$/.test(trimmed)) {
    return { ok: false, error: `${label} must be a whole number between ${min} and ${max}.` };
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    return { ok: false, error: `${label} must be between ${min} and ${max}.` };
  }
  return { ok: true, value: num };
}

function getScheduleDelaySecondsValidated() {
  const unit = $('schedDelayUnit').value;
  if (unit === 'min') {
    const check = parseStrictIntInRange($('schedDelayVal').value, 1, 1440, 'Delay (minutes)');
    if (!check.ok) return check;
    return { ok: true, value: check.value * 60 };
  }
  return parseStrictIntInRange($('schedDelayVal').value, 5, 86400, 'Delay (seconds)');
}

function getScheduleTimezoneLabel() {
  const tz = $('schedTimezone').value || 'local';
  if (tz === 'local') {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
  }
  return tz;
}

function updateScheduleSummary() {
  const delayCheck = getScheduleDelaySecondsValidated();
  const countCheck = parseStrictIntInRange($('schedCount').value, 1, 5000, 'Email count');
  const totalRows = state.pipelineData ? state.pipelineData.rows.length : 1;
  const startRowCheck = parseStrictIntInRange($('schedStartRow').value, 1, Math.max(1, totalRows), 'Start row');

  if (!delayCheck.ok || !countCheck.ok || !startRowCheck.ok) {
    const err = (!delayCheck.ok && delayCheck.error) || (!countCheck.ok && countCheck.error) || startRowCheck.error;
    $('schedSummaryBox').innerHTML = `<span style="color:var(--err)"><strong>Invalid setting:</strong> ${escapeHtml(err)}</span>`;
    $('schedQuotaWarning').classList.add('hidden');
    return;
  }

  const delaySec = delayCheck.value;
  const count = countCheck.value;
  const startRow = startRowCheck.value;
  const emailCol = $('composeEmailCol').value;
  const rowsFromStart = state.pipelineData ? state.pipelineData.rows.slice(startRow - 1) : [];
  const validRows = rowsFromStart.filter((r) => isValidEmail(r.cells[emailCol]));
  const invalidCount = rowsFromStart.length - validRows.length;
  const actualCount = Math.min(count, validRows.length);

  $('schedModeInfo').textContent =
    delaySec <= 45
      ? 'Batch self-chain (~4.25 min runs, fair multi-campaign)'
      : '1-email trigger chain (per-campaign spacing)';

  const tz = $('schedTimezone').value || 'local';
  const startDate = zonedDateTimeToUtc($('schedDate').value, $('schedTime').value, tz);
  if (!startDate || isNaN(startDate.getTime())) {
    $('schedSummaryBox').innerHTML = '<span style="color:var(--err)"><strong>Invalid setting:</strong> Choose a valid start date and time.</span>';
    $('schedQuotaWarning').classList.add('hidden');
    return;
  }

  const durationMin = Math.round(((Math.max(1, actualCount) - 1) * delaySec) / 60);
  const endDate = new Date(startDate.getTime() + (Math.max(1, actualCount) - 1) * delaySec * 1000);
  const tzLabel = getScheduleTimezoneLabel();

  $('schedSummaryBox').innerHTML =
    `<strong>${actualCount}</strong> valid email(s) ready from row ${startRow}+` +
    (invalidCount > 0 ? ` (${invalidCount} blank/invalid skipped)` : '') +
    `<br>Delay: <strong>${delaySec}s</strong> • Est. duration: <strong>${durationMin} min</strong><br>` +
    `Target start (${escapeHtml(tzLabel)}): <strong>${escapeHtml(startDate.toLocaleString(undefined, { timeZone: tzLabel }))}</strong><br>` +
    `UTC start: <strong>${escapeHtml(startDate.toISOString())}</strong> • Est. finish: <strong>${escapeHtml(endDate.toISOString())}</strong>`;

  const activeAcct = getActiveAccount();
  const qInfo = state.snapshot && activeAcct ? getEffectiveRemainingQuota(activeAcct, state.snapshot.remainingQuota) : null;
  const ccCol = $('composeCcCol').value;
  const bccCol = $('composeBccCol').value;
  const ccExtra = $('composeCcExtra').value;
  const bccExtra = $('composeBccExtra').value;
  const sampleRecipients = validRows.slice(0, actualCount).reduce((sum, r) => {
    const ccRaw = [ccExtra ? applyVariables(ccExtra, r.cells).text : '', ccCol ? String(r.cells[ccCol] || '') : ''].filter(Boolean).join(',');
    const bccRaw = [bccExtra ? applyVariables(bccExtra, r.cells).text : '', bccCol ? String(r.cells[bccCol] || '') : ''].filter(Boolean).join(',');
    return sum + 1 + parseEmailList(ccRaw).length + parseEmailList(bccRaw).length;
  }, 0);
  const warnEl = $('schedQuotaWarning');
  if (qInfo && qInfo.effective !== null && sampleRecipients > qInfo.effective) {
    warnEl.textContent = `Heads up: This batch targets ${sampleRecipients} total recipient(s) (To + Cc + Bcc), exceeding your remaining limit of ${qInfo.effective} today (configured cap: ${qInfo.dailyLimit}/day, Google: ${qInfo.upstream}).`;
    warnEl.classList.remove('hidden');
  } else {
    warnEl.classList.add('hidden');
  }
}

async function submitScheduleSend(e) {
  e.preventDefault();
  const btn = $('confirmScheduleBtn');
  btn.disabled = true;
  btn.textContent = 'Validating & scheduling...';
  const epoch = state.contextEpoch;

  try {
    if (!state.pipelineData || state.pipelineData.rows.length === 0) {
      throw new Error('Select a pipeline with rows first.');
    }
    const startRowCheck = parseStrictIntInRange(
      $('schedStartRow').value,
      1,
      state.pipelineData.rows.length,
      'Start row'
    );
    if (!startRowCheck.ok) throw new Error(startRowCheck.error);

    const countCheck = parseStrictIntInRange($('schedCount').value, 1, 5000, 'Email count');
    if (!countCheck.ok) throw new Error(countCheck.error);

    const delayCheck = getScheduleDelaySecondsValidated();
    if (!delayCheck.ok) throw new Error(delayCheck.error);

    const tz = $('schedTimezone').value || 'local';
    const startUtc = zonedDateTimeToUtc($('schedDate').value, $('schedTime').value, tz);
    if (!startUtc || isNaN(startUtc.getTime())) {
      throw new Error('Please choose a valid start date and time.');
    }
    if (startUtc.getTime() < Date.now() - 24 * 60 * 60 * 1000) {
      throw new Error('Start date/time cannot be more than 24 hours in the past.');
    }

    const replyTo = $('composeReplyTo').value.trim();
    if (replyTo && !isValidEmail(replyTo)) {
      throw new Error('Reply-To email address is invalid.');
    }

    const emailCol = $('composeEmailCol').value;
    const candidates = state.pipelineData.rows
      .slice(startRowCheck.value - 1)
      .filter((r) => isValidEmail(r.cells[emailCol]));
    if (candidates.length === 0) {
      throw new Error('No valid email addresses found from the selected start row.');
    }

    if (!state.pendingScheduleRequestId) {
      state.pendingScheduleRequestId = makeClientRequestId();
    }

    const res = await gasCall('scheduleCampaign', {
      clientRequestId: state.pendingScheduleRequestId,
      name: $('composeCampaignName').value.trim() || `${state.pipelineData.name} Outreach`,
      pipelineId: state.pipelineData.id,
      pipelineName: state.pipelineData.name,
      emailColumn: emailCol,
      ccColumn: $('composeCcCol').value || '',
      bccColumn: $('composeBccCol').value || '',
      ccTemplate: $('composeCcExtra').value.trim(),
      bccTemplate: $('composeBccExtra').value.trim(),
      subjectTemplate: $('composeSubject').value,
      bodyTemplate: $('composeBody').value,
      isHtml: $('composeIsHtml').checked,
      senderName: $('composeSenderName').value.trim(),
      replyTo,
      timezone: getScheduleTimezoneLabel(),
      skipAlreadySent: $('schedSkipSent').checked,
      startAt: startUtc.toISOString(),
      delaySeconds: delayCheck.value,
      maxEmails: countCheck.value,
      rows: candidates,
    });

    if (epoch !== state.contextEpoch) return;

    state.pendingScheduleRequestId = '';
    $('scheduleModal').classList.add('hidden');
    const dupNote = res.skippedDuplicate ? ` (${res.skippedDuplicate} dup/queued/sent skipped)` : '';
    const varNote = res.unresolvedVariables && res.unresolvedVariables.length
      ? ` • Unresolved vars: ${res.unresolvedVariables.join(', ')}`
      : '';
    const dedupNote = res.deduplicated ? ' (recovered prior request, no duplicate created)' : '';
    showToast(`Scheduled ${res.queued} email(s)${dupNote}${dedupNote}${varNote}.`);
    await loadSnapshot({ quiet: true });
    switchView('campaigns');
  } catch (err) {
    // Keep pendingScheduleRequestId intact so an immediate retry is deduplicated safely by Apps Script
    if (epoch !== state.contextEpoch) return;
    showToast(err.message, true);
  } finally {
    if (epoch === state.contextEpoch) {
      btn.disabled = false;
      btn.textContent = 'Confirm Schedule Send';
    }
  }
}

// ---------------------------------------------------------------------------
// Campaigns & Queue Monitor
// ---------------------------------------------------------------------------

function renderCampaigns() {
  const list = $('campaignsList');
  const campaigns = (state.snapshot && state.snapshot.campaigns) || [];
  if (campaigns.length === 0) {
    list.innerHTML = '<div class="empty-state">No campaigns scheduled yet. Go to Compose &amp; Variables to create one.</div>';
    return;
  }

  list.innerHTML = campaigns
    .map((c) => {
      const total = Math.max(1, Number(c.totalQueued || 0));
      const sentPct = Math.round((Number(c.sentCount || 0) / total) * 100);
      const failPct = Math.round((Number(c.failedCount || 0) / total) * 100);
      const canPause = c.status === 'SCHEDULED' || c.status === 'RUNNING';
      const canResume = c.status === 'PAUSED' || c.status === 'PAUSED_QUOTA';
      const canCancel = c.status !== 'COMPLETED' && c.status !== 'CANCELLED' && c.status !== 'FAILED_CREATE';
      const unknownCount = Number(c.unknownCount ?? c.stuckCount ?? 0);
      const canRetryFailed = Number(c.failedCount || 0) > 0;
      const pendingIntentNote = c.pendingControl ? ` • Pending: ${c.pendingControl}` : '';

      return `<div class="campaign-card" data-cid="${escapeHtml(c.id)}">
        <div class="campaign-top">
          <div>
            <div class="campaign-name">${escapeHtml(c.name)}</div>
            <div class="campaign-meta">
              Pipeline: <strong>${escapeHtml(c.pipelineName)}</strong> • Start: ${escapeHtml(formatDateTimeShort(c.startAt))} (${escapeHtml(c.timezone || 'UTC')}) • Delay: ${escapeHtml(c.delaySeconds)}s${escapeHtml(pendingIntentNote)}
            </div>
          </div>
          <span class="status-badge ${escapeHtml(c.status)}">${escapeHtml(c.status)}</span>
        </div>
        <div class="campaign-progress">
          <div class="prog-sent" style="width:${sentPct}%"></div>
          <div class="prog-fail" style="width:${failPct}%"></div>
        </div>
        <div class="campaign-actions">
          <span>
            <strong>${c.sentCount}</strong> sent • <strong>${c.pendingCount}</strong> pending • <strong>${c.failedCount}</strong> failed
            ${unknownCount > 0 ? ` • <strong style="color:var(--warn)">${unknownCount} needs verify</strong>` : ''}
            (of ${c.totalQueued})
          </span>
          <div class="toolbar-group">
            <button type="button" class="btn btn-secondary btn-sm" data-action="logs" data-id="${escapeHtml(c.id)}">Logs</button>
            ${unknownCount > 0 ? `<button type="button" class="btn btn-secondary btn-sm" data-action="verify" data-id="${escapeHtml(c.id)}">Verify in Sent Mail</button>` : ''}
            ${unknownCount > 0 ? `<button type="button" class="btn btn-danger-ghost btn-sm" data-action="resend-unknown" data-count="${unknownCount}" data-id="${escapeHtml(c.id)}">Resend Unverified</button>` : ''}
            ${canRetryFailed ? `<button type="button" class="btn btn-secondary btn-sm" data-action="retry" data-id="${escapeHtml(c.id)}">Retry Failed</button>` : ''}
            ${canPause ? `<button type="button" class="btn btn-secondary btn-sm" data-action="pause" data-id="${escapeHtml(c.id)}">Pause</button>` : ''}
            ${canResume ? `<button type="button" class="btn btn-primary btn-sm" data-action="resume" data-id="${escapeHtml(c.id)}">Resume</button>` : ''}
            ${canCancel ? `<button type="button" class="btn btn-danger-ghost btn-sm" data-action="cancel" data-id="${escapeHtml(c.id)}">Cancel</button>` : ''}
            <button type="button" class="btn btn-danger-ghost btn-sm" data-action="delete" data-name="${escapeHtml(c.name)}" data-id="${escapeHtml(c.id)}">Delete</button>
          </div>
        </div>
        ${c.lastError ? `<div class="muted" style="color:var(--err)">Last error: ${escapeHtml(c.lastError)}</div>` : ''}
      </div>`;
    })
    .join('');

  list.querySelectorAll('button[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.action;
      const campaignId = btn.dataset.id;
      try {
        if (action === 'logs') {
          await openCampaignLogs(campaignId);
        } else if (action === 'verify') {
          const res = await gasCall('reconcileUnknown', { campaignId });
          showToast(
            `Sent Mail check: ${res.confirmedSent || 0} confirmed, ${res.ambiguous || 0} ambiguous, ${res.notFound || 0} not found.`
          );
          await loadSnapshot({ quiet: true });
        } else if (action === 'resend-unknown') {
          const count = Number(btn.dataset.count || 0);
          openConfirmModal(
            'Resend Unverified Rows?',
            `${count} row(s) were interrupted before confirming SENT. Run "Verify in Sent Mail" first to avoid duplicates. Resend anyway?`,
            async () => {
              const res = await gasCall('retryFailed', { campaignId, includeUnknown: true });
              showToast(`Re-queued ${res.requeued} item(s).`);
              await loadSnapshot({ quiet: true });
            },
            'Resend Anyway'
          );
        } else if (action === 'retry') {
          const res = await gasCall('retryFailed', { campaignId, includeUnknown: false });
          showToast(`Re-queued ${res.requeued} failed item(s).`);
          await loadSnapshot({ quiet: true });
        } else if (action === 'pause') {
          await gasCall('pauseCampaign', { campaignId });
          showToast('Campaign paused.');
          await loadSnapshot({ quiet: true });
        } else if (action === 'resume') {
          await gasCall('resumeCampaign', { campaignId });
          showToast('Campaign resumed.');
          await loadSnapshot({ quiet: true });
        } else if (action === 'cancel') {
          openConfirmModal(
            'Cancel Campaign',
            'Remaining unsent PENDING rows will be cancelled and will not send. Note: emails already handed to Gmail cannot be retracted.',
            async () => {
              await gasCall('cancelCampaign', { campaignId });
              showToast('Campaign cancelled.');
              await loadSnapshot({ quiet: true });
            },
            'Cancel Campaign'
          );
        } else if (action === 'delete') {
          const cName = btn.dataset.name || campaignId;
          openConfirmModal(
            'Delete Campaign Permanently?',
            `Delete "${cName}" and all of its queue rows from your Google Sheet? Any unsent PENDING items will be removed and will not send. Note: redeploy Code.gs v2.2 if prompted.`,
            async () => {
              await gasCall('deleteCampaign', { campaignId });
              showToast(`Deleted campaign "${cName}".`);
              await loadSnapshot({ quiet: true });
            },
            'Delete Campaign'
          );
        }
      } catch (err) {
        if (err && err.code === 'LOCK_TIMEOUT_QUEUED_INTENT') {
          showToast(err.message, false);
          await loadSnapshot({ quiet: true });
        } else {
          showToast(err.message, true);
        }
      }
    });
  });
}

async function openCampaignLogs(campaignId) {
  const epoch = state.contextEpoch;
  const panel = $('campaignLogsPanel');
  const box = $('campaignLogsTable');
  panel.classList.remove('hidden');
  box.innerHTML = '<div class="empty-state">Loading queue logs...</div>';
  try {
    const res = await gasCall('getCampaignLogs', { campaignId });
    if (epoch !== state.contextEpoch) return;
    const items = res.items || [];
    if (items.length === 0) {
      box.innerHTML = '<div class="empty-state">No queue items found.</div>';
      return;
    }
    box.innerHTML = `<table class="data-table">
      <thead><tr><th>Recipient</th><th>Subject</th><th>Status</th><th>Reconcile</th><th>Scheduled</th><th>Sent At</th><th>Error</th></tr></thead>
      <tbody>
        ${items
          .map(
            (i) => `<tr>
              <td>${escapeHtml(i.recipient)}</td>
              <td title="${escapeHtml(i.subject)}">${escapeHtml(i.subject)}</td>
              <td><span class="status-badge ${escapeHtml(i.status)}">${escapeHtml(i.status)}</span></td>
              <td>${i.reconcileStatus ? `<span class="status-badge ${escapeHtml(i.reconcileStatus)}">${escapeHtml(i.reconcileStatus)}</span>` : '—'}</td>
              <td>${escapeHtml(formatDateTimeShort(i.scheduledAt))}</td>
              <td>${escapeHtml(formatDateTimeShort(i.sentAt))}</td>
              <td title="${escapeHtml(i.error || '')}">${escapeHtml(i.error || '—')}</td>
            </tr>`
          )
          .join('')}
      </tbody>
    </table>`;
  } catch (err) {
    if (epoch !== state.contextEpoch) return;
    box.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
  }
}

// ---------------------------------------------------------------------------
// Accounts & Setup View
// ---------------------------------------------------------------------------

function getFilteredAccounts() {
  const q = ($('accountsSearch').value || '').trim().toLowerCase();
  const groupFilter = $('accountsGroupFilter').value;
  return Object.values(state.accounts)
    .sort((a, b) => a.email.localeCompare(b.email))
    .filter((a) => {
      if (groupFilter && (a.group || '') !== groupFilter) return false;
      if (q) {
        const hay = `${a.email} ${a.group || ''} ${a.url || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
}

function renderAccountsView() {
  const stats = getFleetStats();
  $('fleetTotalAccounts').textContent = String(stats.total);
  $('fleetHealth').textContent = `${stats.connected} / ${stats.errors}`;
  $('fleetQuota').textContent =
    stats.reliableQuotaCount > 0 ? stats.totalQuota.toLocaleString() : '—';
  $('fleetGroups').textContent = String(stats.groupCount);

  const groupSel = $('accountsGroupFilter');
  const prevGroup = groupSel.value;
  const groups = Array.from(new Set(Object.values(state.accounts).map((a) => a.group || '').filter(Boolean))).sort();
  groupSel.innerHTML =
    '<option value="">All groups</option>' +
    groups.map((g) => `<option value="${escapeHtml(g)}" ${g === prevGroup ? 'selected' : ''}>${escapeHtml(g)}</option>`).join('');

  const filtered = getFilteredAccounts();
  $('savedAccountsCount').textContent = `${filtered.length}${filtered.length !== stats.total ? ' of ' + stats.total : ''}`;
  const list = $('savedAccountsList');
  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty-state">${stats.total === 0 ? 'No Gmail accounts linked yet. Add one above.' : 'No accounts match your search/group filter.'}</div>`;
  } else {
    list.innerHTML = filtered
      .map((a) => {
        const st = getAccountStatus(a);
        const cls =
          st === 'Connected'
            ? 'health-ok'
            : st === 'Not verified' || st === 'Disabled' || st === 'Verification pending'
              ? 'health-warn'
              : 'health-err';
        const qInfo = getEffectiveRemainingQuota(a);
        const typeLabel = qInfo.accountType === 'workspace' ? 'Workspace' : 'Free Gmail';
        const statusHtml = `<span class="${cls}">${escapeHtml(st)}${st === 'Connected' && qInfo.effective !== null ? ' • ' + qInfo.effective + ' left (Cap: ' + qInfo.dailyLimit + '/day • ' + typeLabel + ')' : ' • Cap: ' + qInfo.dailyLimit + '/day (' + typeLabel + ')'}</span>${a.lastError ? ` — ${escapeHtml(a.lastError.slice(0, 70))}` : ''}`;
        const isDisabled = a.enabled === false;
        return `<div class="account-row ${isDisabled ? 'disabled' : ''}">
          <div style="min-width:0">
            <div class="account-email">
              ${escapeHtml(a.email)}
              ${a.group ? `<span class="group-tag">${escapeHtml(a.group)}</span>` : ''}
            </div>
            <div class="account-url">${escapeHtml(a.url)}</div>
            <div class="muted">${statusHtml} ${a.lastChecked ? '• ' + escapeHtml(formatDateTimeShort(a.lastChecked)) : ''}</div>
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-secondary btn-sm" data-use="${escapeHtml(a.email)}">Use</button>
            <button type="button" class="btn btn-secondary btn-sm" data-quota="${escapeHtml(a.email)}">Quota</button>
            <button type="button" class="btn btn-secondary btn-sm" data-toggle="${escapeHtml(a.email)}">${isDisabled ? 'Enable' : 'Disable'}</button>
            <button type="button" class="btn btn-secondary btn-sm" data-edit="${escapeHtml(a.email)}">Edit</button>
            <button type="button" class="btn btn-danger-ghost btn-sm" data-remove="${escapeHtml(a.email)}">Remove</button>
          </div>
        </div>`;
      })
      .join('');

    list.querySelectorAll('button[data-use]').forEach((b) => {
      b.addEventListener('click', async () => {
        clearAccountContext(b.dataset.use, false);
        await loadSnapshot();
        switchView('overview');
      });
    });
    list.querySelectorAll('button[data-quota]').forEach((b) => {
      b.addEventListener('click', () => openQuotaModal(b.dataset.quota));
    });
    list.querySelectorAll('button[data-toggle]').forEach((b) => {
      b.addEventListener('click', async () => {
        const target = b.dataset.toggle;
        const acct = state.accounts[target];
        if (!acct) return;
        acct.enabled = acct.enabled === false;
        acct.status = acct.enabled ? (acct.lastChecked ? 'Verification pending' : 'Not verified') : 'Disabled';
        await saveAccounts();
        renderAccountSelector();
        renderAccountsView();
        showToast(`${target} ${acct.enabled ? 'enabled' : 'disabled'}.`);
      });
    });
    list.querySelectorAll('button[data-edit]').forEach((b) => {
      b.addEventListener('click', () => {
        const a = state.accounts[b.dataset.edit];
        if (!a) return;
        $('acctEmail').value = a.email;
        $('acctGroup').value = a.group || '';
        $('acctType').value = normalizeAccountType(a.accountType);
        $('acctDailyLimit').value = String(normalizeDailyLimit(a.dailyLimit, a.accountType));
        $('acctUrl').value = a.url;
        $('acctToken').value = a.token;
      });
    });
    list.querySelectorAll('button[data-remove]').forEach((b) => {
      b.addEventListener('click', () => {
        const target = b.dataset.remove;
        openConfirmModal(
          'Remove Saved Account',
          `Remove "${target}" from this Chrome Extension? (Its Google Sheet & scheduled emails stay untouched.)`,
          async () => {
            delete state.accounts[target];
            await saveAccounts();
            if (state.activeEmail === target) {
              clearAccountContext(Object.keys(state.accounts).sort()[0] || '', false);
            }
            renderAccountSelector();
            renderAccountsView();
            showToast(`Removed ${target}`);
          },
          'Remove Account'
        );
      });
    });
  }

  if (!$('acctEmail').value && state.activeEmail) {
    $('acctEmail').value = state.activeEmail;
  }

  $('authUserLinks').innerHTML = Array.from({ length: 10 }, (_, idx) => {
    return `<a class="authuser-link" href="https://script.google.com/home?authuser=${idx}" target="_blank" rel="noopener noreferrer">u/${idx} (Acct #${idx + 1}) ↗</a>`;
  }).join('');
}

function openQuotaModal(email) {
  const acct = state.accounts[email];
  if (!acct) return;
  state.quotaEditEmail = email;
  const type = normalizeAccountType(acct.accountType);
  const dailyLimit = normalizeDailyLimit(acct.dailyLimit, type);
  $('quotaModalEmail').textContent = email;
  $('quotaAcctType').value = type;
  $('quotaDailyLimit').value = String(dailyLimit);
  updateQuotaModalMeta();
  $('quotaModal').classList.remove('hidden');
}

function updateQuotaModalMeta() {
  const acct = state.accounts[state.quotaEditEmail];
  if (!acct) return;
  const type = normalizeAccountType($('quotaAcctType').value);
  const cap = normalizeDailyLimit($('quotaDailyLimit').value, type);
  const upstream = typeof acct.lastQuota === 'number' ? acct.lastQuota : null;
  const effective = upstream !== null ? Math.min(upstream, cap) : null;
  $('quotaModalMeta').textContent =
    upstream !== null
      ? `Google reports ${upstream} left today. Effective extension cap: ${effective} / ${cap} per day.`
      : `Configured cap: ${cap} per day (verify account to read Google's live remaining quota).`;
}

async function handleSaveQuota(e) {
  e.preventDefault();
  const email = state.quotaEditEmail;
  const acct = state.accounts[email];
  if (!acct) return;
  const accountType = normalizeAccountType($('quotaAcctType').value);
  const limitCheck = parseStrictIntInRange($('quotaDailyLimit').value, 1, MAX_CONFIGURED_DAILY_LIMIT, 'Daily Send Limit');
  if (!limitCheck.ok) {
    showToast(limitCheck.error, true);
    return;
  }
  acct.accountType = accountType;
  acct.dailyLimit = limitCheck.value;
  await saveAccounts();
  $('quotaModal').classList.add('hidden');
  renderAccountSelector();
  renderAccountsView();
  if (state.activeEmail === email && state.snapshot) {
    const qInfo = getEffectiveRemainingQuota(acct, state.snapshot.remainingQuota);
    $('sidebarQuota').textContent = `${qInfo.effective ?? 0} left today`;
    $('sidebarQuotaBar').style.width = `${Math.max(0, Math.min(100, Math.round(((qInfo.effective ?? 0) / Math.max(1, qInfo.dailyLimit)) * 100)))}%`;
    $('totalFleetQuotaHint').textContent = `Cap: ${qInfo.dailyLimit}/day • Google: ${qInfo.upstream ?? '—'}`;
    renderOverview();
  }
  showToast(`Updated daily quota for ${email} to ${limitCheck.value}/day.`);
}

async function handleSaveAccount(e) {
  e.preventDefault();
  const email = $('acctEmail').value.trim().toLowerCase();
  const group = $('acctGroup').value.trim();
  const accountType = normalizeAccountType($('acctType').value);
  const limitCheck = parseStrictIntInRange($('acctDailyLimit').value, 1, MAX_CONFIGURED_DAILY_LIMIT, 'Daily Send Limit');
  const rawUrl = $('acctUrl').value.trim();
  const token = $('acctToken').value.trim();
  const out = $('accountTestOutput');
  const btn = $('saveAccountBtn');

  let url;
  try {
    url = validateAppsScriptUrl(rawUrl);
  } catch (err) {
    out.textContent = err.message;
    out.className = 'test-output err';
    out.classList.remove('hidden');
    return;
  }
  if (!limitCheck.ok) {
    out.textContent = limitCheck.error;
    out.className = 'test-output err';
    out.classList.remove('hidden');
    return;
  }
  if (!isValidEmail(email)) {
    out.textContent = 'Enter a valid Gmail address.';
    out.className = 'test-output err';
    out.classList.remove('hidden');
    return;
  }
  if (token.length < MIN_TOKEN_LENGTH || /\s/.test(token)) {
    out.textContent = `SECRET_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters with no whitespace.`;
    out.className = 'test-output err';
    out.classList.remove('hidden');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Testing...';
  try {
    const ping = await gasCall('ping', {}, { email, url, token, enabled: true });
    const reportedEmail = String(ping.email || '').trim().toLowerCase();
    if (!reportedEmail) {
      throw new Error('Deployment did not report its Gmail address. Upgrade Code.gs to v2.1 and redeploy.');
    }
    if (reportedEmail !== email) {
      throw new Error(`Account mismatch: this Web App belongs to "${reportedEmail}", not "${email}".`);
    }

    state.accounts[email] = {
      email,
      group,
      accountType,
      dailyLimit: limitCheck.value,
      url,
      token,
      enabled: true,
      status: 'Connected',
      verifiedEmail: reportedEmail,
      sheetUrl: ping.sheetUrl || '',
      lastQuota: typeof ping.remainingQuota === 'number' ? ping.remainingQuota : null,
      lastError: '',
      lastChecked: new Date().toISOString(),
    };
    await saveAccounts();
    clearAccountContext(email, false);

    const safeUrl = safeHttpsUrl(ping.sheetUrl);
    out.innerHTML =
      `Connected! Verified as <strong>${escapeHtml(reportedEmail)}</strong> • v${escapeHtml(ping.version || '?')} • Quota left today: <strong>${ping.remainingQuota}</strong>` +
      (safeUrl ? ` • <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Open Google Sheet ↗</a>` : '');
    out.className = 'test-output';
    out.classList.remove('hidden');
    renderAccountsView();
    await loadSnapshot({ quiet: true });
    showToast(`Connected ${email}`);
  } catch (err) {
    out.textContent = `Connection failed: ${err.message}`;
    out.className = 'test-output err';
    out.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save & Test Connection';
  }
}


async function handleBatchHealthCheck() {
  if (state.batchTesting) return;
  const targets = getFilteredAccounts().filter((a) => a.enabled !== false);
  if (targets.length === 0) {
    showToast('No enabled accounts to test.', true);
    return;
  }
  state.batchTesting = true;
  const btn = $('testFilteredBtn');
  const prog = $('batchTestProgress');
  btn.disabled = true;
  prog.classList.remove('hidden');

  let done = 0;
  let okCount = 0;
  let failCount = 0;
  let quotaSum = 0;

  prog.textContent = `Testing 0 / ${targets.length} enabled accounts (5 parallel)...`;

  await runWithConcurrency(targets, HEALTH_CHECK_CONCURRENCY, async (acct) => {
    try {
      validateAppsScriptUrl(acct.url);
      const ping = await gasCall('ping', {}, acct);
      const reportedEmail = String(ping.email || '').trim().toLowerCase();
      if (!reportedEmail || reportedEmail !== acct.email.toLowerCase()) {
        throw new Error(`Account mismatch: Web App returned "${reportedEmail || 'unknown'}".`);
      }
      state.accounts[acct.email] = {
        ...state.accounts[acct.email],
        sheetUrl: ping.sheetUrl || acct.sheetUrl,
        verifiedEmail: reportedEmail,
        status: 'Connected',
        lastQuota: typeof ping.remainingQuota === 'number' ? ping.remainingQuota : null,
        lastError: '',
        lastChecked: new Date().toISOString(),
      };
      okCount++;
      quotaSum += Number(ping.remainingQuota || 0);
    } catch (err) {
      state.accounts[acct.email] = {
        ...state.accounts[acct.email],
        status: classifyClientError(err),
        lastError: err.message,
        lastChecked: new Date().toISOString(),
      };
      failCount++;
    } finally {
      done++;
      prog.textContent = `Tested ${done} / ${targets.length} • ${okCount} connected (${quotaSum} daily quota left) • ${failCount} error(s)`;
    }
  });

  await saveAccounts();
  state.batchTesting = false;
  btn.disabled = false;
  renderAccountSelector();
  renderAccountsView();
  showToast(`Health check complete: ${okCount} connected, ${failCount} failed.`);
}

// ---------------------------------------------------------------------------
// CSV Import / Export (Pipelines)
// ---------------------------------------------------------------------------

function handleCsvFilePicked(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const parsed = parseCsv(String(reader.result || ''));
    if (parsed.length < 2) {
      showToast('CSV must contain a header row and at least 1 data row.', true);
      return;
    }
    const headers = parsed[0].map((h) => String(h || '').trim()).filter(Boolean);
    const rows = parsed.slice(1).map((r, i) => {
      const cells = {};
      headers.forEach((h, idx) => {
        cells[h] = r[idx] !== undefined ? String(r[idx]) : '';
      });
      return { id: `csv_${Date.now()}_${i}`, cells };
    });
    state.pendingCsv = { headers, rows };
    $('importName').value = file.name.replace(/\.csv$/i, '').replace(/[_-]+/g, ' ').trim() || 'Imported Leads';
    $('importPreviewMeta').textContent = `Detected ${headers.length} columns (${headers.slice(0, 5).join(', ')}${headers.length > 5 ? '...' : ''}) and ${rows.length} rows.`;
    $('importModal').classList.remove('hidden');
  };
  reader.readAsText(file);
  e.target.value = '';
}

async function handleConfirmCsvImport(e) {
  e.preventDefault();
  if (!state.pendingCsv) return;
  const btn = $('confirmImportBtn');
  btn.disabled = true;
  btn.textContent = 'Uploading...';
  try {
    const name = $('importName').value.trim();
    const mode = $('importMode').value;
    const res = await gasCall('upsertPipeline', {
      pipelineId: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      name,
      description: 'Imported via Chrome Extension CSV',
      mode,
      headers: state.pendingCsv.headers,
      rows: state.pendingCsv.rows,
    });
    $('importModal').classList.add('hidden');
    state.selectedPipelineId = res.pipeline.id;
    state.pendingCsv = null;
    const st = res.syncStats;
    showToast(
      st
        ? `Synced: ${st.inserted} added, ${st.updated} updated, ${st.skipped} unchanged.`
        : `Uploaded ${res.pipeline.rowCount} rows to Google Sheet!`
    );
    await loadSnapshot({ quiet: true });
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Upload to Google Sheet';
  }
}

function handleExportCsv() {
  const p = state.pipelineData;
  if (!p) {
    showToast('Select a pipeline first.', true);
    return;
  }
  const lines = [p.headers.map(toCsvCell).join(',')];
  p.rows.forEach((r) => {
    lines.push(p.headers.map((h) => toCsvCell(r.cells[h] || '')).join(','));
  });
  downloadFile(`${p.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}.csv`, lines.join('\n'), 'text/csv;charset=utf-8;');
}

// ---------------------------------------------------------------------------
// Wire Events & Boot
// ---------------------------------------------------------------------------

function wireEvents() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  if (isEmbedded) {
    $('closeDrawerBtn').classList.remove('hidden');
    $('closeDrawerBtn').addEventListener('click', () => {
      window.parent.postMessage({ type: 'LEDGEROPS_CLOSE_DRAWER' }, 'https://mail.google.com');
    });
  }

  $('refreshBtn').addEventListener('click', () => loadSnapshot());
  $('refreshCampaignsBtn').addEventListener('click', () => loadSnapshot());
  $('quickComposeBtn').addEventListener('click', () => switchView('compose'));
  $('composeFromPipelineBtn').addEventListener('click', () => switchView('compose'));
  const openInGmailBtn = $('openInGmailComposeBtn');
  if (openInGmailBtn) {
    openInGmailBtn.addEventListener('click', () => {
      const payload = {
        pipelineId: $('composePipelineSelect').value || state.selectedPipelineId || '',
        emailCol: $('composeEmailCol').value || '',
        ccCol: $('composeCcCol').value || '',
        bccCol: $('composeBccCol').value || '',
        ccExtra: $('composeCcExtra').value || '',
        bccExtra: $('composeBccExtra').value || '',
        subject: $('composeSubject').value || '',
        body: $('composeBody').value || '',
        isHtml: Boolean($('composeIsHtml').checked),
      };
      if (isEmbedded) {
        window.parent.postMessage(
          { type: 'LEDGEROPS_COMPOSE_IN_GMAIL', payload },
          'https://mail.google.com'
        );
      } else {
        showToast('Open Gmail and click Compose — the LedgerOps Variables bar appears automatically inside New Message.');
      }
    });
  }

  $('sidebarToggleBtn').addEventListener('click', async () => {
    if (isMobileViewport()) {
      state.mobileSidebarOpen = !state.mobileSidebarOpen;
      applySidebarState();
      return;
    }
    state.sidebarCollapsed = !state.sidebarCollapsed;
    applySidebarState();
    await chrome.storage.local.set({ [STORAGE_KEYS.SIDEBAR_COLLAPSED]: state.sidebarCollapsed });
  });

  const sidebarBackdrop = $('sidebarBackdrop');
  if (sidebarBackdrop) {
    sidebarBackdrop.addEventListener('click', () => {
      state.mobileSidebarOpen = false;
      applySidebarState();
    });
  }

  window.addEventListener('resize', () => {
    if (!isMobileViewport() && state.mobileSidebarOpen) {
      state.mobileSidebarOpen = false;
    }
    applySidebarState();
  });

  $('accountQuickFilter').addEventListener('input', renderAccountSelector);

  $('activeAccountSelect').addEventListener('change', async (e) => {
    if (!e.target.value) return;
    clearAccountContext(e.target.value, false);
    await loadSnapshot();
  });

  // Pipeline controls
  $('pipelineSelect').addEventListener('change', (e) => loadPipelineData(e.target.value));
  $('pipelineSearch').addEventListener('input', renderSpreadsheet);
  $('pipelineFilterCol').addEventListener('change', renderSpreadsheet);
  $('pipelineFilterVal').addEventListener('input', renderSpreadsheet);
  $('csvImportInput').addEventListener('change', handleCsvFilePicked);
  $('exportCsvBtn').addEventListener('click', handleExportCsv);

  $('addRowBtn').addEventListener('click', async () => {
    if (!state.pipelineData) return;
    try {
      const cells = {};
      state.pipelineData.headers.forEach((h) => { cells[h] = ''; });
      const res = await gasCall('addPipelineRow', { pipelineId: state.pipelineData.id, cells });
      state.pipelineData.rows.push({ id: res.rowId, cells });
      renderSpreadsheet();
      showToast('Added blank row — double-click any cell to edit');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  $('deletePipelineBtn').addEventListener('click', () => {
    if (!state.pipelineData) return;
    const pId = state.pipelineData.id;
    const pName = state.pipelineData.name;
    openConfirmModal(
      'Delete Pipeline',
      `Delete pipeline "${pName}" (${state.pipelineData.rows.length} rows) from this account's Google Sheet? Active campaigns referencing this pipeline will block deletion.`,
      async () => {
        await gasCall('deletePipeline', { pipelineId: pId });
        state.selectedPipelineId = '';
        state.pipelineData = null;
        showToast(`Deleted pipeline "${pName}"`);
        await loadSnapshot({ quiet: true });
      },
      'Delete Pipeline'
    );
  });

  // Compose controls + auto-save draft
  $('composePipelineSelect').addEventListener('change', (e) => {
    state.pendingScheduleRequestId = '';
    void loadPipelineData(e.target.value);
    void saveCurrentDraft();
  });
  ['composeCampaignName', 'composeSenderName', 'composeReplyTo', 'composeCcExtra', 'composeBccExtra', 'composeSubject', 'composeBody'].forEach((id) => {
    $(id).addEventListener('input', () => {
      state.pendingScheduleRequestId = '';
      void saveCurrentDraft();
      updatePreview();
    });
  });
  ['composeEmailCol', 'composeCcCol', 'composeBccCol'].forEach((id) => {
    $(id).addEventListener('change', () => {
      state.pendingScheduleRequestId = '';
      void saveCurrentDraft();
      updatePreview();
    });
  });
  $('composeIsHtml').addEventListener('change', () => {
    state.pendingScheduleRequestId = '';
    void saveCurrentDraft();
    updatePreview();
  });
  $('composeSubject').addEventListener('focus', () => {
    state.lastFocusedField = 'composeSubject';
    $('varInsertHint').textContent = 'Inserting into: Subject Line';
  });
  $('composeBody').addEventListener('focus', () => {
    state.lastFocusedField = 'composeBody';
    $('varInsertHint').textContent = 'Inserting into: Email Body';
  });
  $('previewPrevBtn').addEventListener('click', () => {
    state.previewIndex = Math.max(0, state.previewIndex - 1);
    updatePreview();
  });
  $('previewNextBtn').addEventListener('click', () => {
    state.previewIndex += 1;
    updatePreview();
  });

  // Schedule modal
  $('openScheduleModalBtn').addEventListener('click', openScheduleModal);
  $('closeScheduleModalBtn').addEventListener('click', () => $('scheduleModal').classList.add('hidden'));
  $('cancelScheduleBtn').addEventListener('click', () => $('scheduleModal').classList.add('hidden'));
  $('scheduleForm').addEventListener('submit', submitScheduleSend);
  ['schedDate', 'schedTime', 'schedTimezone', 'schedDelayVal', 'schedDelayUnit', 'schedCount', 'schedStartRow', 'schedSkipSent'].forEach((id) => {
    $(id).addEventListener('input', () => {
      state.pendingScheduleRequestId = '';
      updateScheduleSummary();
    });
    $(id).addEventListener('change', () => {
      state.pendingScheduleRequestId = '';
      updateScheduleSummary();
    });
  });
  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('schedDelayVal').value = btn.dataset.val;
      $('schedDelayUnit').value = btn.dataset.unit;
      state.pendingScheduleRequestId = '';
      updateScheduleSummary();
    });
  });

  // Import modal
  $('closeImportModalBtn').addEventListener('click', () => $('importModal').classList.add('hidden'));
  $('cancelImportBtn').addEventListener('click', () => $('importModal').classList.add('hidden'));
  $('importForm').addEventListener('submit', handleConfirmCsvImport);

  // Confirm modal
  $('closeConfirmModalBtn').addEventListener('click', closeConfirmModal);
  $('cancelConfirmBtn').addEventListener('click', closeConfirmModal);
  $('okConfirmBtn').addEventListener('click', async () => {
    const fn = state.pendingConfirmAction;
    closeConfirmModal();
    if (fn) {
      try {
        await fn();
      } catch (err) {
        showToast(err.message, true);
      }
    }
  });

  // Campaign logs
  $('closeLogsBtn').addEventListener('click', () => $('campaignLogsPanel').classList.add('hidden'));

  // Account management
  $('accountForm').addEventListener('submit', handleSaveAccount);
  const genBtn = $('generateSecretBtn');
  if (genBtn) {
    genBtn.addEventListener('click', async () => {
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      const secret = btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      $('acctToken').value = secret;
      $('acctToken').type = 'text';
      try {
        await navigator.clipboard.writeText(secret);
        showToast('Generated 32-byte secret & copied to clipboard! Paste into Script Properties.');
      } catch {
        showToast('Generated 32-byte secret! Copy it into Script Properties.');
      }
    });
  }
  // Quota modal
  $('closeQuotaModalBtn').addEventListener('click', () => $('quotaModal').classList.add('hidden'));
  $('cancelQuotaBtn').addEventListener('click', () => $('quotaModal').classList.add('hidden'));
  $('quotaForm').addEventListener('submit', handleSaveQuota);
  $('quotaAcctType').addEventListener('change', () => {
    $('quotaDailyLimit').value = String(getDefaultDailyLimit($('quotaAcctType').value));
    updateQuotaModalMeta();
  });
  $('quotaDailyLimit').addEventListener('input', updateQuotaModalMeta);
  $('acctType').addEventListener('change', () => {
    $('acctDailyLimit').value = String(getDefaultDailyLimit($('acctType').value));
  });

  $('clearAccountFormBtn').addEventListener('click', () => {
    $('acctEmail').value = '';
    $('acctGroup').value = '';
    $('acctType').value = 'free_gmail';
    $('acctDailyLimit').value = String(DEFAULT_FREE_GMAIL_DAILY_LIMIT);
    $('acctUrl').value = '';
    $('acctToken').value = '';
    $('acctToken').type = 'password';
    $('accountTestOutput').classList.add('hidden');
  });
  $('accountsSearch').addEventListener('input', renderAccountsView);
  $('accountsGroupFilter').addEventListener('change', renderAccountsView);
  $('testFilteredBtn').addEventListener('click', handleBatchHealthCheck);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('quotaModal').classList.contains('hidden')) $('quotaModal').classList.add('hidden');
      else if (!$('confirmModal').classList.contains('hidden')) closeConfirmModal();
      else if (!$('scheduleModal').classList.contains('hidden')) $('scheduleModal').classList.add('hidden');
      else if (!$('importModal').classList.contains('hidden')) $('importModal').classList.add('hidden');
      else if (state.mobileSidebarOpen) {
        state.mobileSidebarOpen = false;
        applySidebarState();
      }
      else if (isEmbedded) window.parent.postMessage({ type: 'LEDGEROPS_CLOSE_DRAWER' }, 'https://mail.google.com');
    }
  });

  // Live Gmail account-switch listener with strict origin check
  window.addEventListener('message', (event) => {
    if (event.origin !== 'https://mail.google.com' && event.origin !== window.location.origin) {
      return;
    }
    const msg = event.data;
    if (!msg) return;
    if (msg.type === 'LEDGEROPS_SWITCH_VIEW' && msg.view) {
      if (VIEW_META[msg.view]) {
        switchView(msg.view);
      }
      return;
    }
    if (msg.type === 'LEDGEROPS_ACCOUNT_CONTEXT' || msg.type === 'LEDGEROPS_REFRESH') {
      const nextEmail = String(msg.email || '').trim().toLowerCase();
      const isAmbiguous = Boolean(msg.ambiguous || !nextEmail);
      if (nextEmail !== state.activeEmail || isAmbiguous !== state.ambiguousDetection) {
        clearAccountContext(nextEmail, isAmbiguous);
        if (isAmbiguous) {
          setBanner(
            'Active Gmail account changed or is uncertain. Please select your exact account from the sidebar dropdown before continuing.',
            false
          );
          return;
        }
        void loadSnapshot({ quiet: true });
      }
    }
  });
}

async function boot() {
  const initialView = params.get('view') || '';
  await loadStorage();
  wireEvents();
  restoreDraftForActiveAccount();
  renderAccountSelector();
  renderAccountsView();
  if (state.ambiguousDetection && !state.activeEmail) {
    renderOverview();
    switchView('accounts');
    setBanner(
      'Active Gmail account could not be detected reliably. Select or link the exact account below before taking actions.'
    );
  } else if (getActiveAccount()) {
    await loadSnapshot();
    if (initialView && VIEW_META[initialView]) {
      switchView(initialView);
    }
  } else {
    renderOverview();
    switchView('accounts');
    setBanner(
      state.activeEmail
        ? `Detected Gmail account <strong>${escapeHtml(state.activeEmail)}</strong>. Paste its Apps Script /exec URL &amp; Secret Token below.`
        : 'Link your first Gmail account below.'
    );
  }
}

boot();
