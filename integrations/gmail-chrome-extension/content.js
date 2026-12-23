/**
 * Content script injected into Gmail (mail.google.com) — v2.1
 * Uses authoritative Google Account context selectors only (never guesses from email subjects
 * or inbox rows). Flags ambiguous sessions explicitly and pushes live account-switch events
 * to the open dashboard iframe with strict origin verification.
 */

(function () {
  if (window.__LEDGEROPS_GMAIL_MOUNTED__) return;
  window.__LEDGEROPS_GMAIL_MOUNTED__ = true;

  const EMAIL_REGEX = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;
  const EXT_ORIGIN = new URL(chrome.runtime.getURL('dashboard.html')).origin;

  let currentEmail = '';
  let lastAmbiguous = false;
  let lastAccountIndex = '';
  let drawerOpen = false;
  let iframeEl = null;
  let overlayEl = null;
  let fabEl = null;

  function extractUniqueEmails(raw) {
    const matches = String(raw || '').match(EMAIL_REGEX) || [];
    const seen = new Set();
    const out = [];
    for (const m of matches) {
      const clean = m.toLowerCase();
      if (!seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  }

  /**
   * Authoritative active Gmail detection.
   * Never scans document.title, generic .gb_d, or meta tags where sender/subject addresses can leak.
   * Returns { email, ambiguous, source, candidates }.
   */
  function detectGmailAccountContext() {
    const found = new Set();
    let source = 'none';

    // 1. Primary authoritative control: Google Account button/avatar aria-label
    const primarySelectors = [
      'a[aria-label^="Google Account:"]',
      'button[aria-label^="Google Account:"]',
      'a[aria-label*="Google Account ("][aria-label*="@"]',
      'button[aria-label*="Google Account ("][aria-label*="@"]',
      'header a[aria-label*="Google Account"]',
      'header button[aria-label*="Google Account"]',
    ];
    for (const sel of primarySelectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const emails = extractUniqueEmails(el.getAttribute('aria-label') || '');
        if (emails.length > 0) {
          emails.forEach((em) => found.add(em));
          source = 'google_account_button';
        }
      }
      if (found.size > 0) break;
    }

    // 2. Secondary authoritative control: signed-in Google Account chooser URL inside header only
    if (found.size === 0) {
      const headerAcct = document.querySelectorAll('header [data-email], header [data-hovercard-id*="@"], #gb [data-email]');
      for (const el of headerAcct) {
        const raw = el.getAttribute('data-email') || el.getAttribute('data-hovercard-id') || '';
        const emails = extractUniqueEmails(raw);
        if (emails.length > 0) {
          emails.forEach((em) => found.add(em));
          source = 'header_account_attr';
        }
      }
    }

    const candidates = Array.from(found);
    if (candidates.length === 1) {
      return { email: candidates[0], ambiguous: false, source, candidates };
    }
    if (candidates.length > 1) {
      // Never silently guess between multiple detected account addresses
      return { email: '', ambiguous: true, source, candidates };
    }
    return { email: '', ambiguous: true, source: 'not_found', candidates: [] };
  }

  function getAccountIndexFromUrl() {
    const m = window.location.pathname.match(/\/mail\/u\/(\d+)/);
    return m ? m[1] : '0';
  }

  function buildDashboardUrl(email, ambiguous) {
    const params = new URLSearchParams();
    if (email) params.set('email', email);
    if (ambiguous) params.set('ambiguous', '1');
    params.set('u', getAccountIndexFromUrl());
    params.set('embedded', '1');
    return chrome.runtime.getURL(`dashboard.html?${params.toString()}`);
  }

  function injectStyles() {
    if (document.getElementById('ledgerops-gmail-styles')) return;
    const style = document.createElement('style');
    style.id = 'ledgerops-gmail-styles';
    style.textContent = `
      #ledgerops-fab {
        position: fixed;
        right: 18px;
        bottom: 18px;
        z-index: 2147483000;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        height: 44px;
        padding: 0 16px;
        border: 1px solid rgba(255,255,255,0.16);
        border-radius: 12px;
        background: #0f172a;
        color: #ffffff;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        font-weight: 600;
        box-shadow: 0 12px 30px rgba(15, 23, 42, 0.28);
        cursor: pointer;
        transition: transform 160ms ease, background-color 160ms ease, box-shadow 160ms ease;
      }
      #ledgerops-fab:hover {
        background: #2563eb;
        transform: translateY(-2px);
        box-shadow: 0 16px 36px rgba(37, 99, 235, 0.32);
      }
      #ledgerops-fab .lo-dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: #22c55e;
        box-shadow: 0 0 0 3px rgba(34,197,94,0.22);
      }
      #ledgerops-overlay {
        position: fixed;
        inset: 0;
        z-index: 2147483001;
        background: rgba(15, 23, 42, 0.42);
        backdrop-filter: blur(2px);
        display: none;
        align-items: stretch;
        justify-content: flex-end;
      }
      #ledgerops-overlay.open {
        display: flex;
      }
      #ledgerops-drawer {
        width: min(1440px, 95vw);
        height: 100vh;
        height: 100dvh;
        background: #f8fafc;
        box-shadow: -16px 0 48px rgba(15, 23, 42, 0.32);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      #ledgerops-drawer-iframe {
        width: 100%;
        height: 100%;
        border: 0;
        background: #f8fafc;
      }
      @media (max-width: 768px) {
        #ledgerops-drawer {
          width: 100vw;
        }
        #ledgerops-fab {
          right: 12px;
          bottom: 12px;
          height: 40px;
          padding: 0 12px;
          font-size: 12px;
        }
      }
    `;
    document.head.appendChild(style);
  }

  function ensureUi() {
    injectStyles();

    if (!fabEl) {
      fabEl = document.createElement('button');
      fabEl.id = 'ledgerops-fab';
      fabEl.type = 'button';
      fabEl.title = 'Open LedgerOps Pipeline Dashboard';
      const dot = document.createElement('span');
      dot.className = 'lo-dot';
      const label = document.createElement('span');
      label.textContent = 'LedgerOps';
      fabEl.appendChild(dot);
      fabEl.appendChild(label);
      fabEl.addEventListener('click', toggleDrawer);
      document.body.appendChild(fabEl);
    }

    if (!overlayEl) {
      overlayEl = document.createElement('div');
      overlayEl.id = 'ledgerops-overlay';
      overlayEl.addEventListener('click', (e) => {
        if (e.target === overlayEl) closeDrawer();
      });

      const drawer = document.createElement('div');
      drawer.id = 'ledgerops-drawer';

      iframeEl = document.createElement('iframe');
      iframeEl.id = 'ledgerops-drawer-iframe';
      iframeEl.title = 'LedgerOps Gmail Dashboard';
      drawer.appendChild(iframeEl);
      overlayEl.appendChild(drawer);
      document.body.appendChild(overlayEl);
    }
  }

  function notifyIframeContext(ctx, accountIndex) {
    if (!iframeEl || !iframeEl.contentWindow) return;
    iframeEl.contentWindow.postMessage(
      {
        type: 'LEDGEROPS_ACCOUNT_CONTEXT',
        email: ctx.email,
        ambiguous: ctx.ambiguous,
        candidates: ctx.candidates,
        accountIndex,
      },
      EXT_ORIGIN
    );
  }

  function publishAccountContext(ctx, acctIdx) {
    window.__LEDGEROPS_ACCOUNT_CTX__ = {
      email: ctx.email,
      ambiguous: ctx.ambiguous,
      candidates: ctx.candidates,
      source: ctx.source,
      accountIndex: acctIdx,
    };
    window.dispatchEvent(
      new CustomEvent('ledgerops:account-context', {
        detail: window.__LEDGEROPS_ACCOUNT_CTX__,
      })
    );
  }

  function openDrawer(targetView) {
    ensureUi();
    const ctx = detectGmailAccountContext();
    const acctIdx = getAccountIndexFromUrl();
    currentEmail = ctx.email;
    lastAmbiguous = ctx.ambiguous;
    lastAccountIndex = acctIdx;
    publishAccountContext(ctx, acctIdx);
    const targetSrc = buildDashboardUrl(ctx.email, ctx.ambiguous);
    if (!iframeEl.src || iframeEl.dataset.email !== ctx.email || iframeEl.dataset.u !== acctIdx) {
      iframeEl.dataset.email = ctx.email;
      iframeEl.dataset.u = acctIdx;
      iframeEl.dataset.pendingView = targetView || '';
      iframeEl.src = targetView ? `${targetSrc}&view=${encodeURIComponent(targetView)}` : targetSrc;
    } else {
      notifyIframeContext(ctx, acctIdx);
      if (targetView && iframeEl.contentWindow) {
        iframeEl.contentWindow.postMessage(
          { type: 'LEDGEROPS_SWITCH_VIEW', view: targetView },
          EXT_ORIGIN
        );
      }
    }
    overlayEl.classList.add('open');
    drawerOpen = true;
    document.body.style.overflow = 'hidden';
  }

  function closeDrawer() {
    if (!overlayEl) return;
    overlayEl.classList.remove('open');
    drawerOpen = false;
    document.body.style.overflow = '';
  }

  function toggleDrawer() {
    if (drawerOpen) closeDrawer();
    else openDrawer();
  }

  window.addEventListener('ledgerops:open-dashboard', (event) => {
    const view = event && event.detail && event.detail.view ? String(event.detail.view) : 'overview';
    openDrawer(view);
  });

  window.addEventListener('message', (event) => {
    if (event.origin !== EXT_ORIGIN) return;
    if (event.data && event.data.type === 'LEDGEROPS_CLOSE_DRAWER') {
      closeDrawer();
      return;
    }
    if (event.data && event.data.type === 'LEDGEROPS_COMPOSE_IN_GMAIL') {
      closeDrawer();
      window.dispatchEvent(
        new CustomEvent('ledgerops:open-compose', {
          detail: event.data.payload || {},
        })
      );
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'OPEN_LEDGEROPS_DRAWER') {
      openDrawer();
      sendResponse({ ok: true, email: currentEmail, ambiguous: lastAmbiguous });
      return false;
    }
    if (msg && msg.type === 'GET_DETECTED_GMAIL') {
      const ctx = detectGmailAccountContext();
      const acctIdx = getAccountIndexFromUrl();
      currentEmail = ctx.email;
      lastAmbiguous = ctx.ambiguous;
      lastAccountIndex = acctIdx;
      publishAccountContext(ctx, acctIdx);
      sendResponse({
        email: ctx.email,
        ambiguous: ctx.ambiguous,
        candidates: ctx.candidates,
        source: ctx.source,
        accountIndex: acctIdx,
      });
      return false;
    }
    return false;
  });

  document.addEventListener('keydown', (e) => {
    if (e.altKey && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      toggleDrawer();
    } else if (e.key === 'Escape' && drawerOpen) {
      closeDrawer();
    }
  });

  function syncDetectedEmail() {
    const ctx = detectGmailAccountContext();
    const acctIdx = getAccountIndexFromUrl();
    const changed =
      ctx.email !== currentEmail ||
      ctx.ambiguous !== lastAmbiguous ||
      acctIdx !== lastAccountIndex ||
      !window.__LEDGEROPS_ACCOUNT_CTX__;

    if (changed) {
      currentEmail = ctx.email;
      lastAmbiguous = ctx.ambiguous;
      lastAccountIndex = acctIdx;
      publishAccountContext(ctx, acctIdx);
      if (fabEl) {
        fabEl.title = ctx.email
          ? `Open LedgerOps Dashboard (${ctx.email})`
          : 'Open LedgerOps Dashboard (select account)';
      }
      if (iframeEl && iframeEl.src) {
        iframeEl.dataset.email = ctx.email;
        iframeEl.dataset.u = acctIdx;
        notifyIframeContext(ctx, acctIdx);
      }
    }
  }

  function init() {
    ensureUi();
    syncDetectedEmail();
    setTimeout(syncDetectedEmail, 1800);
    setTimeout(syncDetectedEmail, 4500);
    // Watch Gmail header account button mutations and SPA navigation changes
    const obs = new MutationObserver(syncDetectedEmail);
    const header = document.querySelector('header') || document.body;
    obs.observe(header, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'data-email'] });
    window.addEventListener('hashchange', syncDetectedEmail);
    window.addEventListener('popstate', syncDetectedEmail);
    setInterval(syncDetectedEmail, 5000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
