import type {
  PipelineColumn,
  SheetColumnType,
} from '../types/management.ts';
import type { SpreadsheetStore } from './types.ts';
import { getDisplayCellByIndex, parseNumericValue } from './model.ts';
import type { NormalizedSelectionRange } from './CanvasSpreadsheetGrid.tsx';

import {
  CANONICAL_COLUMN_TYPES,
  formatColumnCellValue,
  normalizeColumnType,
} from './columnEngine.ts';

export interface ColumnTypeOption {
  id: SheetColumnType;
  label: string;
}

export const COLUMN_TYPE_OPTIONS: readonly ColumnTypeOption[] = CANONICAL_COLUMN_TYPES;

export type RowDensityId = 'compact' | 'standard' | 'tall';

export const ROW_DENSITY_OPTIONS: ReadonlyArray<{
  id: RowDensityId;
  label: string;
  height: number;
}> = [
  { id: 'compact', label: 'Compact', height: 32 },
  { id: 'standard', label: 'Standard', height: 38 },
  { id: 'tall', label: 'Tall', height: 50 },
];

/**
 * Formats a raw cell string consistently based on column data type (and optional
 * per-column format configuration) while preserving non-parseable user input unchanged.
 */
export function formatSpreadsheetCell(
  value: string,
  typeOrCol: SheetColumnType | PipelineColumn
): string {
  return formatColumnCellValue(value, typeOrCol);
}

export function isNumericOrDateColumn(type: SheetColumnType): boolean {
  const canonical = normalizeColumnType(type);
  return (
    canonical === 'currency' ||
    canonical === 'number' ||
    canonical === 'percentage' ||
    canonical === 'date' ||
    canonical === 'datetime'
  );
}

export function getColumnPermission(
  col: PipelineColumn
): 'editable' | 'readonly' | 'hidden' {
  if (col.permission) return col.permission;
  return col.hidden ? 'hidden' : 'editable';
}

export function getColumnTypeLabel(type: SheetColumnType): string {
  const canonical = normalizeColumnType(type);
  return COLUMN_TYPE_OPTIONS.find((opt) => opt.id === canonical)?.label ?? canonical;
}

export interface SelectionSummaryStats {
  cellCount: number;
  nonEmptyCount: number;
  numericCount: number;
  sum: number;
  average: number;
  min: number;
  max: number;
}

const MAX_STATS_CELLS = 50_000;

/**
 * Computes live Google Sheets-style selection summary statistics directly from the
 * in-memory columnar store. Caps iteration count strictly for summary aggregation
 * safety on huge full-sheet selections while keeping every record loaded.
 */
export function computeSelectionStats(
  store: SpreadsheetStore,
  viewRowIndices: Int32Array,
  range: NormalizedSelectionRange | null
): SelectionSummaryStats | null {
  if (!range || viewRowIndices.length === 0 || store.columns.length === 0) {
    return null;
  }
  const totalCells = range.rowCount * range.colCount;
  if (totalCells <= 1) return null;

  let nonEmptyCount = 0;
  let numericCount = 0;
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let scanned = 0;

  for (let c = range.minCol; c <= range.maxCol; c += 1) {
    const col = store.columns[c];
    if (!col) continue;
    const canonicalType = normalizeColumnType(col.type);
    const colMayBeNumeric =
      canonicalType === 'currency' ||
      canonicalType === 'number' ||
      canonicalType === 'percentage' ||
      canonicalType === 'text';
    for (let r = range.minRow; r <= range.maxRow; r += 1) {
      if (scanned >= MAX_STATS_CELLS) break;
      scanned += 1;
      const rawIdx = viewRowIndices[r];
      if (rawIdx === undefined) continue;
      const val = getDisplayCellByIndex(store, rawIdx, col.id);
      if (!val || !val.trim()) continue;
      nonEmptyCount += 1;
      if (colMayBeNumeric) {
        const cleaned = val.trim().replace(/[$,%\s]/g, '');
        if (cleaned !== '' && /^-?\d+(?:\.\d+)?$/.test(cleaned)) {
          const parsed = parseNumericValue(val);
          if (Number.isFinite(parsed)) {
            numericCount += 1;
            sum += parsed;
            if (parsed < min) min = parsed;
            if (parsed > max) max = parsed;
          }
        }
      }
    }
    if (scanned >= MAX_STATS_CELLS) break;
  }

  return {
    cellCount: totalCells,
    nonEmptyCount,
    numericCount,
    sum,
    average: numericCount > 0 ? sum / numericCount : 0,
    min: numericCount > 0 ? min : 0,
    max: numericCount > 0 ? max : 0,
  };
}
