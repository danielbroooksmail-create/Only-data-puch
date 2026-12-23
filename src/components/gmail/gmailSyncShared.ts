export type GmailAccountStatus =
  | 'Connected'
  | 'Not verified'
  | 'Verification pending'
  | 'Authentication failed'
  | 'Network error'
  | 'Deployment error'
  | 'Disabled';

export interface GmailAccountPublic {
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

export interface DirectoryUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

export interface LegacySavedTarget {
  id?: string;
  email: string;
  url: string;
  token: string;
  group?: string;
}

export interface BatchPushResult {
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

export interface PullResultRow {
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

export const LEGACY_STORAGE_KEY = 'ledgerops-gmail-sync-targets';
const APPS_SCRIPT_URL_RE =
  /^https:\/\/script\.google\.com(?:\/a\/macros\/[A-Za-z0-9.-]+)?\/macros\/s\/[A-Za-z0-9_-]{10,}\/exec$/;

export function loadLegacyTargets(): LegacySavedTarget[] {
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

export function clearLegacyTargets(): void {
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

export function validateAppsScriptUrlClient(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Web App URL is required.';
  if (!APPS_SCRIPT_URL_RE.test(trimmed)) {
    return 'URL must match https://script.google.com/macros/s/<deploymentId>/exec (no query string or editor URL).';
  }
  return null;
}

export function parseCsvLines(text: string): string[][] {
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

export function toCsvCell(val: string): string {
  const safe = /^[\s\u00A0]*[=+\-@\t\r]/.test(val) ? `'${val}` : val;
  if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

export function generateStrongSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadText(filename: string, content: string, mime: string): void {
  downloadBlob(filename, new Blob([content], { type: mime }));
}

export async function runPool<T>(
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

export function statusBadgeClasses(status: GmailAccountStatus): string {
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

export function resultBadgeClasses(status: string): string {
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
