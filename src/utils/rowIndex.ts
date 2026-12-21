import type { PipelineRow } from '../types/management.ts';

/**
 * Builds an O(N) lookup map from row ID to its 0-based index in the sheet.
 */
export function buildRowIndexMap(
  rows: readonly PipelineRow[]
): Map<string, number> {
  const indexMap = new Map<string, number>();
  for (let i = 0; i < rows.length; i += 1) {
    indexMap.set(rows[i].id, i);
  }
  return indexMap;
}

/**
 * Builds an O(N) lookup map from row ID to the row object itself.
 */
export function buildRowByIdMap(
  rows: readonly PipelineRow[]
): Map<string, PipelineRow> {
  const rowMap = new Map<string, PipelineRow>();
  for (let i = 0; i < rows.length; i += 1) {
    rowMap.set(rows[i].id, rows[i]);
  }
  return rowMap;
}

/**
 * Returns the 1-based underlying sheet row number in O(1), falling back to
 * the displayed row index when the row ID is not present in the map.
 */
export function getDisplayRowNumber(
  rowIndexById: ReadonlyMap<string, number>,
  rowId: string,
  fallbackIndex: number
): number {
  const idx = rowIndexById.get(rowId);
  return idx !== undefined ? idx + 1 : fallbackIndex + 1;
}
