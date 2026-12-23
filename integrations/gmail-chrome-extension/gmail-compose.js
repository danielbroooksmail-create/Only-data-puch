/**
 * LedgerOps Gmail Pipelines — Native Gmail Compose Integration (v2.2)
 * Injects a collapsible Pipeline Variables toolbar, live row preview (sandboxed HTML iframe),
 * single-row Fill/Restore helper, and full HMAC-signed Schedule Send modal directly inside
 * Gmail's native Compose window so users compose with Gmail's full rich-text editor.
 */

(function () {
  if (window.__LEDGEROPS_GMAIL_COMPOSE_MOUNTED__) return;
  window.__LEDGEROPS_GMAIL_COMPOSE_MOUNTED__ = true;

  const STORAGE_KEYS = {
    ACCOUNTS: 'ledgeropsAccounts',
    DRAFTS: 'ledgeropsDrafts',
    COMPOSE_EXPANDED: 'ledgeropsComposeExpanded',
  };

  const BAR_CLASS = 'lo-compose-bar';
  const EXEC_PATH_RE = /^(?:\/a\/macros\/[A-Za-z0-9.-]+)?\/macros\/s\/[A-Za-z0-9_-]{10,}\/exec$/;
  const DEFAULT_FREE_GMAIL_DAILY_LIMIT = 90;
  const DEFAULT_WORKSPACE_DAILY_LIMIT = 1500;
  const MAX_CONFIGURED_DAILY_LIMIT = 2000;
  const TIMEZONES = [
    ['local', 'Browser Local Time'],
    ['UTC', 'UTC'],
    ['America/New_York', 'America/New_York (ET)'],
    ['America/Los_Angeles', 'America/Los_Angeles (PT)'],
    ['America/Chicago', 'America/Chicago (CT)'],
    ['Europe/London', 'Europe/London (GMT/BST)'],
    ['Europe/Berlin', 'Europe/Berlin (CET/CEST)'],
    ['Asia/Dubai', 'Asia/Dubai (GST)'],
    ['Asia/Karachi', 'Asia/Karachi (PKT)'],
    ['Asia/Kolkata', 'Asia/Kolkata (IST)'],
    ['Asia/Singapore', 'Asia/Singapore (SGT)'],
    ['Asia/Tokyo', 'Asia/Tokyo (JST)'],
    ['Australia/Sydney', 'Australia/Sydney (AET)'],
  ];

  // Shared account-scoped cache (cleared immediately whenever Gmail account changes)
  const store = {
    epoch: 0,
    activeEmail: '',
    ambiguous: false,
    accounts: {},
    snapshot: null,
    pipelinesById: {},
    loadingSnapshot: false,
    loadingError: '',
    defaultExpanded: true,
    pendingBridgePayload: null,
  };

  const dialogStateMap = new WeakMap();
  const mountedBars = new Set();
  let lastSavedRangeByBody = new WeakMap();
  let toastTimer = null;

  // ---------------------------------------------------------------------------
  // Pure Helpers (safe, escaped, consistent with dashboard.js)
  // ---------------------------------------------------------------------------

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => {
        if (k === 'className') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'disabled' || k === 'checked' || k === 'selected' || k === 'required') {
          node[k] = Boolean(attrs[k]);
        } else if (k.startsWith('on') && typeof attrs[k] === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), attrs[k]);
        } else if (attrs[k] !== undefined && attrs[k] !== null) {
          node.setAttribute(k, String(attrs[k]));
        }
      });
    }
    if (children) {
      children.forEach((c) => {
        if (c !== null && c !== undefined && c !== false) {
          node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
        }
      });
    }
    return node;
  }

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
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

  function isValidEmail(email) {
    const clean = String(email || '').trim();
    if (!clean || clean.length > 254 || /[\s<>(),;:"'[\]\\]/.test(clean)) return false;
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean);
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
    const effective = upstream === null ? null : Math.min(upstream, dailyLimit);
    return { accountType: type, dailyLimit, upstream, effective };
  }

  function isValidExecUrl(url) {
    try {
      const parsed = new URL(String(url || '').trim());
      return (
        parsed.protocol === 'https:' &&
        parsed.hostname.toLowerCase() === 'script.google.com' &&
        (!parsed.port || parsed.port === '443') &&
        !parsed.search &&
        !parsed.hash &&
        EXEC_PATH_RE.test(parsed.pathname)
      );
    } catch {
      return false;
    }
  }

  function makeClientRequestId() {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return 'req_' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function zonedDateTimeToUtc(dateStr, timeStr, tz) {
    if (!dateStr || !timeStr) return null;
    if (!tz || tz === 'local') {
      const d = new Date(`${dateStr}T${timeStr}`);
      return isNaN(d.getTime()) ? null : d;
    }
    const [y, m, day] = dateStr.split('-').map(Number);
    const [hh, mm] = timeStr.split(':').map(Number);
    if (!y || !m || !day || isNaN(hh) || isNaN(mm)) return null;
    if (tz === 'UTC') return new Date(Date.UTC(y, m - 1, day, hh, mm, 0));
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
    const getPart = (type) => Number((parts.find((p) => p.type === type) || {}).value || 0);
    let tzHour = getPart('hour');
    if (tzHour === 24) tzHour = 0;
    const tzAsUtcMs = Date.UTC(getPart('year'), getPart('month') - 1, getPart('day'), tzHour, getPart('minute'), 0);
    return new Date(guessUtc.getTime() - (tzAsUtcMs - guessUtc.getTime()));
  }

  function showToast(msg, isError, actionLabel, onAction) {
    const prev = document.getElementById('lo-compose-toast');
    if (prev) prev.remove();
    if (toastTimer) clearTimeout(toastTimer);
    const toast = el('div', { id: 'lo-compose-toast', className: `lo-toast${isError ? ' err' : ''}` }, [
      el('span', { text: msg }),
    ]);
    if (actionLabel && onAction) {
      toast.appendChild(
        el('button', {
          type: 'button',
          className: 'lo-toast-link',
          text: actionLabel,
          onClick: () => {
            toast.remove();
            onAction();
          },
        })
      );
    }
    document.body.appendChild(toast);
    toastTimer = setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, actionLabel ? 6500 : 4200);
  }

  function openDashboardView(viewId) {
    window.dispatchEvent(new CustomEvent('ledgerops:open-dashboard', { detail: { view: viewId || 'overview' } }));
  }

  // ---------------------------------------------------------------------------
  // Account Storage & HMAC-Signed Apps Script Calls
  // ---------------------------------------------------------------------------

  function readBridgeAccountCtx() {
    if (window.__LEDGEROPS_ACCOUNT_CTX__) {
      return window.__LEDGEROPS_ACCOUNT_CTX__;
    }
    return { email: '', ambiguous: true, candidates: [] };
  }

  function getActiveAccount() {
    if (!store.activeEmail || store.ambiguous) return null;
    const acct = store.accounts[store.activeEmail];
    if (!acct || acct.enabled === false) return null;
    if (!acct.url || !acct.token || !isValidExecUrl(acct.url)) return null;
    return acct;
  }

  async function gasCall(action, payload, overrideAcct) {
    const acct = overrideAcct || getActiveAccount();
    if (!acct) {
      throw new Error('This Gmail account is not linked or enabled in LedgerOps.');
    }
    const response = await chrome.runtime.sendMessage({
      type: 'GAS_REQUEST',
      url: acct.url,
      token: acct.token,
      action,
      payload: payload || {},
    });
    if (!response) throw new Error('No response from extension background worker.');
    if (!response.ok) {
      const err = new Error((response.data && response.data.error) || response.error || 'Apps Script request failed.');
      err.code = response.code || (response.data && response.data.code) || '';
      throw err;
    }
    return response.data;
  }

  async function loadStorageAccounts() {
    try {
      const data = await chrome.storage.local.get([STORAGE_KEYS.ACCOUNTS, STORAGE_KEYS.COMPOSE_EXPANDED]);
      store.accounts = data[STORAGE_KEYS.ACCOUNTS] || {};
      if (typeof data[STORAGE_KEYS.COMPOSE_EXPANDED] === 'boolean') {
        store.defaultExpanded = data[STORAGE_KEYS.COMPOSE_EXPANDED];
      }
    } catch {
      store.accounts = {};
    }
  }

  function clearStoreForAccount(nextEmail, ambiguous) {
    store.epoch += 1;
    store.activeEmail = String(nextEmail || '').trim().toLowerCase();
    store.ambiguous = Boolean(ambiguous);
    store.snapshot = null;
    store.pipelinesById = {};
    store.loadingSnapshot = false;
    store.loadingError = '';
  }

  async function syncAccountContextAndLoad(forceReload) {
    const ctx = readBridgeAccountCtx();
    const nextEmail = String(ctx.email || '').trim().toLowerCase();
    const nextAmbiguous = Boolean(ctx.ambiguous || !nextEmail);
    const changed = nextEmail !== store.activeEmail || nextAmbiguous !== store.ambiguous;

    await loadStorageAccounts();

    if (changed) {
      clearStoreForAccount(nextEmail, nextAmbiguous);
    }

    if (store.ambiguous || !getActiveAccount()) {
      refreshAllBars();
      return;
    }

    if (store.snapshot && !forceReload) {
      refreshAllBars();
      return;
    }

    if (store.loadingSnapshot && !forceReload) return;

    const myEpoch = store.epoch;
    const emailAtStart = store.activeEmail;
    const acct = getActiveAccount();
    store.loadingSnapshot = true;
    store.loadingError = '';
    refreshAllBars();

    try {
      const snap = await gasCall('getDashboardSnapshot', {}, acct);
      if (myEpoch !== store.epoch || emailAtStart !== store.activeEmail) return;
      const reported = String(snap.email || '').trim().toLowerCase();
      if (reported && reported !== emailAtStart) {
        throw new Error(`Account mismatch: Web App belongs to "${reported}", not "${emailAtStart}".`);
      }
      store.snapshot = snap;
      store.loadingError = '';
      // Clear cached pipelines when refreshing snapshot
      if (forceReload) store.pipelinesById = {};
    } catch (err) {
      if (myEpoch !== store.epoch || emailAtStart !== store.activeEmail) return;
      store.loadingError = err && err.message ? err.message : 'Failed to load pipelines.';
    } finally {
      if (myEpoch === store.epoch) {
        store.loadingSnapshot = false;
        refreshAllBars();
      }
    }
  }

  async function ensurePipelineLoaded(pipelineId, force) {
    if (!pipelineId) return null;
    if (!force && store.pipelinesById[pipelineId]) {
      return store.pipelinesById[pipelineId];
    }
    const myEpoch = store.epoch;
    const emailAtStart = store.activeEmail;
    const res = await gasCall('getPipeline', { pipelineId });
    if (myEpoch !== store.epoch || emailAtStart !== store.activeEmail) return null;
    if (res && res.pipeline) {
      store.pipelinesById[pipelineId] = res.pipeline;
      return res.pipeline;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Gmail Compose Window DOM Helpers
  // ---------------------------------------------------------------------------

  function getComposeElements(container) {
    const subjectInput = container.querySelector('input[name="subjectbox"]');
    const bodyEl =
      container.querySelector('div[role="textbox"][contenteditable="true"]') ||
      container.querySelector('div[g_editable="true"][contenteditable="true"]');
    if (!subjectInput || !bodyEl) return null;
    return { subjectInput, bodyEl };
  }

  function findToInput(container) {
    return (
      container.querySelector('input[aria-label*="To" i][type="text"]') ||
      container.querySelector('div[name="to"] input') ||
      container.querySelector('input[peoplekit-id]') ||
      container.querySelector('textarea[name="to"]') ||
      null
    );
  }

  function findRecipientInput(container, fieldName) {
    const f = String(fieldName || '').toLowerCase();
    if (f === 'to') return findToInput(container);
    return (
      container.querySelector(`div[name="${f}"] input`) ||
      container.querySelector(`input[aria-label*="${f}" i][type="text"]`) ||
      container.querySelector(`textarea[name="${f}"]`) ||
      null
    );
  }

  function readGmailFieldEmails(container, fieldName) {
    if (!container) return [];
    const f = String(fieldName || '').toLowerCase();
    const out = [];
    const seen = new Set();
    const addCandidate = (val) => {
      const text = String(val || '').trim();
      if (!text) return;
      const matches = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
      matches.forEach((m) => {
        if (!isValidEmail(m)) return;
        const key = m.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push(m);
      });
    };

    const roots = Array.from(container.querySelectorAll(`div[name="${f}"], tr.${f}, [aria-label="${f === 'cc' ? 'Cc' : 'Bcc'}"]`))
      .filter((n) => !n.closest(`.${BAR_CLASS}`));

    const scanRoot = (root) => {
      root.querySelectorAll('[data-hovercard-id], [email], input, textarea').forEach((node) => {
        if (node.closest(`.${BAR_CLASS}`)) return;
        if (node.hasAttribute('data-hovercard-id')) addCandidate(node.getAttribute('data-hovercard-id'));
        if (node.hasAttribute('email')) addCandidate(node.getAttribute('email'));
        if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') addCandidate(node.value);
      });
    };

    if (roots.length > 0) {
      roots.forEach((r) => {
        scanRoot(r);
        if (r.tagName === 'INPUT' || r.tagName === 'TEXTAREA') addCandidate(r.value);
      });
    } else {
      // Fallback for newer Gmail peoplekit inputs matched by aria-label
      container.querySelectorAll(`input[aria-label*="${f}" i], textarea[name="${f}"]`).forEach((inp) => {
        if (inp.closest(`.${BAR_CLASS}`)) return;
        addCandidate(inp.value);
        const row = inp.closest('div[role="region"], tr, .wO, .aoD');
        if (row && !row.closest(`.${BAR_CLASS}`)) {
          scanRoot(row);
        }
      });
    }

    return out;
  }

  function detectGmailAttachmentCount(container) {
    const candidates = container.querySelectorAll('[data-attachment-id], div.dL, div.vI');
    let count = 0;
    const seen = new Set();
    candidates.forEach((node) => {
      if (node.closest(`.${BAR_CLASS}`)) return;
      const txt = (node.textContent || '').trim();
      if (!txt || seen.has(txt)) return;
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        seen.add(txt);
        count += 1;
      }
    });
    return count;
  }

  function findSafeMountTarget(dialog, subjectInput, bodyEl) {
    // Walk up from bodyEl to find the highest ancestor inside dialog that does NOT contain subjectInput
    let bodyBranch = bodyEl;
    while (
      bodyBranch.parentElement &&
      bodyBranch.parentElement !== dialog &&
      !bodyBranch.parentElement.contains(subjectInput)
    ) {
      bodyBranch = bodyBranch.parentElement;
    }
    const parent = bodyBranch.parentElement;
    if (!parent) return null;
    if (bodyBranch.tagName === 'TR' && parent.tagName === 'TBODY') {
      // Wrap inside a TR/TD row so table DOM stays valid
      const tr = document.createElement('tr');
      tr.className = 'lo-compose-tr';
      const td = document.createElement('td');
      td.colSpan = 2;
      td.style.padding = '0';
      tr.appendChild(td);
      return { wrapper: tr, mount: td, parent, before: bodyBranch };
    }
    return { wrapper: null, mount: null, parent, before: bodyBranch };
  }

  function saveBodySelection(bodyEl) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (bodyEl.contains(range.commonAncestorContainer)) {
      lastSavedRangeByBody.set(bodyEl, range.cloneRange());
    }
  }

  function insertTokenIntoSubject(subjectInput, token) {
    const start = typeof subjectInput.selectionStart === 'number' ? subjectInput.selectionStart : subjectInput.value.length;
    const end = typeof subjectInput.selectionEnd === 'number' ? subjectInput.selectionEnd : subjectInput.value.length;
    const next = subjectInput.value.slice(0, start) + token + subjectInput.value.slice(end);
    subjectInput.value = next;
    subjectInput.focus();
    const pos = start + token.length;
    try {
      subjectInput.setSelectionRange(pos, pos);
    } catch {
      // Ignore if input type does not support selection range
    }
    subjectInput.dispatchEvent(new Event('input', { bubbles: true }));
    subjectInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function insertTokenIntoBody(bodyEl, token) {
    bodyEl.focus();
    const sel = window.getSelection();
    const saved = lastSavedRangeByBody.get(bodyEl);
    if (sel) {
      let useRange = null;
      if (sel.rangeCount > 0 && bodyEl.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        useRange = sel.getRangeAt(0);
      } else if (saved && bodyEl.contains(saved.commonAncestorContainer)) {
        sel.removeAllRanges();
        sel.addRange(saved);
        useRange = saved;
      } else {
        const endRange = document.createRange();
        endRange.selectNodeContents(bodyEl);
        endRange.collapse(false);
        sel.removeAllRanges();
        sel.addRange(endRange);
        useRange = endRange;
      }

      let inserted = false;
      try {
        inserted = document.execCommand('insertText', false, token);
      } catch {
        inserted = false;
      }
      if (!inserted && useRange) {
        useRange.deleteContents();
        const textNode = document.createTextNode(token);
        useRange.insertNode(textNode);
        useRange.setStartAfter(textNode);
        useRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(useRange);
      }
      saveBodySelection(bodyEl);
    } else {
      bodyEl.appendChild(document.createTextNode(token));
    }
    bodyEl.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // ---------------------------------------------------------------------------
  // Build & Refresh Per-Compose LedgerOps Bar
  // ---------------------------------------------------------------------------

  function renderBar(st) {
    const {
      bar,
      dot,
      metaText,
      pipelineSelect,
      emailColSelect,
      ccColSelect,
      bccColSelect,
      focusPill,
      varsWrap,
      statusNote,
      previewPanel,
      previewMeta,
      previewTo,
      previewCcRow,
      previewCc,
      previewBccRow,
      previewBcc,
      previewSubject,
      previewWarn,
      previewIframe,
      restoreBtn,
      scheduleBtn,
      previewBtn,
    } = st.ui;

    bar.classList.toggle('lo-collapsed', !st.expanded);

    // Clear previous state classes
    dot.className = 'lo-compose-dot';
    statusNote.className = 'lo-status-note lo-hidden';
    statusNote.textContent = '';

    const acct = getActiveAccount();

    if (store.ambiguous) {
      dot.classList.add('warn');
      metaText.textContent = 'Select Gmail account';
      statusNote.className = 'lo-status-note warn';
      statusNote.innerHTML = '';
      statusNote.appendChild(
        el('span', { text: 'Active Gmail account could not be confirmed automatically.' })
      );
      statusNote.appendChild(
        el('button', {
          type: 'button',
          className: 'lo-btn lo-btn-sm',
          text: 'Open Accounts & Setup',
          onClick: () => openDashboardView('accounts'),
        })
      );
      pipelineSelect.innerHTML = '';
      emailColSelect.innerHTML = '';
      ccColSelect.innerHTML = '';
      bccColSelect.innerHTML = '';
      varsWrap.innerHTML = '';
      varsWrap.appendChild(el('span', { className: 'lo-empty-vars', text: 'Select your account in LedgerOps first.' }));
      scheduleBtn.disabled = true;
      previewBtn.disabled = true;
      return;
    }

    if (!acct) {
      dot.classList.add('warn');
      metaText.textContent = store.activeEmail ? 'Not linked' : 'Not connected';
      statusNote.className = 'lo-status-note warn';
      statusNote.innerHTML = '';
      statusNote.appendChild(
        el('span', {
          text: store.activeEmail
            ? `${store.activeEmail} is not linked in LedgerOps yet.`
            : 'No linked Gmail account found.',
        })
      );
      statusNote.appendChild(
        el('button', {
          type: 'button',
          className: 'lo-btn',
          text: 'Link Account',
          onClick: () => openDashboardView('accounts'),
        })
      );
      pipelineSelect.innerHTML = '';
      emailColSelect.innerHTML = '';
      ccColSelect.innerHTML = '';
      bccColSelect.innerHTML = '';
      varsWrap.innerHTML = '';
      varsWrap.appendChild(el('span', { className: 'lo-empty-vars', text: 'Link this account to load pipeline variables.' }));
      scheduleBtn.disabled = true;
      previewBtn.disabled = true;
      return;
    }

    if (store.loadingSnapshot) {
      dot.classList.add('warn');
      metaText.textContent = 'Loading pipelines...';
      scheduleBtn.disabled = true;
      previewBtn.disabled = true;
      return;
    }

    if (store.loadingError) {
      dot.classList.add('err');
      metaText.textContent = 'Connection error';
      statusNote.className = 'lo-status-note err';
      statusNote.innerHTML = '';
      statusNote.appendChild(el('span', { text: store.loadingError }));
      statusNote.appendChild(
        el('button', {
          type: 'button',
          className: 'lo-btn',
          text: 'Retry',
          onClick: () => syncAccountContextAndLoad(true),
        })
      );
      scheduleBtn.disabled = true;
      previewBtn.disabled = true;
      return;
    }

    const pipelines = (store.snapshot && store.snapshot.pipelines) || [];
    const rawQuota = store.snapshot ? store.snapshot.remainingQuota : null;
    const qInfo = getEffectiveRemainingQuota(acct, typeof rawQuota === 'number' ? rawQuota : undefined);
    dot.classList.add('ok');
    metaText.textContent =
      qInfo.effective !== null
        ? `${qInfo.effective} left (cap ${qInfo.dailyLimit})`
        : `${acct.email} (cap ${qInfo.dailyLimit})`;
    metaText.title = `Configured cap: ${qInfo.dailyLimit}/day (${qInfo.accountType === 'workspace' ? 'Google Workspace' : 'Free Gmail'})${qInfo.upstream !== null ? ` • Google reports ${qInfo.upstream} left` : ''}`;

    // Populate Pipeline dropdown
    const prevPipe = st.pipelineId;
    pipelineSelect.innerHTML = '';
    if (pipelines.length === 0) {
      pipelineSelect.appendChild(el('option', { value: '', text: 'No pipelines yet' }));
      emailColSelect.innerHTML = '';
      emailColSelect.appendChild(el('option', { value: '', text: '—' }));
      ccColSelect.innerHTML = '';
      ccColSelect.appendChild(el('option', { value: '', text: '(None)' }));
      bccColSelect.innerHTML = '';
      bccColSelect.appendChild(el('option', { value: '', text: '(None)' }));
      varsWrap.innerHTML = '';
      varsWrap.appendChild(el('span', { className: 'lo-empty-vars', text: 'No pipelines found. Import a CSV or sync from LedgerOps.' }));
      scheduleBtn.disabled = true;
      previewBtn.disabled = true;
      return;
    }

    let selectedId = prevPipe && pipelines.some((p) => p.id === prevPipe) ? prevPipe : pipelines[0].id;
    st.pipelineId = selectedId;

    pipelines.forEach((p) => {
      pipelineSelect.appendChild(
        el('option', {
          value: p.id,
          text: `${p.name} (${p.rowCount})`,
          selected: p.id === selectedId,
        })
      );
    });

    const pData = store.pipelinesById[selectedId];
    if (!pData) {
      if (!st.loadingPipeline) {
        st.loadingPipeline = true;
        varsWrap.innerHTML = '';
        varsWrap.appendChild(el('span', { className: 'lo-empty-vars', text: 'Loading columns...' }));
        ensurePipelineLoaded(selectedId, false)
          .catch((err) => {
            showToast(err.message || 'Failed loading pipeline columns.', true);
          })
          .finally(() => {
            st.loadingPipeline = false;
            renderBar(st);
          });
      }
      scheduleBtn.disabled = true;
      previewBtn.disabled = true;
      return;
    }

    // Populate Email Column dropdown
    const headers = Array.isArray(pData.headers) ? pData.headers : [];
    const prevEmailCol = st.emailCol;
    let nextEmailCol =
      prevEmailCol && headers.includes(prevEmailCol)
        ? prevEmailCol
        : headers.find((h) => /e-?mail/i.test(h)) || headers[0] || '';
    st.emailCol = nextEmailCol;

    emailColSelect.innerHTML = '';
    headers.forEach((h) => {
      emailColSelect.appendChild(
        el('option', { value: h, text: h, selected: h === nextEmailCol })
      );
    });

    // Populate optional Cc / Bcc column dropdowns
    const nextCcCol = st.ccCol && headers.includes(st.ccCol) ? st.ccCol : '';
    const nextBccCol = st.bccCol && headers.includes(st.bccCol) ? st.bccCol : '';
    st.ccCol = nextCcCol;
    st.bccCol = nextBccCol;

    ccColSelect.innerHTML = '';
    ccColSelect.appendChild(el('option', { value: '', text: '(None)', selected: !nextCcCol }));
    headers.forEach((h) => {
      ccColSelect.appendChild(el('option', { value: h, text: h, selected: h === nextCcCol }));
    });

    bccColSelect.innerHTML = '';
    bccColSelect.appendChild(el('option', { value: '', text: '(None)', selected: !nextBccCol }));
    headers.forEach((h) => {
      bccColSelect.appendChild(el('option', { value: h, text: h, selected: h === nextBccCol }));
    });

    focusPill.textContent = st.lastField === 'subject' ? 'Insert → Subject' : 'Insert → Body';

    // Populate Variable chips
    varsWrap.innerHTML = '';
    if (headers.length === 0) {
      varsWrap.appendChild(el('span', { className: 'lo-empty-vars', text: 'This pipeline has no column headers.' }));
    } else {
      headers.forEach((h) => {
        const token = `{{${h}}}`;
        const chip = el('button', {
          type: 'button',
          className: 'lo-var-chip',
          title: `Click to insert ${token} at cursor in ${st.lastField === 'subject' ? 'Subject' : 'Body'}`,
          text: token,
        });
        chip.addEventListener('mousedown', (e) => {
          // Prevent stealing focus/selection from Gmail Subject or Body editor
          e.preventDefault();
        });
        chip.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (st.lastField === 'subject') {
            insertTokenIntoSubject(st.subjectInput, token);
          } else {
            insertTokenIntoBody(st.bodyEl, token);
          }
          if (st.previewOpen) updatePreview(st);
        });
        varsWrap.appendChild(chip);
      });
    }

    scheduleBtn.disabled = pData.rows.length === 0;
    previewBtn.disabled = pData.rows.length === 0;
    restoreBtn.classList.toggle('lo-hidden', !st.savedTemplateSnapshot);

    // Subtle warning when Gmail native attachments are present
    const attachCount = detectGmailAttachmentCount(st.dialog);
    if (attachCount > 0 && st.expanded) {
      statusNote.className = 'lo-status-note warn';
      statusNote.innerHTML = '';
      statusNote.appendChild(
        el('span', {
          text: `Note: ${attachCount} Gmail attachment(s) detected. Bulk "Schedule Send" via Apps Script sends text/HTML only (use "Fill Row" + Gmail's Send button to send attachments manually).`,
        })
      );
    }

    if (st.previewOpen) {
      previewPanel.classList.remove('lo-hidden');
      updatePreview(st);
    } else {
      previewPanel.classList.add('lo-hidden');
    }

    // Keep references fresh for preview refresh
    void previewMeta;
    void previewTo;
    void previewCcRow;
    void previewCc;
    void previewBccRow;
    void previewBcc;
    void previewSubject;
    void previewWarn;
    void previewIframe;
  }

  function resolveRowRecipients(st, row, nativeCcOverride, nativeBccOverride) {
    const nativeCc = nativeCcOverride !== undefined ? nativeCcOverride : readGmailFieldEmails(st.dialog, 'cc');
    const nativeBcc = nativeBccOverride !== undefined ? nativeBccOverride : readGmailFieldEmails(st.dialog, 'bcc');
    const ccRaw = [
      ...nativeCc,
      st.ccExtra ? applyVariables(st.ccExtra, row, { htmlEscapeValues: false }).text : '',
      st.ccCol ? String(row[st.ccCol] || '') : '',
    ].filter(Boolean).join(',');
    const bccRaw = [
      ...nativeBcc,
      st.bccExtra ? applyVariables(st.bccExtra, row, { htmlEscapeValues: false }).text : '',
      st.bccCol ? String(row[st.bccCol] || '') : '',
    ].filter(Boolean).join(',');
    return {
      ccList: parseEmailList(ccRaw),
      bccList: parseEmailList(bccRaw),
    };
  }

  function updatePreview(st) {
    const pData = store.pipelinesById[st.pipelineId];
    const { previewMeta, previewTo, previewCcRow, previewCc, previewBccRow, previewBcc, previewSubject, previewWarn, previewIframe } = st.ui;
    if (!pData || !Array.isArray(pData.rows) || pData.rows.length === 0) {
      previewMeta.textContent = 'Row 0 of 0';
      previewTo.textContent = '—';
      previewCcRow.classList.add('lo-hidden');
      previewBccRow.classList.add('lo-hidden');
      previewSubject.textContent = st.subjectInput.value || '—';
      previewWarn.classList.add('lo-hidden');
      previewIframe.srcdoc = '<!doctype html><html><body style="font-family:sans-serif;font-size:13px;color:#64748b;margin:8px">No rows in this pipeline.</body></html>';
      return;
    }

    const idx = Math.max(0, Math.min(pData.rows.length - 1, st.previewIndex));
    st.previewIndex = idx;
    const row = pData.rows[idx].cells || {};
    const subjectTpl = st.subjectInput.value || '';
    const bodyHtmlTpl = st.bodyEl.innerHTML || '';

    const { ccList, bccList } = resolveRowRecipients(st, row);
    const subjRes = applyVariables(subjectTpl, row, { htmlEscapeValues: false });
    const bodyRes = applyVariables(bodyHtmlTpl, row, { htmlEscapeValues: true });
    const unresolved = Array.from(new Set([...subjRes.unresolved, ...bodyRes.unresolved]));

    previewMeta.textContent = `Row ${idx + 1} of ${pData.rows.length}`;
    previewTo.textContent = row[st.emailCol] || '(empty)';
    previewCcRow.classList.toggle('lo-hidden', ccList.length === 0);
    previewCc.textContent = ccList.join(', ');
    previewBccRow.classList.toggle('lo-hidden', bccList.length === 0);
    previewBcc.textContent = bccList.join(', ');
    previewSubject.textContent = subjRes.text || '(empty subject)';

    if (unresolved.length > 0) {
      previewWarn.textContent = `Unresolved variable(s): ${unresolved.map((v) => `{{${v}}}`).join(', ')} — these will render blank when sent.`;
      previewWarn.classList.remove('lo-hidden');
    } else {
      previewWarn.classList.add('lo-hidden');
    }

    previewIframe.srcdoc =
      '<!doctype html><html><head><meta charset="utf-8"><style>' +
      'body{font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.45;color:#222;margin:8px;word-wrap:break-word;}' +
      'img{max-width:100%;height:auto;}' +
      '</style></head><body>' +
      (bodyRes.text || '<em style="color:#64748b">(empty body)</em>') +
      '</body></html>';
  }

  function fillCurrentRowIntoGmail(st) {
    const pData = store.pipelinesById[st.pipelineId];
    if (!pData || !pData.rows || pData.rows.length === 0) return;
    const idx = Math.max(0, Math.min(pData.rows.length - 1, st.previewIndex));
    const row = pData.rows[idx].cells || {};

    if (!st.savedTemplateSnapshot) {
      st.savedTemplateSnapshot = {
        subject: st.subjectInput.value,
        bodyHtml: st.bodyEl.innerHTML,
      };
    }

    const subjRes = applyVariables(st.savedTemplateSnapshot.subject, row, { htmlEscapeValues: false });
    const bodyRes = applyVariables(st.savedTemplateSnapshot.bodyHtml, row, { htmlEscapeValues: true });

    st.subjectInput.value = subjRes.text;
    st.subjectInput.dispatchEvent(new Event('input', { bubbles: true }));
    st.subjectInput.dispatchEvent(new Event('change', { bubbles: true }));

    st.bodyEl.innerHTML = bodyRes.text;
    st.bodyEl.dispatchEvent(new Event('input', { bubbles: true }));

    const recipient = String(row[st.emailCol] || '').trim();
    const toInput = findToInput(st.dialog);
    const addEmailsToField = (fieldName, emails) => {
      if (!emails || emails.length === 0) return;
      const inp = findRecipientInput(st.dialog, fieldName);
      if (!inp) return;
      const existing = readGmailFieldEmails(st.dialog, fieldName).map((x) => x.toLowerCase());
      emails.forEach((em) => {
        if (existing.includes(em.toLowerCase())) return;
        inp.focus();
        inp.value = em;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      });
    };
    const rowCc = st.ccCol ? parseEmailList(row[st.ccCol]) : [];
    const rowBcc = st.bccCol ? parseEmailList(row[st.bccCol]) : [];
    addEmailsToField('cc', rowCc);
    addEmailsToField('bcc', rowBcc);

    if (recipient && toInput) {
      toInput.focus();
      toInput.value = recipient;
      toInput.dispatchEvent(new Event('input', { bubbles: true }));
      toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      showToast(`Filled Row ${idx + 1} (${recipient}). Click "Restore Template" anytime to revert.`);
    } else if (recipient) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(recipient).catch(() => {});
      }
      showToast(`Filled Row ${idx + 1}. Recipient "${recipient}" copied to clipboard — paste into To.`);
    } else {
      showToast(`Filled Row ${idx + 1}. Click "Restore Template" anytime to revert.`);
    }

    renderBar(st);
  }

  function restoreTemplate(st) {
    if (!st.savedTemplateSnapshot) return;
    st.subjectInput.value = st.savedTemplateSnapshot.subject;
    st.subjectInput.dispatchEvent(new Event('input', { bubbles: true }));
    st.subjectInput.dispatchEvent(new Event('change', { bubbles: true }));

    st.bodyEl.innerHTML = st.savedTemplateSnapshot.bodyHtml;
    st.bodyEl.dispatchEvent(new Event('input', { bubbles: true }));

    st.savedTemplateSnapshot = null;
    renderBar(st);
    showToast('Original {{Variable}} template restored.');
  }

  // ---------------------------------------------------------------------------
  // Schedule Send Modal (inside Gmail, directly reading Gmail Subject + HTML Body)
  // ---------------------------------------------------------------------------

  function openScheduleModal(st) {
    const pData = store.pipelinesById[st.pipelineId];
    if (!pData || !pData.rows || pData.rows.length === 0) {
      showToast('Select a pipeline with rows first.', true);
      return;
    }

    // Use the restored template if user clicked "Fill Row" earlier so bulk sends never accidentally freeze Row 1
    const rawSubject = st.savedTemplateSnapshot ? st.savedTemplateSnapshot.subject : st.subjectInput.value;
    const rawBodyHtml = st.savedTemplateSnapshot ? st.savedTemplateSnapshot.bodyHtml : st.bodyEl.innerHTML;
    const plainCheck = String(rawBodyHtml || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();

    if (!String(rawSubject || '').trim()) {
      showToast('Enter a Subject line in Gmail first.', true);
      st.subjectInput.focus();
      return;
    }
    if (!plainCheck && !/<img\b/i.test(rawBodyHtml)) {
      showToast('Write your email message in Gmail first.', true);
      st.bodyEl.focus();
      return;
    }

    const prev = document.getElementById('lo-compose-schedule-modal');
    if (prev) prev.remove();

    const startDefault = new Date(Date.now() + 5 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const defaultDate = `${startDefault.getFullYear()}-${pad(startDefault.getMonth() + 1)}-${pad(startDefault.getDate())}`;
    const defaultTime = `${pad(startDefault.getHours())}:${pad(startDefault.getMinutes())}`;
    let pendingRequestId = makeClientRequestId();
    const epochAtOpen = store.epoch;

    const closeModal = () => {
      if (backdrop.parentNode) backdrop.remove();
      document.removeEventListener('keydown', onEsc);
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') closeModal();
    };
    document.addEventListener('keydown', onEsc);

    const campaignNameInput = el('input', {
      type: 'text',
      className: 'lo-input',
      value: `${pData.name} Outreach`,
      placeholder: 'e.g. Q1 Outreach Wave 1',
    });
    const senderNameInput = el('input', {
      type: 'text',
      className: 'lo-input',
      placeholder: 'Optional display name',
    });
    const replyToInput = el('input', {
      type: 'email',
      className: 'lo-input',
      placeholder: 'Optional reply-to email',
    });
    const nativeCcSeed = readGmailFieldEmails(st.dialog, 'cc');
    const nativeBccSeed = readGmailFieldEmails(st.dialog, 'bcc');
    const combinedCcSeed = Array.from(new Set([...nativeCcSeed, ...String(st.ccExtra || '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)])).join(', ');
    const combinedBccSeed = Array.from(new Set([...nativeBccSeed, ...String(st.bccExtra || '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)])).join(', ');
    const ccExtraInput = el('input', {
      type: 'text',
      className: 'lo-input',
      value: combinedCcSeed,
      placeholder: 'Optional static or {{CC}} emails',
    });
    const bccExtraInput = el('input', {
      type: 'text',
      className: 'lo-input',
      value: combinedBccSeed,
      placeholder: 'Optional static or {{BCC}} emails',
    });
    const dateInput = el('input', { type: 'date', className: 'lo-input', value: defaultDate, required: true });
    const timeInput = el('input', { type: 'time', className: 'lo-input', value: defaultTime, required: true });
    const tzSelect = el(
      'select',
      { className: 'lo-modal-select' },
      TIMEZONES.map(([v, label]) => el('option', { value: v, text: label, selected: v === 'local' }))
    );
    const delayValInput = el('input', { type: 'number', className: 'lo-input', min: '5', max: '1440', value: '30', required: true });
    const delayUnitSelect = el('select', { className: 'lo-modal-select' }, [
      el('option', { value: 'sec', text: 'Seconds', selected: true }),
      el('option', { value: 'min', text: 'Minutes' }),
    ]);
    const countInput = el('input', {
      type: 'number',
      className: 'lo-input',
      min: '1',
      max: '5000',
      value: String(Math.min(50, pData.rows.length)),
      required: true,
    });
    const startRowInput = el('input', {
      type: 'number',
      className: 'lo-input',
      min: '1',
      max: String(pData.rows.length),
      value: '1',
      required: true,
    });
    const skipSentCheck = el('input', { type: 'checkbox', checked: true });

    const summaryBox = el('div', { className: 'lo-summary-box' });
    const warnBox = el('div', { className: 'lo-warn-box lo-hidden' });
    const errBox = el('div', { className: 'lo-err-box lo-hidden' });
    const submitBtn = el('button', { type: 'submit', className: 'lo-btn lo-btn-primary', text: 'Confirm Schedule Send' });
    submitBtn.style.height = '32px';
    submitBtn.style.padding = '0 14px';

    const attachCount = detectGmailAttachmentCount(st.dialog);

    const getDelaySec = () => {
      const n = Number(delayValInput.value);
      if (!Number.isInteger(n)) return null;
      if (delayUnitSelect.value === 'min') {
        return n >= 1 && n <= 1440 ? n * 60 : null;
      }
      return n >= 5 && n <= 86400 ? n : null;
    };

    const getTzLabel = () => {
      return tzSelect.value === 'local'
        ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local'
        : tzSelect.value;
    };

    const updateSummary = () => {
      errBox.classList.add('lo-hidden');
      const delaySec = getDelaySec();
      const count = Number(countInput.value);
      const startRow = Number(startRowInput.value);
      const startUtc = zonedDateTimeToUtc(dateInput.value, timeInput.value, tzSelect.value);

      if (!delaySec || !Number.isInteger(count) || count < 1 || !Number.isInteger(startRow) || startRow < 1 || startRow > pData.rows.length || !startUtc) {
        summaryBox.textContent = 'Check your date, time, delay (5s–1440m), start row, and count.';
        warnBox.classList.add('lo-hidden');
        return;
      }

      const slice = pData.rows.slice(startRow - 1);
      const validRows = slice.filter((r) => isValidEmail(r.cells && r.cells[st.emailCol]));
      const invalidCount = slice.length - validRows.length;
      const actualCount = Math.min(count, validRows.length);
      const durationMin = Math.round(((Math.max(1, actualCount) - 1) * delaySec) / 60);
      const tzLabel = getTzLabel();

      const ccTpl = ccExtraInput.value.trim();
      const bccTpl = bccExtraInput.value.trim();
      const totalRecipients = validRows.slice(0, actualCount).reduce((sum, r) => {
        const row = r.cells || {};
        const ccRaw = [ccTpl ? applyVariables(ccTpl, row).text : '', st.ccCol ? String(row[st.ccCol] || '') : ''].filter(Boolean).join(',');
        const bccRaw = [bccTpl ? applyVariables(bccTpl, row).text : '', st.bccCol ? String(row[st.bccCol] || '') : ''].filter(Boolean).join(',');
        return sum + 1 + parseEmailList(ccRaw).length + parseEmailList(bccRaw).length;
      }, 0);

      summaryBox.textContent = '';
      summaryBox.appendChild(
        el('div', {}, [
          el('strong', { text: `${actualCount}` }),
          ` valid email(s) / `,
          el('strong', { text: `${totalRecipients}` }),
          ` total recipient(s) (To + Cc + Bcc) from row ${startRow}+` + (invalidCount > 0 ? ` (${invalidCount} blank/invalid skipped)` : ''),
        ])
      );
      summaryBox.appendChild(
        el('div', {
          text:
            `Pipeline: ${pData.name} • To: ${st.emailCol}` +
            (st.ccCol ? ` • Cc col: ${st.ccCol}` : '') +
            (st.bccCol ? ` • Bcc col: ${st.bccCol}` : '') +
            ` • Delay: ${delaySec}s • Est. duration: ${durationMin} min`,
        })
      );
      summaryBox.appendChild(
        el('div', {
          text: `Start (${tzLabel}): ${startUtc.toLocaleString(undefined, { timeZone: tzLabel })} • UTC: ${startUtc.toISOString()}`,
        })
      );

      const warnings = [];
      const activeAcct = getActiveAccount();
      const qInfo = store.snapshot && activeAcct ? getEffectiveRemainingQuota(activeAcct, store.snapshot.remainingQuota) : null;
      if (qInfo && qInfo.effective !== null && totalRecipients > qInfo.effective) {
        warnings.push(`Batch targets ${totalRecipients} total recipient(s) (To + Cc + Bcc), exceeding your remaining limit of ${qInfo.effective} today (cap: ${qInfo.dailyLimit}/day, Google: ${qInfo.upstream}).`);
      }
      if (st.savedTemplateSnapshot) {
        warnings.push('Using your original saved {{Variable}} template (not the single-row preview currently shown in Gmail).');
      }
      if (attachCount > 0) {
        warnings.push(`${attachCount} Gmail attachment(s) will NOT be included in bulk Apps Script sends.`);
      }
      const probeRow = pData.rows[Math.max(0, startRow - 1)].cells || {};
      const unresolved = Array.from(
        new Set([
          ...applyVariables(rawSubject, probeRow).unresolved,
          ...applyVariables(rawBodyHtml, probeRow, { htmlEscapeValues: true }).unresolved,
          ...applyVariables(ccTpl, probeRow).unresolved,
          ...applyVariables(bccTpl, probeRow).unresolved,
        ])
      );
      if (unresolved.length > 0) {
        warnings.push(`Unresolved variable(s): ${unresolved.map((v) => `{{${v}}}`).join(', ')} (will render blank).`);
      }

      if (warnings.length > 0) {
        warnBox.textContent = warnings.join(' ');
        warnBox.classList.remove('lo-hidden');
      } else {
        warnBox.classList.add('lo-hidden');
      }
    };

    const form = el('form', {}, [
      el('div', { className: 'lo-form-grid', style: 'margin-bottom:10px' }, [
        el('div', { className: 'lo-field' }, [el('label', { text: 'Campaign Name' }), campaignNameInput]),
        el('div', { className: 'lo-field' }, [el('label', { text: 'Sender Display Name' }), senderNameInput]),
        el('div', { className: 'lo-field' }, [el('label', { text: 'Start Date' }), dateInput]),
        el('div', { className: 'lo-field' }, [el('label', { text: 'Start Time' }), timeInput]),
      ]),
      el('div', { className: 'lo-field', style: 'margin-bottom:10px' }, [
        el('label', { text: 'Timezone' }),
        tzSelect,
      ]),
      el('div', { className: 'lo-form-grid', style: 'margin-bottom:8px' }, [
        el('div', { className: 'lo-field' }, [
          el('label', { text: 'Delay Between Emails' }),
          el('div', { className: 'lo-pair' }, [delayValInput, delayUnitSelect]),
        ]),
        el('div', { className: 'lo-field' }, [el('label', { text: 'Max Emails to Send' }), countInput]),
      ]),
      el('div', { className: 'lo-preset-row', style: 'margin-bottom:10px' }, [
        el('span', { className: 'lo-label-inline', text: 'Quick delay:' }),
        ...[
          ['15s', '15', 'sec'],
          ['30s', '30', 'sec'],
          ['1m', '1', 'min'],
          ['2m', '2', 'min'],
          ['5m', '5', 'min'],
        ].map(([label, val, unit]) =>
          el('button', {
            type: 'button',
            className: 'lo-preset-btn',
            text: label,
            onClick: () => {
              delayValInput.value = val;
              delayUnitSelect.value = unit;
              pendingRequestId = makeClientRequestId();
              updateSummary();
            },
          })
        ),
      ]),
      el('div', { className: 'lo-form-grid', style: 'margin-bottom:10px' }, [
        el('div', { className: 'lo-field' }, [el('label', { text: 'Start From Row # (1-based)' }), startRowInput]),
        el('div', { className: 'lo-field' }, [el('label', { text: 'Reply-To Email' }), replyToInput]),
      ]),
      el('div', { className: 'lo-form-grid', style: 'margin-bottom:10px' }, [
        el('div', { className: 'lo-field' }, [
          el('label', { text: st.ccCol ? `Cc Extra (plus col: ${st.ccCol})` : 'Cc (static or {{Vars}})' }),
          ccExtraInput,
        ]),
        el('div', { className: 'lo-field' }, [
          el('label', { text: st.bccCol ? `Bcc Extra (plus col: ${st.bccCol})` : 'Bcc (static or {{Vars}})' }),
          bccExtraInput,
        ]),
      ]),
      el('label', { className: 'lo-check-row', style: 'margin-bottom:10px' }, [
        skipSentCheck,
        el('span', { text: 'Skip duplicates & recipients already SENT in this pipeline' }),
      ]),
      summaryBox,
      el('div', { style: 'height:8px' }),
      warnBox,
      errBox,
      el('div', { className: 'lo-modal-footer', style: 'margin-top:10px' }, [
        el('button', {
          type: 'button',
          className: 'lo-btn',
          style: 'height:32px;padding:0 12px',
          text: 'Cancel',
          onClick: closeModal,
        }),
        submitBtn,
      ]),
    ]);

    [campaignNameInput, senderNameInput, replyToInput, ccExtraInput, bccExtraInput, dateInput, timeInput, tzSelect, delayValInput, delayUnitSelect, countInput, startRowInput, skipSentCheck].forEach((ctrl) => {
      ctrl.addEventListener('input', () => {
        pendingRequestId = makeClientRequestId();
        updateSummary();
      });
      ctrl.addEventListener('change', () => {
        pendingRequestId = makeClientRequestId();
        updateSummary();
      });
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.classList.add('lo-hidden');
      const delaySec = getDelaySec();
      const count = Number(countInput.value);
      const startRow = Number(startRowInput.value);
      const startUtc = zonedDateTimeToUtc(dateInput.value, timeInput.value, tzSelect.value);
      const replyTo = replyToInput.value.trim();

      if (!delaySec) {
        errBox.textContent = 'Delay must be between 5 seconds and 1440 minutes.';
        errBox.classList.remove('lo-hidden');
        return;
      }
      if (!Number.isInteger(count) || count < 1 || count > 5000) {
        errBox.textContent = 'Email count must be a whole number between 1 and 5000.';
        errBox.classList.remove('lo-hidden');
        return;
      }
      if (!Number.isInteger(startRow) || startRow < 1 || startRow > pData.rows.length) {
        errBox.textContent = `Start row must be between 1 and ${pData.rows.length}.`;
        errBox.classList.remove('lo-hidden');
        return;
      }
      if (!startUtc || startUtc.getTime() < Date.now() - 24 * 60 * 60 * 1000) {
        errBox.textContent = 'Choose a valid start date/time (not more than 24h in the past).';
        errBox.classList.remove('lo-hidden');
        return;
      }
      if (replyTo && !isValidEmail(replyTo)) {
        errBox.textContent = 'Reply-To email address is invalid.';
        errBox.classList.remove('lo-hidden');
        return;
      }

      const candidates = pData.rows
        .slice(startRow - 1)
        .filter((r) => isValidEmail(r.cells && r.cells[st.emailCol]));
      if (candidates.length === 0) {
        errBox.textContent = 'No valid email addresses found from that start row.';
        errBox.classList.remove('lo-hidden');
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Scheduling...';
      try {
        const res = await gasCall('scheduleCampaign', {
          clientRequestId: pendingRequestId,
          name: campaignNameInput.value.trim() || `${pData.name} Outreach`,
          pipelineId: pData.id,
          pipelineName: pData.name,
          emailColumn: st.emailCol,
          ccColumn: st.ccCol || '',
          bccColumn: st.bccCol || '',
          ccTemplate: ccExtraInput.value.trim(),
          bccTemplate: bccExtraInput.value.trim(),
          subjectTemplate: rawSubject,
          bodyTemplate: rawBodyHtml,
          isHtml: true,
          senderName: senderNameInput.value.trim(),
          replyTo,
          timezone: getTzLabel(),
          skipAlreadySent: skipSentCheck.checked,
          startAt: startUtc.toISOString(),
          delaySeconds: delaySec,
          maxEmails: count,
          rows: candidates,
        });
        if (epochAtOpen !== store.epoch) return;
        closeModal();
        const dupNote = res.skippedDuplicate ? ` (${res.skippedDuplicate} skipped)` : '';
        showToast(
          `Scheduled ${res.queued} email(s)${dupNote} from Gmail compose!`,
          false,
          'View Campaigns',
          () => openDashboardView('campaigns')
        );
        void syncAccountContextAndLoad(true);
      } catch (err) {
        if (epochAtOpen !== store.epoch) return;
        errBox.textContent = err && err.message ? err.message : 'Failed to schedule campaign.';
        errBox.classList.remove('lo-hidden');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Confirm Schedule Send';
      }
    });

    const card = el('div', { className: 'lo-modal-card' }, [
      el('div', { className: 'lo-modal-header' }, [
        el('div', {}, [
          el('h2', { className: 'lo-modal-title', text: 'Schedule Send from Gmail' }),
          el('p', {
            className: 'lo-modal-sub',
            text: 'Sends your exact formatted Gmail message with personalized {{Variables}} via Apps Script.',
          }),
        ]),
        el('button', { type: 'button', className: 'lo-btn lo-btn-ghost', text: '✕', onClick: closeModal }),
      ]),
      form,
    ]);

    const backdrop = el('div', { id: 'lo-compose-schedule-modal', className: 'lo-modal-backdrop' }, [card]);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
    document.body.appendChild(backdrop);
    updateSummary();
  }

  // ---------------------------------------------------------------------------
  // Mount Bar inside a Gmail Compose Dialog
  // ---------------------------------------------------------------------------

  function mountIntoDialog(dialog) {
    if (dialogStateMap.has(dialog)) return;
    const found = getComposeElements(dialog);
    if (!found) return;
    const { subjectInput, bodyEl } = found;

    // Avoid mounting inside LedgerOps' own drawer or duplicate bars
    if (dialog.closest('#ledgerops-overlay')) return;
    if (dialog.querySelector(`.${BAR_CLASS}`)) return;

    const target = findSafeMountTarget(dialog, subjectInput, bodyEl);
    if (!target) return;

    const dot = el('span', { className: 'lo-compose-dot' });
    const metaText = el('span', { className: 'lo-compose-meta', text: 'Loading...' });
    const pipelineSelect = el('select', { className: 'lo-select', 'aria-label': 'LedgerOps Pipeline' });
    const emailColSelect = el('select', { className: 'lo-select', 'aria-label': 'Recipient Email Column' });
    const ccColSelect = el('select', { className: 'lo-select', 'aria-label': 'Optional Cc Column' });
    const bccColSelect = el('select', { className: 'lo-select', 'aria-label': 'Optional Bcc Column' });
    const focusPill = el('span', { className: 'lo-focus-pill', text: 'Insert → Body' });
    const varsWrap = el('div', { className: 'lo-vars-wrap' });
    const statusNote = el('div', { className: 'lo-status-note lo-hidden' });

    const previewMeta = el('span', { className: 'lo-preview-title', text: 'Row 0 of 0' });
    const previewTo = el('span', { className: 'lo-preview-env-val', text: '—' });
    const previewCc = el('span', { className: 'lo-preview-env-val', text: '—' });
    const previewCcRow = el('div', { className: 'lo-preview-env-row lo-hidden' }, [
      el('span', { className: 'lo-preview-env-label', text: 'Cc:' }),
      previewCc,
    ]);
    const previewBcc = el('span', { className: 'lo-preview-env-val', text: '—' });
    const previewBccRow = el('div', { className: 'lo-preview-env-row lo-hidden' }, [
      el('span', { className: 'lo-preview-env-label', text: 'Bcc:' }),
      previewBcc,
    ]);
    const previewSubject = el('span', { className: 'lo-preview-env-val', text: '—' });
    const previewWarn = el('div', { className: 'lo-preview-warn lo-hidden' });
    const previewIframe = el('iframe', {
      className: 'lo-preview-iframe',
      sandbox: '',
      title: 'LedgerOps Personalized Preview',
    });

    const restoreBtn = el('button', { type: 'button', className: 'lo-btn lo-hidden', text: '↺ Restore Template' });
    const previewBtn = el('button', { type: 'button', className: 'lo-btn lo-btn-accent', text: 'Preview' });
    const scheduleBtn = el('button', { type: 'button', className: 'lo-btn lo-btn-primary', text: 'Schedule Send' });

    const previewPanel = el('div', { className: 'lo-preview-panel lo-hidden' }, [
      el('div', { className: 'lo-preview-head' }, [
        previewMeta,
        el('div', { className: 'lo-preview-nav' }, [
          el('button', {
            type: 'button',
            className: 'lo-btn',
            text: '‹',
            title: 'Previous row',
            onClick: () => {
              st.previewIndex = Math.max(0, st.previewIndex - 1);
              updatePreview(st);
            },
          }),
          el('button', {
            type: 'button',
            className: 'lo-btn',
            text: '›',
            title: 'Next row',
            onClick: () => {
              st.previewIndex += 1;
              updatePreview(st);
            },
          }),
          el('button', {
            type: 'button',
            className: 'lo-btn lo-btn-accent',
            text: 'Fill Row',
            title: 'Populate Gmail To, Subject & Body with this row for manual sending',
            onClick: () => fillCurrentRowIntoGmail(st),
          }),
          el('button', {
            type: 'button',
            className: 'lo-btn lo-btn-ghost',
            text: '✕',
            onClick: () => {
              st.previewOpen = false;
              previewPanel.classList.add('lo-hidden');
            },
          }),
        ]),
      ]),
      el('div', { className: 'lo-preview-env' }, [
        el('div', { className: 'lo-preview-env-row' }, [
          el('span', { className: 'lo-preview-env-label', text: 'To:' }),
          previewTo,
        ]),
        previewCcRow,
        previewBccRow,
        el('div', { className: 'lo-preview-env-row' }, [
          el('span', { className: 'lo-preview-env-label', text: 'Subject:' }),
          previewSubject,
        ]),
      ]),
      previewWarn,
      previewIframe,
    ]);

    const bar = el('div', { className: BAR_CLASS }, [
      el('div', { className: 'lo-compose-header' }, [
        el('div', { className: 'lo-compose-brand-group' }, [
          el('button', {
            type: 'button',
            className: 'lo-compose-toggle',
            title: 'Show / hide LedgerOps Pipeline Variables',
            onClick: () => {
              st.expanded = !st.expanded;
              store.defaultExpanded = st.expanded;
              chrome.storage.local.set({ [STORAGE_KEYS.COMPOSE_EXPANDED]: st.expanded }).catch(() => {});
              renderBar(st);
            },
          }, [
            el('span', { className: 'lo-compose-badge', text: 'LO' }),
            dot,
            el('span', { text: 'Variables' }),
            el('span', { className: 'lo-compose-chevron', text: '▾' }),
          ]),
          metaText,
        ]),
        el('div', { className: 'lo-compose-actions' }, [
          restoreBtn,
          previewBtn,
          scheduleBtn,
          el('button', {
            type: 'button',
            className: 'lo-btn lo-btn-ghost',
            title: 'Refresh pipelines from Google Sheet',
            text: '↻',
            onClick: () => syncAccountContextAndLoad(true),
          }),
          el('button', {
            type: 'button',
            className: 'lo-btn lo-btn-ghost',
            title: 'Open LedgerOps Dashboard',
            text: '⊞',
            onClick: () => openDashboardView('pipelines'),
          }),
        ]),
      ]),
      el('div', { className: 'lo-compose-body' }, [
        el('div', { className: 'lo-controls-row' }, [
          el('div', { className: 'lo-field-inline' }, [
            el('span', { className: 'lo-label-inline', text: 'Pipeline' }),
            pipelineSelect,
          ]),
          el('div', { className: 'lo-field-inline' }, [
            el('span', { className: 'lo-label-inline', text: 'To' }),
            emailColSelect,
          ]),
          el('div', { className: 'lo-field-inline' }, [
            el('span', { className: 'lo-label-inline', text: 'Cc' }),
            ccColSelect,
          ]),
          el('div', { className: 'lo-field-inline' }, [
            el('span', { className: 'lo-label-inline', text: 'Bcc' }),
            bccColSelect,
          ]),
          focusPill,
        ]),
        varsWrap,
        statusNote,
        previewPanel,
      ]),
    ]);

    const st = {
      dialog,
      subjectInput,
      bodyEl,
      expanded: store.defaultExpanded,
      pipelineId: '',
      emailCol: '',
      ccCol: '',
      bccCol: '',
      ccExtra: '',
      bccExtra: '',
      lastField: 'body',
      previewOpen: false,
      previewIndex: 0,
      loadingPipeline: false,
      savedTemplateSnapshot: null,
      ui: {
        bar,
        dot,
        metaText,
        pipelineSelect,
        emailColSelect,
        ccColSelect,
        bccColSelect,
        focusPill,
        varsWrap,
        statusNote,
        previewPanel,
        previewMeta,
        previewTo,
        previewCcRow,
        previewCc,
        previewBccRow,
        previewBcc,
        previewSubject,
        previewWarn,
        previewIframe,
        restoreBtn,
        scheduleBtn,
        previewBtn,
      },
    };

    pipelineSelect.addEventListener('change', () => {
      st.pipelineId = pipelineSelect.value;
      st.emailCol = '';
      st.ccCol = '';
      st.bccCol = '';
      st.previewIndex = 0;
      renderBar(st);
    });

    emailColSelect.addEventListener('change', () => {
      st.emailCol = emailColSelect.value;
      if (st.previewOpen) updatePreview(st);
    });

    ccColSelect.addEventListener('change', () => {
      st.ccCol = ccColSelect.value;
      if (st.previewOpen) updatePreview(st);
    });

    bccColSelect.addEventListener('change', () => {
      st.bccCol = bccColSelect.value;
      if (st.previewOpen) updatePreview(st);
    });

    restoreBtn.addEventListener('click', () => restoreTemplate(st));
    previewBtn.addEventListener('click', () => {
      st.expanded = true;
      st.previewOpen = !st.previewOpen;
      renderBar(st);
    });
    scheduleBtn.addEventListener('click', () => openScheduleModal(st));

    subjectInput.addEventListener('focus', () => {
      st.lastField = 'subject';
      focusPill.textContent = 'Insert → Subject';
    });

    const onBodyFocusOrMove = () => {
      st.lastField = 'body';
      focusPill.textContent = 'Insert → Body';
      saveBodySelection(bodyEl);
    };
    bodyEl.addEventListener('focus', onBodyFocusOrMove);
    bodyEl.addEventListener('keyup', onBodyFocusOrMove);
    bodyEl.addEventListener('mouseup', onBodyFocusOrMove);

    let previewDebounce = null;
    const schedulePreviewRefresh = () => {
      if (!st.previewOpen) return;
      clearTimeout(previewDebounce);
      previewDebounce = setTimeout(() => updatePreview(st), 180);
    };
    subjectInput.addEventListener('input', schedulePreviewRefresh);
    bodyEl.addEventListener('input', schedulePreviewRefresh);

    // Prevent clicks in the bar from collapsing Gmail compose or losing body focus unintentionally
    bar.addEventListener('mousedown', (e) => {
      if (e.target.closest('select, input')) return;
      e.stopPropagation();
    });

    if (target.wrapper && target.mount) {
      target.mount.appendChild(bar);
      target.parent.insertBefore(target.wrapper, target.before);
    } else {
      target.parent.insertBefore(bar, target.before);
    }

    dialogStateMap.set(dialog, st);
    mountedBars.add(st);

    // Apply bridge payload if opened from dashboard "Compose in Gmail" button
    if (store.pendingBridgePayload) {
      const p = store.pendingBridgePayload;
      store.pendingBridgePayload = null;
      applyBridgePayloadToDialog(st, p);
    }

    void syncAccountContextAndLoad(false);
    renderBar(st);
  }

  function applyBridgePayloadToDialog(st, payload) {
    st.expanded = true;
    if (payload.pipelineId) st.pipelineId = payload.pipelineId;
    if (payload.emailCol) st.emailCol = payload.emailCol;
    if (payload.ccCol !== undefined) st.ccCol = payload.ccCol || '';
    if (payload.bccCol !== undefined) st.bccCol = payload.bccCol || '';
    if (payload.ccExtra !== undefined) st.ccExtra = payload.ccExtra || '';
    if (payload.bccExtra !== undefined) st.bccExtra = payload.bccExtra || '';
    if (payload.subject && !st.subjectInput.value.trim()) {
      st.subjectInput.value = payload.subject;
      st.subjectInput.dispatchEvent(new Event('input', { bubbles: true }));
      st.subjectInput.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (payload.body && !(st.bodyEl.textContent || '').trim()) {
      if (payload.isHtml) {
        st.bodyEl.innerHTML = payload.body;
      } else {
        st.bodyEl.textContent = '';
        String(payload.body).split(/\r?\n/).forEach((line, i) => {
          if (i > 0) st.bodyEl.appendChild(document.createElement('br'));
          st.bodyEl.appendChild(document.createTextNode(line));
        });
      }
      st.bodyEl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    renderBar(st);
  }

  function refreshAllBars() {
    mountedBars.forEach((st) => {
      if (!document.body.contains(st.dialog)) {
        mountedBars.delete(st);
        return;
      }
      renderBar(st);
    });
  }

  function scanForComposeWindows() {
    const dialogs = document.querySelectorAll('div[role="dialog"], div.M9, div.nH.Hd');
    dialogs.forEach((d) => {
      if (d.closest('#ledgerops-overlay')) return;
      if (getComposeElements(d)) {
        mountIntoDialog(d);
      }
    });
    // Also clean up detached dialogs
    mountedBars.forEach((st) => {
      if (!document.body.contains(st.dialog)) {
        mountedBars.delete(st);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Event Listeners & Boot
  // ---------------------------------------------------------------------------

  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const node = sel.anchorNode;
    if (!node) return;
    mountedBars.forEach((st) => {
      if (st.bodyEl.contains(node)) {
        saveBodySelection(st.bodyEl);
      }
    });
  });

  window.addEventListener('ledgerops:account-context', () => {
    void syncAccountContextAndLoad(false);
  });

  window.addEventListener('ledgerops:open-compose', (e) => {
    const payload = (e && e.detail) || {};
    store.pendingBridgePayload = payload;
    store.defaultExpanded = true;

    // Try finding an already-open blank compose window or open a new Gmail Compose window
    const openComposeBtn =
      document.querySelector('div[role="button"][gh="cm"]') ||
      document.querySelector('div.T-I.T-I-KE.L3');

    if (openComposeBtn) {
      openComposeBtn.click();
    } else if (!window.location.hash.includes('compose=new')) {
      window.location.hash = `${window.location.hash.split('?')[0] || '#inbox'}?compose=new`;
    }

    // Poll briefly until Gmail creates the new dialog
    let tries = 0;
    const poll = setInterval(() => {
      tries += 1;
      scanForComposeWindows();
      if (!store.pendingBridgePayload || tries > 20) {
        clearInterval(poll);
      }
    }, 200);
  });

  // React instantly if accounts are added/updated inside the dashboard iframe
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[STORAGE_KEYS.ACCOUNTS]) {
        void syncAccountContextAndLoad(true);
      }
    });
  }

  let scanTimer = null;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanForComposeWindows();
    }, 150);
  }

  async function init() {
    await loadStorageAccounts();
    void syncAccountContextAndLoad(false);
    scanForComposeWindows();
    const obs = new MutationObserver(scheduleScan);
    obs.observe(document.body, { childList: true, subtree: true });
    setInterval(scanForComposeWindows, 2500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
