import type {
  CanonicalColumnType,
  ColumnFormatConfig,
  ConditionalFormatRule,
  ConditionalFormatTone,
  PipelineColumn,
  PipelineRow,
  SheetColumnType,
} from '../types/management.ts';

export interface CanonicalColumnTypeMeta {
  id: CanonicalColumnType;
  label: string;
}

/**
 * Exactly the 12 essential column types supported by the Pipeline spreadsheet.
 */
export const CANONICAL_COLUMN_TYPES: readonly CanonicalColumnTypeMeta[] = [
  { id: 'text', label: 'Text' },
  { id: 'longText', label: 'Long text' },
  { id: 'number', label: 'Number' },
  { id: 'currency', label: 'Currency' },
  { id: 'percentage', label: 'Percentage' },
  { id: 'date', label: 'Date' },
  { id: 'datetime', label: 'Date and time' },
  { id: 'select', label: 'Single select' },
  { id: 'checkbox', label: 'Checkbox' },
  { id: 'email', label: 'Email' },
  { id: 'phone', label: 'Phone' },
  { id: 'url', label: 'URL' },
];

/**
 * Maps legacy persisted types (`stage`, `tag`, `contact`) to the canonical 12 types
 * without mutating stored data.
 */
export function normalizeColumnType(type: SheetColumnType): CanonicalColumnType {
  if (type === 'stage' || type === 'tag') return 'select';
  if (type === 'contact') return 'text';
  return type;
}

export function isCheckboxChecked(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes' || v === 'checked' || v === '✓';
}

export function parseStrictNumeric(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  const cleaned = trimmed
    .replace(/[$€£¥₹%,\s_]/g, '')
    .replace(/^\((.+)\)$/, '-$1');
  if (!cleaned || !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(cleaned)) {
    return Number.NaN;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : Number.NaN;
}

function parseIsoDateParts(
  raw: string
): { year: number; month: number; day: number; hour: number; minute: number; second: number; hasTime: boolean } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const hasTime = isoMatch[4] !== undefined;
    const hour = hasTime ? Number(isoMatch[4]) : 0;
    const minute = hasTime ? Number(isoMatch[5]) : 0;
    const second = isoMatch[6] !== undefined ? Number(isoMatch[6]) : 0;
    const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() !== month - 1 ||
      probe.getUTCDate() !== day
    ) {
      return null;
    }
    return { year, month, day, hour, minute, second, hasTime };
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  const dt = new Date(parsed);
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
    hour: dt.getUTCHours(),
    minute: dt.getUTCMinutes(),
    second: dt.getUTCSeconds(),
    hasTime: /:\d{2}/.test(trimmed),
  };
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDateByPattern(
  parts: { year: number; month: number; day: number },
  pattern: ColumnFormatConfig['datePattern'] = 'MMM D, YYYY'
): string {
  const y = String(parts.year).padStart(4, '0');
  const m = String(parts.month).padStart(2, '0');
  const d = String(parts.day).padStart(2, '0');
  switch (pattern) {
    case 'YYYY-MM-DD':
      return `${y}-${m}-${d}`;
    case 'MM/DD/YYYY':
      return `${m}/${d}/${y}`;
    case 'DD/MM/YYYY':
      return `${d}/${m}/${y}`;
    case 'MMM D, YYYY':
    default:
      return `${MONTH_SHORT[parts.month - 1]} ${parts.day}, ${y}`;
  }
}

const CURRENCY_FORMATTER_CACHE = new Map<string, Intl.NumberFormat>();
const NUMBER_FORMATTER_CACHE = new Map<string, Intl.NumberFormat>();

function getCurrencyFormatter(code: string, decimals: number, useGrouping: boolean): Intl.NumberFormat {
  const key = `${code}|${decimals}|${useGrouping}`;
  let fmt = CURRENCY_FORMATTER_CACHE.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping,
    });
    CURRENCY_FORMATTER_CACHE.set(key, fmt);
  }
  return fmt;
}

function getNumberFormatter(decimals: number | undefined, useGrouping: boolean): Intl.NumberFormat {
  const key = `${decimals ?? 'auto'}|${useGrouping}`;
  let fmt = NUMBER_FORMATTER_CACHE.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-US', {
      ...(decimals !== undefined
        ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals }
        : { maximumFractionDigits: 4 }),
      useGrouping,
    });
    NUMBER_FORMATTER_CACHE.set(key, fmt);
  }
  return fmt;
}

/**
 * Formats a raw cell value consistently using the canonical column type and optional
 * per-column formatting config (`currencyCode`, `decimals`, `thousandsSeparator`, `datePattern`, `includeSeconds`).
 * Unparseable values are preserved unchanged so user data is never hidden or lost.
 */
export function formatColumnCellValue(
  value: string,
  typeOrCol: SheetColumnType | PipelineColumn
): string {
  if (!value) return '';
  const trimmed = value.trim();
  if (!trimmed) return '';

  const rawType = typeof typeOrCol === 'string' ? typeOrCol : typeOrCol.type;
  const colType = normalizeColumnType(rawType);
  const format = typeof typeOrCol === 'string' ? undefined : typeOrCol.format;

  if (colType === 'checkbox') {
    return isCheckboxChecked(trimmed) ? '✓' : '';
  }

  if (colType === 'currency') {
    const num = parseStrictNumeric(trimmed);
    if (Number.isFinite(num)) {
      const code = format?.currencyCode ?? 'USD';
      const defaultDecimals = code === 'JPY' ? 0 : Math.abs(num % 1) > 1e-9 ? 2 : 0;
      const decimals = format?.decimals !== undefined ? format.decimals : defaultDecimals;
      const useGrouping = format?.thousandsSeparator ?? true;
      return getCurrencyFormatter(code, Math.max(0, Math.min(4, decimals)), useGrouping).format(num);
    }
    return value;
  }

  if (colType === 'percentage') {
    const num = parseStrictNumeric(trimmed);
    if (Number.isFinite(num)) {
      const decimals = format?.decimals !== undefined ? format.decimals : 1;
      const fmt = getNumberFormatter(Math.max(0, Math.min(4, decimals)), false);
      return `${fmt.format(num)}%`;
    }
    return value;
  }

  if (colType === 'number') {
    const num = parseStrictNumeric(trimmed);
    if (Number.isFinite(num)) {
      const useGrouping = format?.thousandsSeparator ?? true;
      const decimals = format?.decimals;
      return getNumberFormatter(
        decimals !== undefined ? Math.max(0, Math.min(4, decimals)) : undefined,
        useGrouping
      ).format(num);
    }
    return value;
  }

  if (colType === 'date') {
    const parts = parseIsoDateParts(trimmed);
    if (parts) {
      return formatDateByPattern(parts, format?.datePattern);
    }
    return value;
  }

  if (colType === 'datetime') {
    const parts = parseIsoDateParts(trimmed);
    if (parts) {
      const dateStr = formatDateByPattern(parts, format?.datePattern);
      const hh = String(parts.hour).padStart(2, '0');
      const mm = String(parts.minute).padStart(2, '0');
      const ss = String(parts.second).padStart(2, '0');
      const timeStr = format?.includeSeconds ? `${hh}:${mm}:${ss}` : `${hh}:${mm}`;
      return `${dateStr} ${timeStr}`;
    }
    return value;
  }

  return value;
}

export interface TypeConversionAssessment {
  fromType: CanonicalColumnType;
  toType: CanonicalColumnType;
  totalNonEmpty: number;
  incompatibleCount: number;
  sampleIncompatible: string[];
}

/**
 * Checks whether changing a column's data type could leave existing cell values incompatible
 * with the target type. Values are always preserved regardless of outcome.
 */
export function assessColumnTypeConversion(
  rows: readonly PipelineRow[],
  colId: string,
  fromType: SheetColumnType,
  toType: SheetColumnType,
  targetOptions?: readonly string[]
): TypeConversionAssessment {
  const from = normalizeColumnType(fromType);
  const to = normalizeColumnType(toType);
  let totalNonEmpty = 0;
  let incompatibleCount = 0;
  const sampleIncompatible: string[] = [];

  if (from === to) {
    return { fromType: from, toType: to, totalNonEmpty: 0, incompatibleCount: 0, sampleIncompatible: [] };
  }

  const alwaysAcceptsString =
    to === 'text' || to === 'longText' || to === 'email' || to === 'phone' || to === 'url';

  const optionSet =
    to === 'select' && targetOptions && targetOptions.length > 0
      ? new Set(targetOptions.map((o) => o.trim().toLowerCase()))
      : null;

  for (let i = 0; i < rows.length; i += 1) {
    const raw = rows[i].cells[colId] ?? '';
    const trimmed = raw.trim();
    if (!trimmed) continue;
    totalNonEmpty += 1;
    if (alwaysAcceptsString) continue;

    let compatible = true;
    if (to === 'number' || to === 'currency' || to === 'percentage') {
      compatible = Number.isFinite(parseStrictNumeric(trimmed));
    } else if (to === 'date' || to === 'datetime') {
      compatible = parseIsoDateParts(trimmed) !== null;
    } else if (to === 'checkbox') {
      const lower = trimmed.toLowerCase();
      compatible = ['true', 'false', '1', '0', 'yes', 'no', 'checked', 'unchecked', '✓'].includes(lower);
    } else if (to === 'select' && optionSet) {
      compatible = optionSet.has(trimmed.toLowerCase());
    }

    if (!compatible) {
      incompatibleCount += 1;
      if (sampleIncompatible.length < 3) {
        sampleIncompatible.push(trimmed);
      }
    }
  }

  return {
    fromType: from,
    toType: to,
    totalNonEmpty,
    incompatibleCount,
    sampleIncompatible,
  };
}

export interface CellValidationResult {
  valid: boolean;
  message?: string;
}

/**
 * Evaluates configured data validation rules on a cell value.
 * Email and Phone remain ordinary data types with no forced verification flow.
 */
export function validateCellValue(
  raw: string,
  col: PipelineColumn
): CellValidationResult {
  const rule = col.validation;
  const trimmed = (raw ?? '').trim();
  const colType = normalizeColumnType(col.type);

  if (rule?.required && trimmed === '') {
    return { valid: false, message: rule.message || `${col.label} is required.` };
  }
  if (trimmed === '') {
    return { valid: true };
  }

  if (rule?.minLength !== undefined && trimmed.length < rule.minLength) {
    return {
      valid: false,
      message: rule.message || `${col.label} must be at least ${rule.minLength} characters.`,
    };
  }
  if (rule?.maxLength !== undefined && trimmed.length > rule.maxLength) {
    return {
      valid: false,
      message: rule.message || `${col.label} must be at most ${rule.maxLength} characters.`,
    };
  }

  if (
    (colType === 'number' || colType === 'currency' || colType === 'percentage') &&
    (rule?.min !== undefined || rule?.max !== undefined)
  ) {
    const num = parseStrictNumeric(trimmed);
    if (!Number.isFinite(num)) {
      return { valid: false, message: rule.message || `${col.label} must be a valid number.` };
    }
    if (rule.min !== undefined && num < rule.min) {
      return { valid: false, message: rule.message || `${col.label} must be ≥ ${rule.min}.` };
    }
    if (rule.max !== undefined && num > rule.max) {
      return { valid: false, message: rule.message || `${col.label} must be ≤ ${rule.max}.` };
    }
  }

  if (rule?.pattern) {
    try {
      const re = new RegExp(rule.pattern);
      if (!re.test(trimmed)) {
        return {
          valid: false,
          message: rule.message || `${col.label} does not match the required pattern.`,
        };
      }
    } catch {
      // Ignore malformed regex entered by user without breaking grid editing.
    }
  }

  return { valid: true };
}

/**
 * Evaluates conditional formatting rules for a single cell and returns the first matching tone.
 */
export function evaluateConditionalFormat(
  rawValue: string,
  col: PipelineColumn,
  rules: readonly ConditionalFormatRule[] | undefined
): ConditionalFormatTone | null {
  if (!rules || rules.length === 0) return null;
  const colType = normalizeColumnType(col.type);
  const trimmed = (rawValue ?? '').trim();
  const lowerVal = trimmed.toLowerCase();

  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i];
    if (rule.colId !== col.id) continue;
    const ruleVal = (rule.value ?? '').trim();
    const ruleLower = ruleVal.toLowerCase();

    switch (rule.operator) {
      case 'empty':
        if (trimmed === '') return rule.tone;
        break;
      case 'notEmpty':
        if (trimmed !== '') return rule.tone;
        break;
      case 'equals':
        if (lowerVal === ruleLower) return rule.tone;
        break;
      case 'notEquals':
        if (lowerVal !== ruleLower) return rule.tone;
        break;
      case 'contains':
        if (ruleLower && lowerVal.includes(ruleLower)) return rule.tone;
        break;
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte': {
        if (colType === 'date' || colType === 'datetime') {
          const a = Date.parse(trimmed);
          const b = Date.parse(ruleVal);
          if (Number.isFinite(a) && Number.isFinite(b)) {
            if (rule.operator === 'gt' && a > b) return rule.tone;
            if (rule.operator === 'gte' && a >= b) return rule.tone;
            if (rule.operator === 'lt' && a < b) return rule.tone;
            if (rule.operator === 'lte' && a <= b) return rule.tone;
          }
        } else {
          const a = parseStrictNumeric(trimmed);
          const b = parseStrictNumeric(ruleVal);
          if (Number.isFinite(a) && Number.isFinite(b)) {
            if (rule.operator === 'gt' && a > b) return rule.tone;
            if (rule.operator === 'gte' && a >= b) return rule.tone;
            if (rule.operator === 'lt' && a < b) return rule.tone;
            if (rule.operator === 'lte' && a <= b) return rule.tone;
          }
        }
        break;
      }
      default:
        break;
    }
  }

  return null;
}

export interface EmailDuplicateGroup {
  normalizedEmail: string;
  entries: Array<{ rowId: string; rowIndex: number; rawEmail: string }>;
}

export interface EmailDuplicateReport {
  emailColId: string;
  groups: EmailDuplicateGroup[];
  totalDuplicateRows: number;
  extraRowsCount: number;
}

/**
 * Detects duplicate records strictly by the Email column alone:
 * - Case-insensitive comparison
 * - Ignores leading/trailing whitespace
 * - Skips empty cells
 * - Never combines company name, phone number, or other fields
 */
export function findEmailDuplicates(
  rows: readonly PipelineRow[],
  emailColId: string
): EmailDuplicateReport {
  const buckets = new Map<string, Array<{ rowId: string; rowIndex: number; rawEmail: string }>>();
  for (let i = 0; i < rows.length; i += 1) {
    const rawEmail = rows[i].cells[emailColId] ?? '';
    const normalized = rawEmail.trim().toLowerCase();
    if (!normalized) continue;
    let bucket = buckets.get(normalized);
    if (!bucket) {
      bucket = [];
      buckets.set(normalized, bucket);
    }
    bucket.push({ rowId: rows[i].id, rowIndex: i, rawEmail });
  }

  const groups: EmailDuplicateGroup[] = [];
  let totalDuplicateRows = 0;
  let extraRowsCount = 0;

  for (const [normalizedEmail, entries] of buckets.entries()) {
    if (entries.length > 1) {
      groups.push({ normalizedEmail, entries });
      totalDuplicateRows += entries.length;
      extraRowsCount += entries.length - 1;
    }
  }

  groups.sort((a, b) => b.entries.length - a.entries.length || a.normalizedEmail.localeCompare(b.normalizedEmail));

  return {
    emailColId,
    groups,
    totalDuplicateRows,
    extraRowsCount,
  };
}

export interface MultiSortRule {
  colId: string;
  direction: 'asc' | 'desc';
}

/**
 * Performs a stable multi-column sort across all rows in memory.
 * Empty/invalid values are always sorted to the end consistently across types.
 */
export function multiColumnSortRows(
  rows: readonly PipelineRow[],
  columns: readonly PipelineColumn[],
  sortRules: readonly MultiSortRule[]
): PipelineRow[] {
  const activeRules = sortRules.filter((r) => Boolean(r.colId));
  if (activeRules.length === 0 || rows.length <= 1) return [...rows];

  const colMap = new Map<string, PipelineColumn>();
  for (const col of columns) colMap.set(col.id, col);

  const meta = activeRules
    .map((rule) => {
      const col = colMap.get(rule.colId);
      if (!col) return null;
      return {
        colId: rule.colId,
        type: normalizeColumnType(col.type),
        dir: rule.direction === 'desc' ? -1 : 1,
      };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);

  if (meta.length === 0) return [...rows];

  const indexed = rows.map((row, idx) => ({ row, idx }));
  indexed.sort((a, b) => {
    for (let i = 0; i < meta.length; i += 1) {
      const m = meta[i];
      const ra = a.row.cells[m.colId] ?? '';
      const rb = b.row.cells[m.colId] ?? '';

      if (m.type === 'number' || m.type === 'currency' || m.type === 'percentage') {
        const na = parseStrictNumeric(ra);
        const nb = parseStrictNumeric(rb);
        const aInvalid = Number.isNaN(na);
        const bInvalid = Number.isNaN(nb);
        if (aInvalid && bInvalid) continue;
        if (aInvalid) return 1;
        if (bInvalid) return -1;
        if (na !== nb) return (na - nb) * m.dir;
      } else if (m.type === 'date' || m.type === 'datetime') {
        const da = Date.parse(ra.trim());
        const db = Date.parse(rb.trim());
        const aInvalid = !Number.isFinite(da);
        const bInvalid = !Number.isFinite(db);
        if (aInvalid && bInvalid) continue;
        if (aInvalid) return 1;
        if (bInvalid) return -1;
        if (da !== db) return (da - db) * m.dir;
      } else if (m.type === 'checkbox') {
        const ca = isCheckboxChecked(ra) ? 1 : 0;
        const cb = isCheckboxChecked(rb) ? 1 : 0;
        if (ca !== cb) return (ca - cb) * m.dir;
      } else {
        const sa = ra.trim().toLowerCase();
        const sb = rb.trim().toLowerCase();
        const aEmpty = sa === '';
        const bEmpty = sb === '';
        if (aEmpty && bEmpty) continue;
        if (aEmpty) return 1;
        if (bEmpty) return -1;
        if (sa < sb) return -1 * m.dir;
        if (sa > sb) return 1 * m.dir;
      }
    }
    return a.idx - b.idx;
  });

  return indexed.map((item) => item.row);
}

/**
 * Picks the best default Email column for duplicate detection.
 */
export function findBestEmailColumnId(columns: readonly PipelineColumn[]): string | null {
  const byType = columns.find((c) => normalizeColumnType(c.type) === 'email');
  if (byType) return byType.id;
  const byLabel = columns.find((c) => /\bemail\b/i.test(c.label) || /\bemail\b/i.test(c.id));
  if (byLabel) return byLabel.id;
  return null;
}
