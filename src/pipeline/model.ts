import {
  TAGS_COLUMN_KEY,
  type CellComment,
  type CellWrapMode,
  type ColumnFilterRule,
  type LeadTag,
  type PipelineColumnMeta,
  type PipelineRow,
  type PipelineSheet,
  type RemovedColumnRecord,
  type RemovedRowRecord,
  type SheetSortSpec,
  type SheetViewQuery,
  type SpreadsheetStore,
  type ViewProjection,
} from './types.ts';

function cloneTag(tag: LeadTag): LeadTag {
  return { id: tag.id, label: tag.label, color: tag.color };
}

function cloneTags(tags: readonly LeadTag[]): LeadTag[] {
  const out: LeadTag[] = new Array(tags.length);
  for (let i = 0; i < tags.length; i += 1) {
    out[i] = cloneTag(tags[i]);
  }
  return out;
}

function cloneComment(comment: CellComment): CellComment {
  return {
    id: comment.id,
    text: comment.text,
    author: comment.author,
    createdAt: comment.createdAt,
  };
}

function cloneComments(comments: readonly CellComment[]): CellComment[] {
  const out: CellComment[] = new Array(comments.length);
  for (let i = 0; i < comments.length; i += 1) {
    out[i] = cloneComment(comments[i]);
  }
  return out;
}

function cloneColumnMeta(column: PipelineColumnMeta): PipelineColumnMeta {
  const out: PipelineColumnMeta = {
    id: column.id,
    label: column.label,
    type: column.type,
  };
  if (column.options !== undefined) out.options = [...column.options];
  if (column.width !== undefined) out.width = column.width;
  if (column.hidden !== undefined) out.hidden = column.hidden;
  if (column.frozen !== undefined) out.frozen = column.frozen;
  if (column.align !== undefined) out.align = column.align;
  if (column.permission !== undefined) out.permission = column.permission;
  if (column.defaultValue !== undefined) out.defaultValue = column.defaultValue;
  if (column.format !== undefined) out.format = { ...column.format };
  if (column.validation !== undefined) out.validation = { ...column.validation };
  return out;
}

function rebuildColumnIndexMap(store: SpreadsheetStore): void {
  const map = new Map<string, number>();
  for (let i = 0; i < store.columns.length; i += 1) {
    map.set(store.columns[i].id, i);
  }
  store.columnIndexById = map;
}

function rebuildRowIndexMap(store: SpreadsheetStore): void {
  const map = new Map<string, number>();
  for (let i = 0; i < store.rowIds.length; i += 1) {
    map.set(store.rowIds[i], i);
  }
  store.rowIndexById = map;
}

function bumpRevision(store: SpreadsheetStore): void {
  store.revision += 1;
}

function clampIndex(index: number, max: number): number {
  if (!Number.isFinite(index)) return max;
  if (index < 0) return 0;
  if (index > max) return max;
  return Math.trunc(index);
}

/**
 * Parses numeric and currency strings (e.g. "$138,012.50", "-€4,200", "12.5")
 * into a finite number, or NaN when the value cannot be parsed numerically.
 */
export function parseNumericValue(raw: string): number {
  if (!raw) return Number.NaN;
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  // Strip common currency symbols, commas, underscores, and spaces.
  const normalized = trimmed
    .replace(/[$€£¥₹,\s_]/g, '')
    .replace(/^\((.+)\)$/, '-$1');
  if (!normalized || !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(normalized)) {
    return Number.NaN;
  }
  const num = Number(normalized);
  return Number.isFinite(num) ? num : Number.NaN;
}

/**
 * Parses date strings into epoch milliseconds, or NaN if invalid/empty.
 */
export function parseDateValue(raw: string): number {
  if (!raw) return Number.NaN;
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  const ts = Date.parse(trimmed);
  return Number.isFinite(ts) ? ts : Number.NaN;
}

/**
 * Converts a legacy/DTO PipelineSheet into the columnar in-memory SpreadsheetStore.
 * Preserves all metadata, column options, tags, comments, wrapping, and any unmapped cell keys.
 */
export function sheetDtoToStore(sheet: PipelineSheet): SpreadsheetStore {
  const colCount = sheet.columns.length;
  const rowCount = sheet.rows.length;

  const columns: PipelineColumnMeta[] = new Array(colCount);
  const columnIndexById = new Map<string, number>();
  const rawColumns = new Map<string, string[]>();
  const colIdList: string[] = new Array(colCount);

  for (let c = 0; c < colCount; c += 1) {
    const col = cloneColumnMeta(sheet.columns[c]);
    columns[c] = col;
    columnIndexById.set(col.id, c);
    colIdList[c] = col.id;
    rawColumns.set(col.id, new Array<string>(rowCount).fill(''));
  }

  const rowIds: string[] = new Array(rowCount);
  const rowIndexById = new Map<string, number>();
  const tagsByRowId = new Map<string, LeadTag[]>();
  const commentsByRowId = new Map<string, Map<string, CellComment[]>>();
  const wrappingByRowId = new Map<string, Map<string, CellWrapMode>>();
  const extraCellsByRowId = new Map<string, Map<string, string>>();

  // Keep local array references to avoid Map lookups inside the hot row loop.
  const colArrays: string[][] = colIdList.map((id) => rawColumns.get(id)!);

  for (let r = 0; r < rowCount; r += 1) {
    const row = sheet.rows[r];
    rowIds[r] = row.id;
    rowIndexById.set(row.id, r);

    const cells = row.cells;
    if (cells) {
      for (let c = 0; c < colCount; c += 1) {
        const val = cells[colIdList[c]];
        if (val !== undefined && val !== '') {
          colArrays[c][r] = val;
        }
      }

      // Preserve any unmapped keys only when present (rare / zero overhead otherwise).
      const keys = Object.keys(cells);
      if (keys.length > colCount) {
        let extra: Map<string, string> | undefined;
        for (let k = 0; k < keys.length; k += 1) {
          const key = keys[k];
          if (!columnIndexById.has(key)) {
            if (!extra) extra = new Map<string, string>();
            extra.set(key, cells[key] ?? '');
          }
        }
        if (extra) extraCellsByRowId.set(row.id, extra);
      } else {
        for (let k = 0; k < keys.length; k += 1) {
          const key = keys[k];
          if (!columnIndexById.has(key)) {
            let extra = extraCellsByRowId.get(row.id);
            if (!extra) {
              extra = new Map<string, string>();
              extraCellsByRowId.set(row.id, extra);
            }
            extra.set(key, cells[key] ?? '');
          }
        }
      }
    }

    if (row.tags && row.tags.length > 0) {
      tagsByRowId.set(row.id, cloneTags(row.tags));
    }

    if (row.comments) {
      const commentCols = Object.keys(row.comments);
      if (commentCols.length > 0) {
        let rowComments: Map<string, CellComment[]> | undefined;
        for (let k = 0; k < commentCols.length; k += 1) {
          const colId = commentCols[k];
          const list = row.comments[colId];
          if (list && list.length > 0) {
            if (!rowComments) rowComments = new Map<string, CellComment[]>();
            rowComments.set(colId, cloneComments(list));
          }
        }
        if (rowComments) commentsByRowId.set(row.id, rowComments);
      }
    }

    if (row.wrapping) {
      const wrapCols = Object.keys(row.wrapping);
      if (wrapCols.length > 0) {
        const rowWrap = new Map<string, CellWrapMode>();
        for (let k = 0; k < wrapCols.length; k += 1) {
          const colId = wrapCols[k];
          const mode = row.wrapping[colId];
          if (mode) rowWrap.set(colId, mode);
        }
        if (rowWrap.size > 0) wrappingByRowId.set(row.id, rowWrap);
      }
    }
  }

  const store: SpreadsheetStore = {
    id: sheet.id,
    name: sheet.name,
    description: sheet.description,
    version: sheet.version ?? 1,
    columns,
    columnIndexById,
    rowIds,
    rowIndexById,
    rawColumns,
    computedColumns: new Map(),
    tagsByRowId,
    commentsByRowId,
    wrappingByRowId,
    extraCellsByRowId,
    revision: 0,
  };

  if (sheet.color !== undefined) store.color = sheet.color;
  if (sheet.icon !== undefined) store.icon = sheet.icon;
  if (sheet.tag !== undefined) store.tag = sheet.tag;
  if (sheet.tags !== undefined) store.tags = cloneTags(sheet.tags);
  if (sheet.pinned !== undefined) store.pinned = sheet.pinned;
  if (sheet.updatedAt !== undefined) store.updatedAt = sheet.updatedAt;

  return store;
}

/**
 * Materializes a single row DTO at the specified 0-based index without copying the whole sheet.
 */
export function getRowDtoAt(
  store: SpreadsheetStore,
  rowIndex: number
): PipelineRow | undefined {
  if (rowIndex < 0 || rowIndex >= store.rowIds.length) return undefined;
  const rowId = store.rowIds[rowIndex];
  const cells: Record<string, string> = {};

  for (let c = 0; c < store.columns.length; c += 1) {
    const colId = store.columns[c].id;
    const arr = store.rawColumns.get(colId);
    cells[colId] = arr ? arr[rowIndex] ?? '' : '';
  }

  const extra = store.extraCellsByRowId.get(rowId);
  if (extra) {
    for (const [key, value] of extra) {
      cells[key] = value;
    }
  }

  const row: PipelineRow = { id: rowId, cells };

  const tags = store.tagsByRowId.get(rowId);
  if (tags && tags.length > 0) {
    row.tags = cloneTags(tags);
  }

  const rowComments = store.commentsByRowId.get(rowId);
  if (rowComments && rowComments.size > 0) {
    const comments: Record<string, CellComment[]> = {};
    for (const [colId, list] of rowComments) {
      if (list.length > 0) comments[colId] = cloneComments(list);
    }
    if (Object.keys(comments).length > 0) row.comments = comments;
  }

  const rowWrap = store.wrappingByRowId.get(rowId);
  if (rowWrap && rowWrap.size > 0) {
    const wrapping: Record<string, CellWrapMode> = {};
    for (const [colId, mode] of rowWrap) {
      wrapping[colId] = mode;
    }
    row.wrapping = wrapping;
  }

  return row;
}

/**
 * Materializes a single row DTO by row ID in O(columns).
 */
export function getRowDto(
  store: SpreadsheetStore,
  rowId: string
): PipelineRow | undefined {
  const index = store.rowIndexById.get(rowId);
  if (index === undefined) return undefined;
  return getRowDtoAt(store, index);
}

/**
 * Converts a SpreadsheetStore back into a legacy/DTO PipelineSheet.
 * Only optional properties that are set are emitted so round-tripped sheets stay clean.
 */
export function storeToSheetDto(store: SpreadsheetStore): PipelineSheet {
  const rowCount = store.rowIds.length;
  const colCount = store.columns.length;
  const columns: PipelineColumnMeta[] = new Array(colCount);
  const colIdList: string[] = new Array(colCount);
  const colArrays: string[][] = new Array(colCount);

  for (let c = 0; c < colCount; c += 1) {
    const col = cloneColumnMeta(store.columns[c]);
    columns[c] = col;
    colIdList[c] = col.id;
    colArrays[c] = store.rawColumns.get(col.id) ?? [];
  }

  const rows: PipelineRow[] = new Array(rowCount);
  for (let r = 0; r < rowCount; r += 1) {
    const rowId = store.rowIds[r];
    const cells: Record<string, string> = {};
    for (let c = 0; c < colCount; c += 1) {
      cells[colIdList[c]] = colArrays[c][r] ?? '';
    }

    const extra = store.extraCellsByRowId.get(rowId);
    if (extra) {
      for (const [key, value] of extra) {
        cells[key] = value;
      }
    }

    const row: PipelineRow = { id: rowId, cells };

    const tags = store.tagsByRowId.get(rowId);
    if (tags && tags.length > 0) {
      row.tags = cloneTags(tags);
    }

    const rowComments = store.commentsByRowId.get(rowId);
    if (rowComments && rowComments.size > 0) {
      const comments: Record<string, CellComment[]> = {};
      for (const [colId, list] of rowComments) {
        if (list.length > 0) comments[colId] = cloneComments(list);
      }
      if (Object.keys(comments).length > 0) row.comments = comments;
    }

    const rowWrap = store.wrappingByRowId.get(rowId);
    if (rowWrap && rowWrap.size > 0) {
      const wrapping: Record<string, CellWrapMode> = {};
      for (const [colId, mode] of rowWrap) {
        wrapping[colId] = mode;
      }
      row.wrapping = wrapping;
    }

    rows[r] = row;
  }

  const sheet: PipelineSheet = {
    id: store.id,
    name: store.name,
    description: store.description,
    columns,
    rows,
  };

  if (store.color !== undefined) sheet.color = store.color;
  if (store.icon !== undefined) sheet.icon = store.icon;
  if (store.tag !== undefined) sheet.tag = store.tag;
  if (store.tags !== undefined) sheet.tags = cloneTags(store.tags);
  if (store.pinned !== undefined) sheet.pinned = store.pinned;
  if (store.version !== undefined) sheet.version = store.version;
  if (store.updatedAt !== undefined) sheet.updatedAt = store.updatedAt;

  return sheet;
}

/**
 * Produces an independent clone of the store (columnar array slice copy).
 */
export function cloneStore(store: SpreadsheetStore): SpreadsheetStore {
  const rawColumns = new Map<string, string[]>();
  for (const [colId, values] of store.rawColumns) {
    rawColumns.set(colId, values.slice());
  }

  const computedColumns = new Map<string, Map<string, string>>();
  for (const [colId, entries] of store.computedColumns) {
    computedColumns.set(colId, new Map(entries));
  }

  const tagsByRowId = new Map<string, LeadTag[]>();
  for (const [rowId, tags] of store.tagsByRowId) {
    tagsByRowId.set(rowId, cloneTags(tags));
  }

  const commentsByRowId = new Map<string, Map<string, CellComment[]>>();
  for (const [rowId, colMap] of store.commentsByRowId) {
    const nextColMap = new Map<string, CellComment[]>();
    for (const [colId, list] of colMap) {
      nextColMap.set(colId, cloneComments(list));
    }
    commentsByRowId.set(rowId, nextColMap);
  }

  const wrappingByRowId = new Map<string, Map<string, CellWrapMode>>();
  for (const [rowId, colMap] of store.wrappingByRowId) {
    wrappingByRowId.set(rowId, new Map(colMap));
  }

  const extraCellsByRowId = new Map<string, Map<string, string>>();
  for (const [rowId, colMap] of store.extraCellsByRowId) {
    extraCellsByRowId.set(rowId, new Map(colMap));
  }

  const copy: SpreadsheetStore = {
    id: store.id,
    name: store.name,
    description: store.description,
    version: store.version,
    columns: store.columns.map(cloneColumnMeta),
    columnIndexById: new Map(store.columnIndexById),
    rowIds: store.rowIds.slice(),
    rowIndexById: new Map(store.rowIndexById),
    rawColumns,
    computedColumns,
    tagsByRowId,
    commentsByRowId,
    wrappingByRowId,
    extraCellsByRowId,
    revision: store.revision,
  };

  if (store.color !== undefined) copy.color = store.color;
  if (store.icon !== undefined) copy.icon = store.icon;
  if (store.tag !== undefined) copy.tag = store.tag;
  if (store.tags !== undefined) copy.tags = cloneTags(store.tags);
  if (store.pinned !== undefined) copy.pinned = store.pinned;
  if (store.updatedAt !== undefined) copy.updatedAt = store.updatedAt;

  return copy;
}

// ---------------------------------------------------------------------------
// O(1) Readers
// ---------------------------------------------------------------------------

export function getRowCount(store: SpreadsheetStore): number {
  return store.rowIds.length;
}

export function getColumnCount(store: SpreadsheetStore): number {
  return store.columns.length;
}

export function getRowIdAt(
  store: SpreadsheetStore,
  rowIndex: number
): string | undefined {
  return store.rowIds[rowIndex];
}

export function getRowIndex(store: SpreadsheetStore, rowId: string): number {
  return store.rowIndexById.get(rowId) ?? -1;
}

export function getColumnIndex(store: SpreadsheetStore, colId: string): number {
  return store.columnIndexById.get(colId) ?? -1;
}

export function getColumnById(
  store: SpreadsheetStore,
  colId: string
): PipelineColumnMeta | undefined {
  const idx = store.columnIndexById.get(colId);
  return idx !== undefined ? store.columns[idx] : undefined;
}

export function getRawCellByIndex(
  store: SpreadsheetStore,
  rowIndex: number,
  colId: string
): string {
  const col = store.rawColumns.get(colId);
  if (col && rowIndex >= 0 && rowIndex < col.length) {
    return col[rowIndex] ?? '';
  }
  const rowId = store.rowIds[rowIndex];
  if (rowId === undefined) return '';
  return store.extraCellsByRowId.get(rowId)?.get(colId) ?? '';
}

export function getRawCell(
  store: SpreadsheetStore,
  rowId: string,
  colId: string
): string {
  const col = store.rawColumns.get(colId);
  if (col) {
    const idx = store.rowIndexById.get(rowId);
    if (idx !== undefined) return col[idx] ?? '';
  }
  return store.extraCellsByRowId.get(rowId)?.get(colId) ?? '';
}

export function getComputedCell(
  store: SpreadsheetStore,
  rowId: string,
  colId: string
): string | undefined {
  return store.computedColumns.get(colId)?.get(rowId);
}

export function getDisplayCell(
  store: SpreadsheetStore,
  rowId: string,
  colId: string
): string {
  const computed = store.computedColumns.get(colId)?.get(rowId);
  if (computed !== undefined) return computed;
  return getRawCell(store, rowId, colId);
}

export function getDisplayCellByIndex(
  store: SpreadsheetStore,
  rowIndex: number,
  colId: string
): string {
  const rowId = store.rowIds[rowIndex];
  if (rowId === undefined) return '';
  const computed = store.computedColumns.get(colId)?.get(rowId);
  if (computed !== undefined) return computed;
  return getRawCellByIndex(store, rowIndex, colId);
}

const EMPTY_TAGS: readonly LeadTag[] = Object.freeze([]);
const EMPTY_COMMENTS: readonly CellComment[] = Object.freeze([]);

export function getRowTags(
  store: SpreadsheetStore,
  rowId: string
): readonly LeadTag[] {
  return store.tagsByRowId.get(rowId) ?? EMPTY_TAGS;
}

export function getCellComments(
  store: SpreadsheetStore,
  rowId: string,
  colId: string
): readonly CellComment[] {
  return store.commentsByRowId.get(rowId)?.get(colId) ?? EMPTY_COMMENTS;
}

export function getCellWrapping(
  store: SpreadsheetStore,
  rowId: string,
  colId: string
): CellWrapMode | undefined {
  return store.wrappingByRowId.get(rowId)?.get(colId);
}

// ---------------------------------------------------------------------------
// In-place Mutations (return previous values for delta undo/redo & tracking)
// ---------------------------------------------------------------------------

/**
 * Sets a raw cell value in O(1). Returns the previous value (or undefined if the row doesn't exist).
 */
export function setCellValue(
  store: SpreadsheetStore,
  rowId: string,
  colId: string,
  value: string
): string | undefined {
  const rowIndex = store.rowIndexById.get(rowId);
  if (rowIndex === undefined) return undefined;

  const col = store.rawColumns.get(colId);
  if (col) {
    const prev = col[rowIndex] ?? '';
    if (prev !== value) {
      col[rowIndex] = value;
      bumpRevision(store);
    }
    return prev;
  }

  let extra = store.extraCellsByRowId.get(rowId);
  const prev = extra?.get(colId) ?? '';
  if (prev !== value) {
    if (!extra) {
      extra = new Map<string, string>();
      store.extraCellsByRowId.set(rowId, extra);
    }
    extra.set(colId, value);
    bumpRevision(store);
  }
  return prev;
}

/**
 * Sets or clears a sparse computed cell override without modifying raw input.
 */
export function setComputedCell(
  store: SpreadsheetStore,
  rowId: string,
  colId: string,
  value: string | undefined
): string | undefined {
  let colMap = store.computedColumns.get(colId);
  const prev = colMap?.get(rowId);

  if (value === undefined) {
    if (colMap && colMap.delete(rowId)) {
      if (colMap.size === 0) store.computedColumns.delete(colId);
      bumpRevision(store);
    }
    return prev;
  }

  if (prev !== value) {
    if (!colMap) {
      colMap = new Map<string, string>();
      store.computedColumns.set(colId, colMap);
    }
    colMap.set(rowId, value);
    bumpRevision(store);
  }
  return prev;
}

/**
 * Replaces a row's tags. Deletes the sparse entry when tags is empty.
 */
export function setRowTags(
  store: SpreadsheetStore,
  rowId: string,
  tags: readonly LeadTag[]
): LeadTag[] {
  const prev = store.tagsByRowId.get(rowId);
  const prevCopy = prev ? cloneTags(prev) : [];
  if (tags.length === 0) {
    if (store.tagsByRowId.delete(rowId)) bumpRevision(store);
  } else {
    store.tagsByRowId.set(rowId, cloneTags(tags));
    bumpRevision(store);
  }
  return prevCopy;
}

/**
 * Replaces a cell's comment thread. Deletes sparse maps when empty.
 */
export function setCellComments(
  store: SpreadsheetStore,
  rowId: string,
  colId: string,
  comments: readonly CellComment[]
): CellComment[] {
  let rowMap = store.commentsByRowId.get(rowId);
  const prev = rowMap?.get(colId);
  const prevCopy = prev ? cloneComments(prev) : [];

  if (comments.length === 0) {
    if (rowMap && rowMap.delete(colId)) {
      if (rowMap.size === 0) store.commentsByRowId.delete(rowId);
      bumpRevision(store);
    }
  } else {
    if (!rowMap) {
      rowMap = new Map<string, CellComment[]>();
      store.commentsByRowId.set(rowId, rowMap);
    }
    rowMap.set(colId, cloneComments(comments));
    bumpRevision(store);
  }
  return prevCopy;
}

/**
 * Sets or clears a cell's wrapping mode. Deletes sparse maps when cleared.
 */
export function setCellWrapping(
  store: SpreadsheetStore,
  rowId: string,
  colId: string,
  mode: CellWrapMode | undefined
): CellWrapMode | undefined {
  let rowMap = store.wrappingByRowId.get(rowId);
  const prev = rowMap?.get(colId);

  if (mode === undefined) {
    if (rowMap && rowMap.delete(colId)) {
      if (rowMap.size === 0) store.wrappingByRowId.delete(rowId);
      bumpRevision(store);
    }
  } else if (prev !== mode) {
    if (!rowMap) {
      rowMap = new Map<string, CellWrapMode>();
      store.wrappingByRowId.set(rowId, rowMap);
    }
    rowMap.set(colId, mode);
    bumpRevision(store);
  }
  return prev;
}

/**
 * Inserts one or more rows at `atIndex` while keeping columnar storage and rowIndexById aligned.
 * Skips any row whose ID already exists in the store. Returns the actual insertion index.
 */
export function insertRows(
  store: SpreadsheetStore,
  atIndex: number,
  rows: readonly PipelineRow[]
): number {
  const uniqueRows: PipelineRow[] = [];
  const seenBatch = new Set<string>();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!store.rowIndexById.has(row.id) && !seenBatch.has(row.id)) {
      seenBatch.add(row.id);
      uniqueRows.push(row);
    }
  }

  const insertAt = clampIndex(atIndex, store.rowIds.length);
  if (uniqueRows.length === 0) return insertAt;

  const addCount = uniqueRows.length;
  const oldLen = store.rowIds.length;
  const newLen = oldLen + addCount;

  // Build new rowIds array without O(N) splice argument stack limits.
  const nextRowIds = new Array<string>(newLen);
  for (let i = 0; i < insertAt; i += 1) nextRowIds[i] = store.rowIds[i];
  for (let i = 0; i < addCount; i += 1) nextRowIds[insertAt + i] = uniqueRows[i].id;
  for (let i = insertAt; i < oldLen; i += 1) nextRowIds[i + addCount] = store.rowIds[i];
  store.rowIds = nextRowIds;

  // Rebuild each column array in a single linear pass.
  for (let c = 0; c < store.columns.length; c += 1) {
    const colId = store.columns[c].id;
    const oldArr = store.rawColumns.get(colId) ?? new Array<string>(oldLen).fill('');
    const nextArr = new Array<string>(newLen);
    for (let i = 0; i < insertAt; i += 1) nextArr[i] = oldArr[i] ?? '';
    for (let i = 0; i < addCount; i += 1) {
      nextArr[insertAt + i] = uniqueRows[i].cells?.[colId] ?? '';
    }
    for (let i = insertAt; i < oldLen; i += 1) nextArr[i + addCount] = oldArr[i] ?? '';
    store.rawColumns.set(colId, nextArr);
  }

  // Insert sparse metadata for new rows.
  for (let i = 0; i < addCount; i += 1) {
    const row = uniqueRows[i];
    if (row.cells) {
      const keys = Object.keys(row.cells);
      for (let k = 0; k < keys.length; k += 1) {
        const key = keys[k];
        if (!store.columnIndexById.has(key)) {
          let extra = store.extraCellsByRowId.get(row.id);
          if (!extra) {
            extra = new Map<string, string>();
            store.extraCellsByRowId.set(row.id, extra);
          }
          extra.set(key, row.cells[key] ?? '');
        }
      }
    }
    if (row.tags && row.tags.length > 0) {
      store.tagsByRowId.set(row.id, cloneTags(row.tags));
    }
    if (row.comments) {
      const colIds = Object.keys(row.comments);
      for (let k = 0; k < colIds.length; k += 1) {
        const list = row.comments[colIds[k]];
        if (list && list.length > 0) {
          let rowComments = store.commentsByRowId.get(row.id);
          if (!rowComments) {
            rowComments = new Map<string, CellComment[]>();
            store.commentsByRowId.set(row.id, rowComments);
          }
          rowComments.set(colIds[k], cloneComments(list));
        }
      }
    }
    if (row.wrapping) {
      const colIds = Object.keys(row.wrapping);
      for (let k = 0; k < colIds.length; k += 1) {
        const mode = row.wrapping[colIds[k]];
        if (mode) {
          let rowWrap = store.wrappingByRowId.get(row.id);
          if (!rowWrap) {
            rowWrap = new Map<string, CellWrapMode>();
            store.wrappingByRowId.set(row.id, rowWrap);
          }
          rowWrap.set(colIds[k], mode);
        }
      }
    }
  }

  // Fast incremental index update for tail if appended, else full rebuild.
  if (insertAt === oldLen) {
    for (let i = 0; i < addCount; i += 1) {
      store.rowIndexById.set(uniqueRows[i].id, oldLen + i);
    }
  } else {
    rebuildRowIndexMap(store);
  }

  bumpRevision(store);
  return insertAt;
}

/**
 * Deletes rows matching `rowIdsToDelete` in a single O(N * C) compaction pass.
 * Returns removed row DTOs with their original indices so undo can re-insert cleanly.
 */
export function deleteRowsById(
  store: SpreadsheetStore,
  rowIdsToDelete: ReadonlySet<string>
): { removed: RemovedRowRecord[] } {
  if (rowIdsToDelete.size === 0 || store.rowIds.length === 0) {
    return { removed: [] };
  }

  const oldLen = store.rowIds.length;
  const removed: RemovedRowRecord[] = [];
  const keepIndices: number[] = [];

  for (let r = 0; r < oldLen; r += 1) {
    const rowId = store.rowIds[r];
    if (rowIdsToDelete.has(rowId)) {
      const dto = getRowDtoAt(store, r);
      if (dto) removed.push({ index: r, row: dto });
    } else {
      keepIndices.push(r);
    }
  }

  if (removed.length === 0) return { removed: [] };

  const newLen = keepIndices.length;
  const nextRowIds = new Array<string>(newLen);
  for (let i = 0; i < newLen; i += 1) {
    nextRowIds[i] = store.rowIds[keepIndices[i]];
  }
  store.rowIds = nextRowIds;

  for (let c = 0; c < store.columns.length; c += 1) {
    const colId = store.columns[c].id;
    const oldArr = store.rawColumns.get(colId);
    if (!oldArr) continue;
    const nextArr = new Array<string>(newLen);
    for (let i = 0; i < newLen; i += 1) {
      nextArr[i] = oldArr[keepIndices[i]] ?? '';
    }
    store.rawColumns.set(colId, nextArr);
  }

  // Clean up sparse maps for removed rows.
  for (let i = 0; i < removed.length; i += 1) {
    const rowId = removed[i].row.id;
    store.tagsByRowId.delete(rowId);
    store.commentsByRowId.delete(rowId);
    store.wrappingByRowId.delete(rowId);
    store.extraCellsByRowId.delete(rowId);
    for (const [colId, compMap] of store.computedColumns) {
      compMap.delete(rowId);
      if (compMap.size === 0) store.computedColumns.delete(colId);
    }
  }

  rebuildRowIndexMap(store);
  bumpRevision(store);
  return { removed };
}

/**
 * Reorders rows to match `orderedRowIds`. Any existing rows omitted from the input
 * remain in their prior relative order at the end.
 */
export function reorderRows(
  store: SpreadsheetStore,
  orderedRowIds: readonly string[]
): void {
  const rowCount = store.rowIds.length;
  if (rowCount <= 1 || orderedRowIds.length === 0) return;

  const perm: number[] = [];
  const used = new Uint8Array(rowCount);

  for (let i = 0; i < orderedRowIds.length; i += 1) {
    const idx = store.rowIndexById.get(orderedRowIds[i]);
    if (idx !== undefined && used[idx] === 0) {
      used[idx] = 1;
      perm.push(idx);
    }
  }

  for (let i = 0; i < rowCount; i += 1) {
    if (used[i] === 0) perm.push(i);
  }

  let changed = false;
  for (let i = 0; i < rowCount; i += 1) {
    if (perm[i] !== i) {
      changed = true;
      break;
    }
  }
  if (!changed) return;

  const nextRowIds = new Array<string>(rowCount);
  for (let i = 0; i < rowCount; i += 1) {
    nextRowIds[i] = store.rowIds[perm[i]];
  }
  store.rowIds = nextRowIds;

  for (let c = 0; c < store.columns.length; c += 1) {
    const colId = store.columns[c].id;
    const oldArr = store.rawColumns.get(colId);
    if (!oldArr) continue;
    const nextArr = new Array<string>(rowCount);
    for (let i = 0; i < rowCount; i += 1) {
      nextArr[i] = oldArr[perm[i]] ?? '';
    }
    store.rawColumns.set(colId, nextArr);
  }

  rebuildRowIndexMap(store);
  bumpRevision(store);
}

/**
 * Inserts a new column at `atIndex` and populates its columnar array.
 * Promotes any matching values from `extraCellsByRowId` when present.
 */
export function insertColumn(
  store: SpreadsheetStore,
  atIndex: number,
  column: PipelineColumnMeta,
  initialValues?: ReadonlyMap<string, string>
): number {
  if (store.columnIndexById.has(column.id)) {
    throw new Error(`Column "${column.id}" already exists in sheet "${store.id}".`);
  }

  const insertAt = clampIndex(atIndex, store.columns.length);
  const colClone = cloneColumnMeta(column);
  store.columns.splice(insertAt, 0, colClone);

  const rowCount = store.rowIds.length;
  const colArr = new Array<string>(rowCount).fill('');
  for (let r = 0; r < rowCount; r += 1) {
    const rowId = store.rowIds[r];
    if (initialValues && initialValues.has(rowId)) {
      colArr[r] = initialValues.get(rowId) ?? '';
    } else {
      const extra = store.extraCellsByRowId.get(rowId);
      if (extra && extra.has(colClone.id)) {
        colArr[r] = extra.get(colClone.id) ?? '';
        extra.delete(colClone.id);
        if (extra.size === 0) store.extraCellsByRowId.delete(rowId);
      }
    }
  }
  store.rawColumns.set(colClone.id, colArr);

  rebuildColumnIndexMap(store);
  bumpRevision(store);
  return insertAt;
}

/**
 * Updates metadata on an existing column. Returns a copy of the previous metadata.
 */
export function updateColumnMeta(
  store: SpreadsheetStore,
  colId: string,
  patch: Partial<Omit<PipelineColumnMeta, 'id'>>
): PipelineColumnMeta | undefined {
  const idx = store.columnIndexById.get(colId);
  if (idx === undefined) return undefined;

  const current = store.columns[idx];
  const prev = cloneColumnMeta(current);

  const next: PipelineColumnMeta = {
    ...current,
    ...patch,
    id: current.id,
  };
  if (patch.options !== undefined) {
    next.options = [...patch.options];
  }

  // Delete keys explicitly passed as undefined so DTO serialization stays clean.
  for (const key of ['options', 'width', 'hidden', 'frozen', 'align', 'permission'] as const) {
    if (key in patch && patch[key] === undefined) {
      delete next[key];
    }
  }

  store.columns[idx] = next;
  bumpRevision(store);
  return prev;
}

/**
 * Removes a column and its sparse computed/comment/wrapping entries.
 * Returns the full removed record so undo can restore it losslessly.
 */
export function deleteColumn(
  store: SpreadsheetStore,
  colId: string
): RemovedColumnRecord | undefined {
  const idx = store.columnIndexById.get(colId);
  if (idx === undefined) return undefined;

  const column = cloneColumnMeta(store.columns[idx]);
  store.columns.splice(idx, 1);

  const values = store.rawColumns.get(colId) ?? new Array<string>(store.rowIds.length).fill('');
  store.rawColumns.delete(colId);

  const computed = store.computedColumns.get(colId);
  store.computedColumns.delete(colId);

  let comments: Map<string, CellComment[]> | undefined;
  for (const [rowId, rowComments] of store.commentsByRowId) {
    const list = rowComments.get(colId);
    if (list) {
      if (!comments) comments = new Map<string, CellComment[]>();
      comments.set(rowId, cloneComments(list));
      rowComments.delete(colId);
      if (rowComments.size === 0) store.commentsByRowId.delete(rowId);
    }
  }

  let wrapping: Map<string, CellWrapMode> | undefined;
  for (const [rowId, rowWrap] of store.wrappingByRowId) {
    const mode = rowWrap.get(colId);
    if (mode !== undefined) {
      if (!wrapping) wrapping = new Map<string, CellWrapMode>();
      wrapping.set(rowId, mode);
      rowWrap.delete(colId);
      if (rowWrap.size === 0) store.wrappingByRowId.delete(rowId);
    }
  }

  rebuildColumnIndexMap(store);
  bumpRevision(store);
  return { index: idx, column, values, computed, wrapping, comments };
}

/**
 * Reorders columns to match `orderedColIds`. Any omitted existing columns stay at the end.
 */
export function reorderColumns(
  store: SpreadsheetStore,
  orderedColIds: readonly string[]
): void {
  if (store.columns.length <= 1 || orderedColIds.length === 0) return;

  const next: PipelineColumnMeta[] = [];
  const used = new Set<string>();

  for (let i = 0; i < orderedColIds.length; i += 1) {
    const idx = store.columnIndexById.get(orderedColIds[i]);
    if (idx !== undefined && !used.has(orderedColIds[i])) {
      used.add(orderedColIds[i]);
      next.push(store.columns[idx]);
    }
  }

  for (let i = 0; i < store.columns.length; i += 1) {
    if (!used.has(store.columns[i].id)) {
      next.push(store.columns[i]);
    }
  }

  let changed = false;
  for (let i = 0; i < next.length; i += 1) {
    if (next[i].id !== store.columns[i].id) {
      changed = true;
      break;
    }
  }
  if (!changed) return;

  store.columns = next;
  rebuildColumnIndexMap(store);
  bumpRevision(store);
}

// ---------------------------------------------------------------------------
// Client-side Filter, Search, Sort & Aggregate Engine (100% In-Memory)
// ---------------------------------------------------------------------------

function matchesFilterRule(
  rawValue: string,
  rule: ColumnFilterRule,
  colType: string
): boolean {
  const op = rule.operator;
  if (op === 'empty') return rawValue.trim() === '';
  if (op === 'notEmpty') return rawValue.trim() !== '';

  const target = rule.value ?? '';
  if (op === 'contains') {
    return rawValue.toLowerCase().includes(target.toLowerCase());
  }
  if (op === 'notContains') {
    return !rawValue.toLowerCase().includes(target.toLowerCase());
  }
  if (op === 'equals') {
    if (colType === 'currency' || colType === 'number') {
      const a = parseNumericValue(rawValue);
      const b = parseNumericValue(target);
      if (Number.isFinite(a) && Number.isFinite(b)) return a === b;
    }
    return rawValue.toLowerCase() === target.toLowerCase();
  }
  if (op === 'notEquals') {
    if (colType === 'currency' || colType === 'number') {
      const a = parseNumericValue(rawValue);
      const b = parseNumericValue(target);
      if (Number.isFinite(a) && Number.isFinite(b)) return a !== b;
    }
    return rawValue.toLowerCase() !== target.toLowerCase();
  }

  // Relational comparisons: numeric/currency, then date, then lexical.
  if (colType === 'currency' || colType === 'number') {
    const a = parseNumericValue(rawValue);
    const b = parseNumericValue(target);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (op === 'gt') return a > b;
    if (op === 'gte') return a >= b;
    if (op === 'lt') return a < b;
    return a <= b;
  }

  if (colType === 'date') {
    const a = parseDateValue(rawValue);
    const b = parseDateValue(target);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (op === 'gt') return a > b;
    if (op === 'gte') return a >= b;
    if (op === 'lt') return a < b;
    return a <= b;
  }

  const cmp = rawValue.localeCompare(target, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  if (op === 'gt') return cmp > 0;
  if (op === 'gte') return cmp >= 0;
  if (op === 'lt') return cmp < 0;
  return cmp <= 0;
}

function getTagsSortString(store: SpreadsheetStore, rowId: string): string {
  const tags = store.tagsByRowId.get(rowId);
  if (!tags || tags.length === 0) return '';
  if (tags.length === 1) return tags[0].label;
  let out = tags[0].label;
  for (let i = 1; i < tags.length; i += 1) {
    out += `, ${tags[i].label}`;
  }
  return out;
}

/**
 * Builds an Int32Array view projection of all matching rows in display order.
 * Runs 100% client-side across the entire in-memory dataset (no pagination/truncation).
 * Precomputes numeric/date/lowercase sort keys to keep 100,000-row sorts fast.
 */
export function buildViewProjection(
  store: SpreadsheetStore,
  query: SheetViewQuery = {}
): ViewProjection {
  const totalRowCount = store.rowIds.length;
  const searchNorm = (query.search ?? '').trim().toLowerCase();
  const tagNorm = (query.tagFilter ?? '').trim().toLowerCase();
  const filters = query.columnFilters ?? [];
  const sort: SheetSortSpec | null = query.sort ?? null;
  const includeHidden = query.includeHiddenColumns ?? true;

  // Prepare search column arrays once outside the row loop.
  const searchCols: string[][] = [];
  const searchComputed: Array<Map<string, string> | undefined> = [];
  if (searchNorm) {
    for (let c = 0; c < store.columns.length; c += 1) {
      const col = store.columns[c];
      if (!includeHidden && col.hidden) continue;
      const arr = store.rawColumns.get(col.id);
      if (arr) {
        searchCols.push(arr);
        searchComputed.push(store.computedColumns.get(col.id));
      }
    }
  }

  // Prepare filter rule metadata once outside the row loop.
  const preparedFilters = filters
    .map((rule) => {
      const col = getColumnById(store, rule.colId);
      const arr = store.rawColumns.get(rule.colId);
      const comp = store.computedColumns.get(rule.colId);
      if (!col && rule.colId !== TAGS_COLUMN_KEY) return null;
      return { rule, colType: col?.type ?? 'text', arr, comp };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const hasFiltering =
    searchNorm !== '' || tagNorm !== '' || preparedFilters.length > 0;

  let matched: number[];
  if (!hasFiltering) {
    matched = new Array<number>(totalRowCount);
    for (let r = 0; r < totalRowCount; r += 1) matched[r] = r;
  } else {
    matched = [];
    const hasTagsMap = store.tagsByRowId.size > 0;

    for (let r = 0; r < totalRowCount; r += 1) {
      const rowId = store.rowIds[r];

      // 1. Tag filter
      if (tagNorm) {
        const tags = hasTagsMap ? store.tagsByRowId.get(rowId) : undefined;
        if (!tags || tags.length === 0) continue;
        let hit = false;
        for (let t = 0; t < tags.length; t += 1) {
          if (
            tags[t].id.toLowerCase() === tagNorm ||
            tags[t].label.toLowerCase() === tagNorm
          ) {
            hit = true;
            break;
          }
        }
        if (!hit) continue;
      }

      // 2. Column filters
      let passedFilters = true;
      for (let f = 0; f < preparedFilters.length; f += 1) {
        const pf = preparedFilters[f];
        let val: string;
        if (pf.rule.colId === TAGS_COLUMN_KEY) {
          val = hasTagsMap ? getTagsSortString(store, rowId) : '';
        } else {
          const computed = pf.comp?.get(rowId);
          val = computed !== undefined ? computed : pf.arr ? pf.arr[r] ?? '' : '';
        }
        if (!matchesFilterRule(val, pf.rule, pf.colType)) {
          passedFilters = false;
          break;
        }
      }
      if (!passedFilters) continue;

      // 3. Global search
      if (searchNorm) {
        let hit = false;
        for (let c = 0; c < searchCols.length; c += 1) {
          const comp = searchComputed[c]?.get(rowId);
          const cellVal = comp !== undefined ? comp : searchCols[c][r] ?? '';
          if (cellVal && cellVal.toLowerCase().includes(searchNorm)) {
            hit = true;
            break;
          }
        }
        if (!hit && hasTagsMap) {
          const tags = store.tagsByRowId.get(rowId);
          if (tags) {
            for (let t = 0; t < tags.length; t += 1) {
              if (tags[t].label.toLowerCase().includes(searchNorm)) {
                hit = true;
                break;
              }
            }
          }
        }
        if (!hit) continue;
      }

      matched.push(r);
    }
  }

  // Apply stable sort using precomputed keys.
  if (sort && matched.length > 1) {
    const dir = sort.direction === 'desc' ? -1 : 1;
    const isTagsSort = sort.colId === TAGS_COLUMN_KEY;
    const sortCol = isTagsSort ? undefined : getColumnById(store, sort.colId);

    if (isTagsSort || sortCol) {
      const n = matched.length;
      const colArr = isTagsSort ? undefined : store.rawColumns.get(sort.colId);
      const compMap = isTagsSort ? undefined : store.computedColumns.get(sort.colId);
      const sortType = sortCol?.type ?? 'text';

      // Build dense order array [0..n-1] to index into precomputed key arrays.
      const order = new Array<number>(n);
      for (let i = 0; i < n; i += 1) order[i] = i;

      if (sortType === 'currency' || sortType === 'number' || sortType === 'percentage') {
        const keys = new Float64Array(n);
        for (let i = 0; i < n; i += 1) {
          const r = matched[i];
          const comp = compMap?.get(store.rowIds[r]);
          const val = comp !== undefined ? comp : colArr ? colArr[r] ?? '' : '';
          keys[i] = parseNumericValue(val.replace(/%/g, ''));
        }
        order.sort((a, b) => {
          const ka = keys[a];
          const kb = keys[b];
          const na = Number.isNaN(ka);
          const nb = Number.isNaN(kb);
          if (na && nb) return matched[a] - matched[b];
          if (na) return 1; // Always push empty/invalid to the end.
          if (nb) return -1;
          if (ka !== kb) return (ka - kb) * dir;
          return matched[a] - matched[b];
        });
      } else if (sortType === 'date' || sortType === 'datetime') {
        const keys = new Float64Array(n);
        for (let i = 0; i < n; i += 1) {
          const r = matched[i];
          const comp = compMap?.get(store.rowIds[r]);
          const val = comp !== undefined ? comp : colArr ? colArr[r] ?? '' : '';
          keys[i] = parseDateValue(val);
        }
        order.sort((a, b) => {
          const ka = keys[a];
          const kb = keys[b];
          const na = Number.isNaN(ka);
          const nb = Number.isNaN(kb);
          if (na && nb) return matched[a] - matched[b];
          if (na) return 1;
          if (nb) return -1;
          if (ka !== kb) return (ka - kb) * dir;
          return matched[a] - matched[b];
        });
      } else {
        const keys = new Array<string>(n);
        for (let i = 0; i < n; i += 1) {
          const r = matched[i];
          const rowId = store.rowIds[r];
          if (isTagsSort) {
            keys[i] = getTagsSortString(store, rowId).toLowerCase();
          } else {
            const comp = compMap?.get(rowId);
            const val = comp !== undefined ? comp : colArr ? colArr[r] ?? '' : '';
            keys[i] = val.toLowerCase();
          }
        }
        order.sort((a, b) => {
          const ka = keys[a];
          const kb = keys[b];
          const ea = ka === '';
          const eb = kb === '';
          if (ea && eb) return matched[a] - matched[b];
          if (ea) return 1;
          if (eb) return -1;
          if (ka < kb) return -1 * dir;
          if (ka > kb) return 1 * dir;
          return matched[a] - matched[b];
        });
      }

      const sorted = new Int32Array(n);
      for (let i = 0; i < n; i += 1) {
        sorted[i] = matched[order[i]];
      }
      return {
        viewRowIndices: sorted,
        totalRowCount,
        matchedRowCount: n,
        activeSearch: searchNorm,
        sort,
      };
    }
  }

  return {
    viewRowIndices: Int32Array.from(matched),
    totalRowCount,
    matchedRowCount: matched.length,
    activeSearch: searchNorm,
    sort,
  };
}

/**
 * Sums numeric/currency values across a column (either all rows or a projected view).
 */
export function sumColumnNumeric(
  store: SpreadsheetStore,
  colId: string,
  viewRowIndices?: ArrayLike<number>
): number {
  const colArr = store.rawColumns.get(colId);
  if (!colArr) return 0;
  const compMap = store.computedColumns.get(colId);
  const count = viewRowIndices ? viewRowIndices.length : store.rowIds.length;
  let total = 0;

  for (let i = 0; i < count; i += 1) {
    const r = viewRowIndices ? viewRowIndices[i] : i;
    const comp = compMap?.get(store.rowIds[r]);
    const val = comp !== undefined ? comp : colArr[r] ?? '';
    const num = parseNumericValue(val);
    if (Number.isFinite(num)) total += num;
  }

  return total;
}

/**
 * Returns sorted unique non-empty values for a column (useful for filter menus).
 */
export function getDistinctColumnValues(
  store: SpreadsheetStore,
  colId: string,
  limit = 500
): string[] {
  const colArr = store.rawColumns.get(colId);
  if (!colArr) return [];
  const compMap = store.computedColumns.get(colId);
  const seen = new Set<string>();

  for (let r = 0; r < store.rowIds.length; r += 1) {
    const comp = compMap?.get(store.rowIds[r]);
    const val = comp !== undefined ? comp : colArr[r] ?? '';
    if (!val) continue;
    seen.add(val);
    if (seen.size >= limit) break;
  }

  return Array.from(seen).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  );
}
