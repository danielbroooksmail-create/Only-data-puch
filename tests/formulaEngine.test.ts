import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildAndEvaluateFormulas,
  getFormulaErrorTooltip,
  recalculateChangedCells,
  shiftFormulaReferences,
} from '../src/pipeline/formulaEngine.ts';
import { getDisplayCell, setCellValue, sheetDtoToStore } from '../src/pipeline/model.ts';
import type { PipelineSheet } from '../src/types/management.ts';

function makeSheet(rows: string[][], colTypes?: Array<'text' | 'number' | 'currency' | 'date'>): PipelineSheet {
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 1);
  return {
    id: 'sales',
    name: 'Test Formulas',
    description: '',
    columns: Array.from({ length: maxCols }, (_, c) => ({
      id: `c${c}`,
      label: `Col ${c + 1}`,
      type: colTypes?.[c] ?? 'text',
    })),
    rows: rows.map((cells, r) => ({
      id: `r${r}`,
      cells: Object.fromEntries(cells.map((v, c) => [`c${c}`, v])),
    })),
  };
}

test('formulaEngine source never uses eval() or Function()', () => {
  const src = readFileSync('src/pipeline/formulaEngine.ts', 'utf8');
  assert.equal(/\beval\s*\(/.test(src), false);
  assert.equal(/\bnew\s+Function\s*\(/.test(src), false);
});

test('evaluates mathematical, logical, text, conditional, and date functions', () => {
  const fixedNow = () => new Date(2026, 11, 19, 9, 5, 3); // 2026-12-19 09:05:03
  const sheet = makeSheet([
    ['10', 'Apple', '2026-03-15', '=SUM(A1:A3)'],
    ['20', 'Banana', '  hello   world  ', '=AVERAGE(A1:A3)'],
    ['30', 'Apricot', '12.345', '=MIN(A1:A3)'],
    ['0', '', '', '=MAX(A1:A3)'],
    ['', '', '', '=COUNT(A1:A4)'],
    ['', '', '', '=ROUND(C3, 2)'],
    ['', '', '', '=IF(A1>5, "High", "Low")'],
    ['', '', '', '=AND(A1>0, A2>0, A3>0)'],
    ['', '', '', '=OR(A4>0, A3=30)'],
    ['', '', '', '=IFERROR(A1/A4, "SAFE")'],
    ['', '', '', '=CONCAT(B1, "-", B3)'],
    ['', '', '', '=LEFT(B2, 3)'],
    ['', '', '', '=RIGHT(B2, 2)'],
    ['', '', '', '=LEN(B2)'],
    ['', '', '', '=TRIM(C2)'],
    ['', '', '', '=UPPER(B1)'],
    ['', '', '', '=LOWER(B1)'],
    ['', '', '', '=COUNTIF(B1:B3, "Ap*")'],
    ['', '', '', '=SUMIF(B1:B3, "Ap*", A1:A3)'],
    ['', '', '', '=TODAY()'],
    ['', '', '', '=NOW()'],
    ['', '', '', '=YEAR(C1)'],
    ['', '', '', '=MONTH(C1)'],
    ['', '', '', '=DAY(C1)'],
  ]);

  const store = sheetDtoToStore(sheet);
  buildAndEvaluateFormulas(store, fixedNow);

  const expected: Array<[number, string]> = [
    [0, '60'],
    [1, '20'],
    [2, '10'],
    [3, '30'],
    [4, '4'],
    [5, '12.35'],
    [6, 'High'],
    [7, 'TRUE'],
    [8, 'TRUE'],
    [9, 'SAFE'],
    [10, 'Apple-Apricot'],
    [11, 'Ban'],
    [12, 'na'],
    [13, '6'],
    [14, 'hello world'],
    [15, 'APPLE'],
    [16, 'apple'],
    [17, '2'],
    [18, '40'],
    [19, '2026-12-19'],
    [20, '2026-12-19 09:05:03'],
    [21, '2026'],
    [22, '3'],
    [23, '15'],
  ];

  for (const [r, exp] of expected) {
    assert.equal(getDisplayCell(store, `r${r}`, 'c3'), exp, `row ${r} formula mismatch`);
  }
});

test('supports operator precedence, concatenation, percent, and absolute references', () => {
  const sheet = makeSheet([
    ['100', '10%', '=$A$1*(1+B1)', '=2+3*4'],
    ['200', '20%', '=$A$1*(1+B2)', '=(2+3)*4'],
    ['', '', '=B1 & "!"', '=2^3^2'],
  ]);
  const store = sheetDtoToStore(sheet);
  buildAndEvaluateFormulas(store);

  assert.equal(getDisplayCell(store, 'r0', 'c2'), '110');
  assert.equal(getDisplayCell(store, 'r1', 'c2'), '120');
  assert.equal(getDisplayCell(store, 'r0', 'c3'), '14');
  assert.equal(getDisplayCell(store, 'r1', 'c3'), '20');
  assert.equal(getDisplayCell(store, 'r2', 'c2'), '10%!');
  assert.equal(getDisplayCell(store, 'r2', 'c3'), '512');
});

test('detects circular references and reports understandable errors', () => {
  const sheet = makeSheet([
    ['=B1+1', '=A1+1', '=1/0', '=UNKNOWN(1)'],
    ['=SUM(A2:B2)', '5', '=Z99', '=1+('],
  ]);
  const store = sheetDtoToStore(sheet);
  const engine = buildAndEvaluateFormulas(store);

  assert.equal(getDisplayCell(store, 'r0', 'c0'), '#CIRCULAR!');
  assert.equal(getDisplayCell(store, 'r0', 'c1'), '#CIRCULAR!');
  assert.equal(getDisplayCell(store, 'r0', 'c2'), '#DIV/0!');
  assert.equal(getDisplayCell(store, 'r0', 'c3'), '#NAME?');
  assert.equal(getDisplayCell(store, 'r1', 'c0'), '#CIRCULAR!');
  assert.equal(getDisplayCell(store, 'r1', 'c2'), '#REF!');
  assert.equal(getDisplayCell(store, 'r1', 'c3'), '#ERROR!');

  assert.ok(getFormulaErrorTooltip(engine, 'r0', 'c0')?.toLowerCase().includes('circular'));
  assert.ok(getFormulaErrorTooltip(engine, 'r0', 'c2')?.toLowerCase().includes('zero'));
});

test('recalculates only transitive dependents without touching unrelated formulas', () => {
  const sheet = makeSheet([
    ['10', '=A1*2', '=B1+5'], // chain A1 -> B1 -> C1
    ['50', '=A2*3', '=B2+1'], // independent chain A2 -> B2 -> C2
    ['99', '', ''],           // unrelated plain cell
  ]);
  const store = sheetDtoToStore(sheet);
  const engine = buildAndEvaluateFormulas(store);

  assert.equal(getDisplayCell(store, 'r0', 'c2'), '25');
  assert.equal(getDisplayCell(store, 'r1', 'c2'), '151');

  // Edit A1: should only recalculate B1 and C1 (2 formulas, NOT B2 or C2)
  setCellValue(store, 'r0', 'c0', '20');
  const res1 = recalculateChangedCells(store, engine, [{ rowId: 'r0', colId: 'c0' }]);
  assert.equal(res1.recalculatedCount, 2);
  assert.equal(getDisplayCell(store, 'r0', 'c1'), '40');
  assert.equal(getDisplayCell(store, 'r0', 'c2'), '45');
  assert.equal(getDisplayCell(store, 'r1', 'c2'), '151');

  // Edit unrelated cell A3: should recalculate 0 formulas!
  setCellValue(store, 'r2', 'c0', '100');
  const res2 = recalculateChangedCells(store, engine, [{ rowId: 'r2', colId: 'c0' }]);
  assert.equal(res2.recalculatedCount, 0);
});

test('shiftFormulaReferences shifts relative refs and locks absolute refs', () => {
  assert.equal(
    shiftFormulaReferences('=A1+$B1+C$1+$D$1+"A1"', 2, 1),
    '=B3+$B3+D$1+$D$1+"A1"'
  );
  assert.equal(
    shiftFormulaReferences('=SUM(A1:A5)', 3, 0),
    '=SUM(A4:A8)'
  );
});

test('handles 10,000-row range formula and incremental update rapidly', () => {
  const rows: string[][] = Array.from({ length: 10_000 }, (_, i) => [
    String(i + 1),
    i === 0 ? '=SUM(A1:A10000)' : '',
  ]);
  const store = sheetDtoToStore(makeSheet(rows));
  const engine = buildAndEvaluateFormulas(store);
  assert.equal(getDisplayCell(store, 'r0', 'c1'), '50005000');

  setCellValue(store, 'r9999', 'c0', '10001');
  const res = recalculateChangedCells(store, engine, [{ rowId: 'r9999', colId: 'c0' }]);
  assert.equal(res.recalculatedCount, 1);
  assert.equal(getDisplayCell(store, 'r0', 'c1'), '50005001');
});
