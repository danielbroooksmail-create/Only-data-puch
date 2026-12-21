const statusPill = document.getElementById('statusPill');
const accountBox = document.getElementById('accountBox');
const openInGmailBtn = document.getElementById('openInGmailBtn');
const openTabBtn = document.getElementById('openTabBtn');

let detectedEmail = '';
let isAmbiguous = false;
let activeTabId = null;

function setPill(label, isConnected) {
  statusPill.textContent = label;
  statusPill.classList.toggle('off', !isConnected);
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id ?? null;

  if (tab && tab.url && tab.url.startsWith('https://mail.google.com/')) {
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type: 'GET_DETECTED_GMAIL' });
      if (res) {
        detectedEmail = res.email || '';
        isAmbiguous = Boolean(res.ambiguous || !detectedEmail);
      }
    } catch {
      isAmbiguous = true;
    }

    const stored = await chrome.storage.local.get(['ledgeropsAccounts']);
    const accounts = stored.ledgeropsAccounts || {};

    if (!detectedEmail || isAmbiguous) {
      accountBox.textContent = 'Account uncertain — open dashboard to confirm account';
      setPill('Verify Account', false);
      return;
    }

    accountBox.textContent = detectedEmail;
    const saved = accounts[detectedEmail];
    if (!saved) {
      setPill('Setup Needed', false);
    } else if (saved.enabled === false) {
      setPill('Disabled', false);
    } else if (saved.lastError) {
      setPill('Error', false);
    } else if (saved.verifiedEmail && saved.verifiedEmail.toLowerCase() === detectedEmail.toLowerCase() && saved.lastChecked) {
      setPill('Connected', true);
    } else {
      setPill('Not verified', false);
    }
  } else {
    openInGmailBtn.disabled = true;
    openInGmailBtn.style.opacity = '0.5';
    setPill('Standalone', false);
    const stored = await chrome.storage.local.get(['ledgeropsAccounts']);
    const count = Object.keys(stored.ledgeropsAccounts || {}).length;
    accountBox.textContent = count > 0 ? `${count} Gmail account(s) configured` : 'No accounts configured yet';
  }
}

openInGmailBtn.addEventListener('click', async () => {
  if (!activeTabId) return;
  try {
    await chrome.tabs.sendMessage(activeTabId, { type: 'OPEN_LEDGEROPS_DRAWER' });
    window.close();
  } catch {
    openFullTab();
  }
});

function openFullTab() {
  const params = new URLSearchParams();
  if (detectedEmail) params.set('email', detectedEmail);
  if (isAmbiguous) params.set('ambiguous', '1');
  chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html?${params.toString()}`) });
  window.close();
}

openTabBtn.addEventListener('click', openFullTab);

init();
