import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CANONICAL_COLUMN_TYPES,
  assessColumnTypeConversion,
  evaluateConditionalFormat,
  findBestEmailColumnId,
  findEmailDuplicates,
  formatColumnCellValue,
  isCheckboxChecked,
  multiColumnSortRows,
  normalizeColumnType,
  validateCellValue,
} from '../src/pipeline/columnEngine.ts';
import type { PipelineColumn, PipelineRow } from '../src/types/management.ts';

test('CANONICAL_COLUMN_TYPES exposes exactly the 12 essential column types', () => {
  const ids = CANONICAL_COLUMN_TYPES.map((t) => t.id);
  assert.deepEqual(ids, [
    'text',
    'longText',
    'number',
    'currency',
    'percentage',
    'date',
    'datetime',
    'select',
    'checkbox',
    'email',
    'phone',
    'url',
  ]);
  assert.equal(ids.length, 12);
});

test('normalizeColumnType maps legacy types without mutating persisted data', () => {
  assert.equal(normalizeColumnType('stage'), 'select');
  assert.equal(normalizeColumnType('tag'), 'select');
  assert.equal(normalizeColumnType('contact'), 'text');
  assert.equal(normalizeColumnType('percentage'), 'percentage');
  assert.equal(normalizeColumnType('datetime'), 'datetime');
  assert.equal(normalizeColumnType('checkbox'), 'checkbox');
});

test('formatColumnCellValue respects currency, number, percentage, date, datetime, and checkbox formats', () => {
  assert.equal(
    formatColumnCellValue('12500.5', {
      id: 'amt',
      label: 'Amount',
      type: 'currency',
      format: { currencyCode: 'EUR', decimals: 2, thousandsSeparator: true },
    }),
    '€12,500.50'
  );
  assert.equal(
    formatColumnCellValue('1000', {
      id: 'qty',
      label: 'Qty',
      type: 'number',
      format: { decimals: 1, thousandsSeparator: false },
    }),
    '1000.0'
  );
  assert.equal(
    formatColumnCellValue('12.34', {
      id: 'rate',
      label: 'Rate',
      type: 'percentage',
      format: { decimals: 1 },
    }),
    '12.3%'
  );
  assert.equal(
    formatColumnCellValue('2026-03-09', {
      id: 'd',
      label: 'Date',
      type: 'date',
      format: { datePattern: 'DD/MM/YYYY' },
    }),
    '09/03/2026'
  );
  assert.equal(
    formatColumnCellValue('2026-03-09T14:05:30', {
      id: 'dt',
      label: 'Timestamp',
      type: 'datetime',
      format: { datePattern: 'YYYY-MM-DD', includeSeconds: true },
    }),
    '2026-03-09 14:05:30'
  );
  assert.equal(formatColumnCellValue('true', 'checkbox'), '✓');
  assert.equal(formatColumnCellValue('', 'checkbox'), '');
  assert.equal(isCheckboxChecked('yes'), true);
  assert.equal(isCheckboxChecked('false'), false);
  // Preserves unparseable values unchanged
  assert.equal(formatColumnCellValue('TBD', 'currency'), 'TBD');
});

test('assessColumnTypeConversion detects incompatible values while keeping strings compatible', () => {
  const rows: PipelineRow[] = [
    { id: 'r1', cells: { c1: '100' } },
    { id: 'r2', cells: { c1: 'not-a-number' } },
    { id: 'r3', cells: { c1: '$250.50' } },
    { id: 'r4', cells: { c1: '' } },
  ];
  const numericCheck = assessColumnTypeConversion(rows, 'c1', 'text', 'number');
  assert.equal(numericCheck.totalNonEmpty, 3);
  assert.equal(numericCheck.incompatibleCount, 1);
  assert.deepEqual(numericCheck.sampleIncompatible, ['not-a-number']);

  const toEmailCheck = assessColumnTypeConversion(rows, 'c1', 'text', 'email');
  assert.equal(toEmailCheck.incompatibleCount, 0);
});

test('validateCellValue enforces rules without forced email or phone verification', () => {
  const emailCol: PipelineColumn = { id: 'e', label: 'Email', type: 'email' };
  assert.equal(validateCellValue('plain-text-email', emailCol).valid, true);

  const phoneCol: PipelineColumn = { id: 'p', label: 'Phone', type: 'phone' };
  assert.equal(validateCellValue('ext 42', phoneCol).valid, true);

  const numCol: PipelineColumn = {
    id: 'n',
    label: 'Discount',
    type: 'percentage',
    validation: { required: true, min: 0, max: 100 },
  };
  assert.equal(validateCellValue('', numCol).valid, false);
  assert.equal(validateCellValue('120%', numCol).valid, false);
  assert.equal(validateCellValue('25%', numCol).valid, true);
});

test('evaluateConditionalFormat returns first matching rule tone', () => {
  const col: PipelineColumn = { id: 'amt', label: 'Amount', type: 'currency' };
  const rules = [
    { id: '1', colId: 'amt', operator: 'gte' as const, value: '1000', tone: 'emerald' as const },
    { id: '2', colId: 'amt', operator: 'lt' as const, value: '1000', tone: 'amber' as const },
  ];
  assert.equal(evaluateConditionalFormat('$1,500', col, rules), 'emerald');
  assert.equal(evaluateConditionalFormat('200', col, rules), 'amber');
});

test('findEmailDuplicates matches strictly on Email alone (case-insensitive, trimmed)', () => {
  const rows: PipelineRow[] = [
    { id: 'r1', cells: { email: '  Alice@Example.com ', company: 'Acme', phone: '111' } },
    { id: 'r2', cells: { email: 'alice@example.com', company: 'Beta Corp', phone: '222' } },
    // Same company and phone, different email -> MUST NOT be treated as duplicate
    { id: 'r3', cells: { email: 'bob@example.com', company: 'Acme', phone: '111' } },
    { id: 'r4', cells: { email: '   ', company: 'Acme', phone: '111' } },
    { id: 'r5', cells: { email: '', company: 'Acme', phone: '111' } },
  ];
  const report = findEmailDuplicates(rows, 'email');
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].normalizedEmail, 'alice@example.com');
  assert.deepEqual(
    report.groups[0].entries.map((e) => e.rowId),
    ['r1', 'r2']
  );
  assert.equal(report.totalDuplicateRows, 2);
  assert.equal(report.extraRowsCount, 1);

  assert.equal(
    findBestEmailColumnId([
      { id: 'name', label: 'Name', type: 'text' },
      { id: 'mail', label: 'Work Email', type: 'email' },
    ]),
    'mail'
  );
});

test('multiColumnSortRows performs stable multi-level sorting across types', () => {
  const cols: PipelineColumn[] = [
    { id: 'stage', label: 'Stage', type: 'select' },
    { id: 'rate', label: 'Rate', type: 'percentage' },
  ];
  const rows: PipelineRow[] = [
    { id: 'r1', cells: { stage: 'B', rate: '10%' } },
    { id: 'r2', cells: { stage: 'A', rate: '30%' } },
    { id: 'r3', cells: { stage: 'A', rate: '5%' } },
    { id: 'r4', cells: { stage: '', rate: '99%' } },
  ];
  const sorted = multiColumnSortRows(rows, cols, [
    { colId: 'stage', direction: 'asc' },
    { colId: 'rate', direction: 'desc' },
  ]);
  assert.deepEqual(
    sorted.map((r) => r.id),
    ['r2', 'r3', 'r1', 'r4']
  );
});
