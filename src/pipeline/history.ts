import type {
  CellComment,
  CellWrapMode,
  LeadTag,
  PipelineColumnMeta,
  PipelineRow,
  PipelineSheet,
  SpreadsheetStore,
} from './types.ts';
import {
  deleteColumn,
  deleteRowsById,
  insertColumn,
  insertRows,
  reorderColumns,
  reorderRows,
  setCellComments,
  setCellValue,
  setCellWrapping,
  setComputedCell,
  setRowTags,
  updateColumnMeta,
} from './model.ts';

export interface CellValueDelta {
  rowId: string;
  colId: string;
  before: string;
  after: string;
}

export interface RowSnapshotEntry {
  index: number;
  row: PipelineRow;
}

export interface CellWrapDelta {
  rowId: string;
  colId: string;
  before: CellWrapMode | undefined;
  after: CellWrapMode | undefined;
}

export interface ColumnValueEntry {
  rowId: string;
  value: string;
}

export type SheetOperation =
  | {
      type: 'setCells';
      changes: CellValueDelta[];
    }
  | {
      type: 'insertRows';
      entries: RowSnapshotEntry[];
    }
  | {
      type: 'deleteRows';
      entries: RowSnapshotEntry[];
    }
  | {
      type: 'moveRow';
      rowId: string;
      fromIndex: number;
      toIndex: number;
    }
  | {
      type: 'reorderRows';
      beforeOrder: string[];
      afterOrder: string[];
    }
  | {
      type: 'setRowTags';
      rowId: string;
      before: LeadTag[];
      after: LeadTag[];
    }
  | {
      type: 'setCellComments';
      rowId: string;
      colId: string;
      before: CellComment[];
      after: CellComment[];
    }
  | {
      type: 'setCellWrapping';
      changes: CellWrapDelta[];
    }
  | {
      type: 'insertColumn';
      index: number;
      column: PipelineColumnMeta;
      values?: ColumnValueEntry[];
      computed?: ColumnValueEntry[];
      comments?: Array<{ rowId: string; list: CellComment[] }>;
      wrapping?: Array<{ rowId: string; mode: CellWrapMode }>;
    }
  | {
      type: 'updateColumn';
      colId: string;
      before: PipelineColumnMeta;
      after: PipelineColumnMeta;
    }
  | {
      type: 'deleteColumn';
      index: number;
      column: PipelineColumnMeta;
      values: ColumnValueEntry[];
      computed?: ColumnValueEntry[];
      comments?: Array<{ rowId: string; list: CellComment[] }>;
      wrapping?: Array<{ rowId: string; mode: CellWrapMode }>;
    }
  | {
      type: 'moveColumn';
      colId: string;
      fromIndex: number;
      toIndex: number;
    }
  | {
      type: 'reorderColumns';
      beforeOrder: string[];
      afterOrder: string[];
    }
  | {
      type: 'batch';
      label: string;
      ops: SheetOperation[];
    };

export interface HistoryEntry {
  id: number;
  label: string;
  timestamp: number;
  op: SheetOperation;
}

export interface HistoryStack {
  undo: HistoryEntry[];
  redo: HistoryEntry[];
  maxEntries: number;
  nextId: number;
}

export const DEFAULT_MAX_HISTORY = 100;

function cloneTag(tag: LeadTag): LeadTag {
  return { id: tag.id, label: tag.label, color: tag.color };
}

function cloneComment(comment: CellComment): CellComment {
  return {
    id: comment.id,
    text: comment.text,
    author: comment.author,
    createdAt: comment.createdAt,
  };
}

function cloneColMeta(col: PipelineColumnMeta): PipelineColumnMeta {
  const out: PipelineColumnMeta = {
    id: col.id,
    label: col.label,
    type: col.type,
  };
  if (col.options !== undefined) out.options = [...col.options];
  if (col.width !== undefined) out.width = col.width;
  if (col.hidden !== undefined) out.hidden = col.hidden;
  if (col.frozen !== undefined) out.frozen = col.frozen;
  if (col.align !== undefined) out.align = col.align;
  if (col.permission !== undefined) out.permission = col.permission;
  if (col.defaultValue !== undefined) out.defaultValue = col.defaultValue;
  if (col.format !== undefined) out.format = { ...col.format };
  if (col.validation !== undefined) out.validation = { ...col.validation };
  return out;
}

function cloneRowDto(row: PipelineRow): PipelineRow {
  const copy: PipelineRow = {
    id: row.id,
    cells: { ...row.cells },
  };
  if (row.tags && row.tags.length > 0) {
    copy.tags = row.tags.map(cloneTag);
  }
  if (row.comments) {
    const keys = Object.keys(row.comments);
    if (keys.length > 0) {
      const comments: Record<string, CellComment[]> = {};
      for (let i = 0; i < keys.length; i += 1) {
        const list = row.comments[keys[i]];
        if (list && list.length > 0) comments[keys[i]] = list.map(cloneComment);
      }
      if (Object.keys(comments).length > 0) copy.comments = comments;
    }
  }
  if (row.wrapping) {
    const keys = Object.keys(row.wrapping);
    if (keys.length > 0) copy.wrapping = { ...row.wrapping };
  }
  return copy;
}

function isSameTags(a: readonly LeadTag[], b: readonly LeadTag[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].id !== b[i].id || a[i].label !== b[i].label || a[i].color !== b[i].color) {
      return false;
    }
  }
  return true;
}

function isSameComments(a: readonly CellComment[], b: readonly CellComment[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].id !== b[i].id ||
      a[i].text !== b[i].text ||
      a[i].author !== b[i].author ||
      a[i].createdAt !== b[i].createdAt
    ) {
      return false;
    }
  }
  return true;
}

function isSameColMeta(a: PipelineColumnMeta, b: PipelineColumnMeta): boolean {
  if (
    a.id !== b.id ||
    a.label !== b.label ||
    a.type !== b.type ||
    a.width !== b.width ||
    a.hidden !== b.hidden ||
    a.frozen !== b.frozen ||
    a.align !== b.align ||
    a.permission !== b.permission ||
    a.defaultValue !== b.defaultValue ||
    JSON.stringify(a.format ?? null) !== JSON.stringify(b.format ?? null) ||
    JSON.stringify(a.validation ?? null) !== JSON.stringify(b.validation ?? null)
  ) {
    return false;
  }
  const ao = a.options ?? [];
  const bo = b.options ?? [];
  if (ao.length !== bo.length) return false;
  for (let i = 0; i < ao.length; i += 1) {
    if (ao[i] !== bo[i]) return false;
  }
  return true;
}

export function isOperationEmpty(op: SheetOperation): boolean {
  switch (op.type) {
    case 'setCells':
      return op.changes.length === 0;
    case 'insertRows':
    case 'deleteRows':
      return op.entries.length === 0;
    case 'moveRow':
    case 'moveColumn':
      return op.fromIndex === op.toIndex;
    case 'reorderRows':
    case 'reorderColumns':
      if (op.beforeOrder.length !== op.afterOrder.length) return false;
      for (let i = 0; i < op.beforeOrder.length; i += 1) {
        if (op.beforeOrder[i] !== op.afterOrder[i]) return false;
      }
      return true;
    case 'setRowTags':
      return isSameTags(op.before, op.after);
    case 'setCellComments':
      return isSameComments(op.before, op.after);
    case 'setCellWrapping':
      return op.changes.length === 0;
    case 'updateColumn':
      return isSameColMeta(op.before, op.after);
    case 'insertColumn':
    case 'deleteColumn':
      return false;
    case 'batch':
      return op.ops.length === 0 || op.ops.every(isOperationEmpty);
  }
}

export function createHistoryStack(maxEntries = DEFAULT_MAX_HISTORY): HistoryStack {
  return {
    undo: [],
    redo: [],
    maxEntries: Math.max(1, maxEntries),
    nextId: 1,
  };
}

/**
 * Records a reversible delta operation onto the undo stack and clears redo history.
 */
export function recordOperation(
  stack: HistoryStack,
  op: SheetOperation,
  label?: string,
  timestamp = Date.now()
): HistoryStack {
  if (isOperationEmpty(op)) return stack;
  const entry: HistoryEntry = {
    id: stack.nextId,
    label: label ?? (op.type === 'batch' ? op.label : op.type),
    timestamp,
    op,
  };
  const nextUndo =
    stack.undo.length >= stack.maxEntries
      ? [...stack.undo.slice(stack.undo.length - stack.maxEntries + 1), entry]
      : [...stack.undo, entry];
  return {
    undo: nextUndo,
    redo: [],
    maxEntries: stack.maxEntries,
    nextId: stack.nextId + 1,
  };
}

/**
 * Pops the latest undo entry and moves it onto the redo stack.
 */
export function popUndo(
  stack: HistoryStack
): { stack: HistoryStack; entry: HistoryEntry | null } {
  if (stack.undo.length === 0) return { stack, entry: null };
  const entry = stack.undo[stack.undo.length - 1];
  const nextRedo =
    stack.redo.length >= stack.maxEntries
      ? [...stack.redo.slice(stack.redo.length - stack.maxEntries + 1), entry]
      : [...stack.redo, entry];
  return {
    stack: {
      ...stack,
      undo: stack.undo.slice(0, -1),
      redo: nextRedo,
    },
    entry,
  };
}

/**
 * Pops the latest redo entry and moves it back onto the undo stack.
 */
export function popRedo(
  stack: HistoryStack
): { stack: HistoryStack; entry: HistoryEntry | null } {
  if (stack.redo.length === 0) return { stack, entry: null };
  const entry = stack.redo[stack.redo.length - 1];
  const nextUndo =
    stack.undo.length >= stack.maxEntries
      ? [...stack.undo.slice(stack.undo.length - stack.maxEntries + 1), entry]
      : [...stack.undo, entry];
  return {
    stack: {
      ...stack,
      undo: nextUndo,
      redo: stack.redo.slice(0, -1),
    },
    entry,
  };
}

/**
 * Computes the exact algebraic inverse of any SheetOperation.
 */
export function invertOperation(op: SheetOperation): SheetOperation {
  switch (op.type) {
    case 'setCells':
      return {
        type: 'setCells',
        changes: op.changes
          .slice()
          .reverse()
          .map((c) => ({
            rowId: c.rowId,
            colId: c.colId,
            before: c.after,
            after: c.before,
          })),
      };
    case 'insertRows':
      return {
        type: 'deleteRows',
        entries: op.entries.map((e) => ({ index: e.index, row: cloneRowDto(e.row) })),
      };
    case 'deleteRows':
      return {
        type: 'insertRows',
        entries: op.entries.map((e) => ({ index: e.index, row: cloneRowDto(e.row) })),
      };
    case 'moveRow':
      return {
        type: 'moveRow',
        rowId: op.rowId,
        fromIndex: op.toIndex,
        toIndex: op.fromIndex,
      };
    case 'reorderRows':
      return {
        type: 'reorderRows',
        beforeOrder: [...op.afterOrder],
        afterOrder: [...op.beforeOrder],
      };
    case 'setRowTags':
      return {
        type: 'setRowTags',
        rowId: op.rowId,
        before: op.after.map(cloneTag),
        after: op.before.map(cloneTag),
      };
    case 'setCellComments':
      return {
        type: 'setCellComments',
        rowId: op.rowId,
        colId: op.colId,
        before: op.after.map(cloneComment),
        after: op.before.map(cloneComment),
      };
    case 'setCellWrapping':
      return {
        type: 'setCellWrapping',
        changes: op.changes.map((c) => ({
          rowId: c.rowId,
          colId: c.colId,
          before: c.after,
          after: c.before,
        })),
      };
    case 'insertColumn':
      return {
        type: 'deleteColumn',
        index: op.index,
        column: cloneColMeta(op.column),
        values: op.values ? op.values.map((v) => ({ ...v })) : [],
        ...(op.computed ? { computed: op.computed.map((v) => ({ ...v })) } : {}),
        ...(op.comments
          ? { comments: op.comments.map((c) => ({ rowId: c.rowId, list: c.list.map(cloneComment) })) }
          : {}),
        ...(op.wrapping ? { wrapping: op.wrapping.map((w) => ({ ...w })) } : {}),
      };
    case 'deleteColumn':
      return {
        type: 'insertColumn',
        index: op.index,
        column: cloneColMeta(op.column),
        values: op.values.map((v) => ({ ...v })),
        ...(op.computed ? { computed: op.computed.map((v) => ({ ...v })) } : {}),
        ...(op.comments
          ? { comments: op.comments.map((c) => ({ rowId: c.rowId, list: c.list.map(cloneComment) })) }
          : {}),
        ...(op.wrapping ? { wrapping: op.wrapping.map((w) => ({ ...w })) } : {}),
      };
    case 'updateColumn':
      return {
        type: 'updateColumn',
        colId: op.colId,
        before: cloneColMeta(op.after),
        after: cloneColMeta(op.before),
      };
    case 'moveColumn':
      return {
        type: 'moveColumn',
        colId: op.colId,
        fromIndex: op.toIndex,
        toIndex: op.fromIndex,
      };
    case 'reorderColumns':
      return {
        type: 'reorderColumns',
        beforeOrder: [...op.afterOrder],
        afterOrder: [...op.beforeOrder],
      };
    case 'batch':
      return {
        type: 'batch',
        label: op.label,
        ops: op.ops.slice().reverse().map(invertOperation),
      };
  }
}

/**
 * Applies a SheetOperation directly to the columnar SpreadsheetStore in-place.
 */
export function applyOperationToStore(
  store: SpreadsheetStore,
  op: SheetOperation
): void {
  switch (op.type) {
    case 'setCells':
      for (let i = 0; i < op.changes.length; i += 1) {
        const c = op.changes[i];
        setCellValue(store, c.rowId, c.colId, c.after);
      }
      return;
    case 'insertRows': {
      // Sort ascending by target index so every row lands at its exact original slot.
      const sorted = op.entries.slice().sort((a, b) => a.index - b.index);
      for (let i = 0; i < sorted.length; i += 1) {
        insertRows(store, sorted[i].index, [cloneRowDto(sorted[i].row)]);
      }
      return;
    }
    case 'deleteRows': {
      const ids = new Set<string>();
      for (let i = 0; i < op.entries.length; i += 1) ids.add(op.entries[i].row.id);
      deleteRowsById(store, ids);
      return;
    }
    case 'moveRow': {
      const curIdx = store.rowIndexById.get(op.rowId);
      if (curIdx === undefined) return;
      const targetIdx = Math.max(0, Math.min(store.rowIds.length - 1, op.toIndex));
      if (curIdx === targetIdx) return;
      const nextOrder = store.rowIds.slice();
      const [moved] = nextOrder.splice(curIdx, 1);
      nextOrder.splice(targetIdx, 0, moved);
      reorderRows(store, nextOrder);
      return;
    }
    case 'reorderRows':
      reorderRows(store, op.afterOrder);
      return;
    case 'setRowTags':
      setRowTags(store, op.rowId, op.after);
      return;
    case 'setCellComments':
      setCellComments(store, op.rowId, op.colId, op.after);
      return;
    case 'setCellWrapping':
      for (let i = 0; i < op.changes.length; i += 1) {
        const c = op.changes[i];
        setCellWrapping(store, c.rowId, c.colId, c.after);
      }
      return;
    case 'insertColumn': {
      const initVals =
        op.values && op.values.length > 0
          ? new Map(op.values.map((v) => [v.rowId, v.value]))
          : undefined;
      insertColumn(store, op.index, cloneColMeta(op.column), initVals);
      if (op.computed) {
        for (let i = 0; i < op.computed.length; i += 1) {
          setComputedCell(store, op.computed[i].rowId, op.column.id, op.computed[i].value);
        }
      }
      if (op.comments) {
        for (let i = 0; i < op.comments.length; i += 1) {
          setCellComments(store, op.comments[i].rowId, op.column.id, op.comments[i].list);
        }
      }
      if (op.wrapping) {
        for (let i = 0; i < op.wrapping.length; i += 1) {
          setCellWrapping(store, op.wrapping[i].rowId, op.column.id, op.wrapping[i].mode);
        }
      }
      return;
    }
    case 'updateColumn':
      updateColumnMeta(store, op.colId, op.after);
      return;
    case 'deleteColumn':
      deleteColumn(store, op.column.id);
      return;
    case 'moveColumn': {
      const curIdx = store.columnIndexById.get(op.colId);
      if (curIdx === undefined) return;
      const targetIdx = Math.max(0, Math.min(store.columns.length - 1, op.toIndex));
      if (curIdx === targetIdx) return;
      const nextOrder = store.columns.map((c) => c.id);
      const [moved] = nextOrder.splice(curIdx, 1);
      nextOrder.splice(targetIdx, 0, moved);
      reorderColumns(store, nextOrder);
      return;
    }
    case 'reorderColumns':
      reorderColumns(store, op.afterOrder);
      return;
    case 'batch':
      for (let i = 0; i < op.ops.length; i += 1) {
        applyOperationToStore(store, op.ops[i]);
      }
      return;
  }
}

/**
 * Purely applies a SheetOperation to a legacy PipelineSheet DTO,
 * preserving object identity for every untouched row and column.
 */
export function applyOperationToSheet(
  sheet: PipelineSheet,
  op: SheetOperation
): PipelineSheet {
  switch (op.type) {
    case 'setCells': {
      if (op.changes.length === 0) return sheet;
      const byRow = new Map<string, Map<string, string>>();
      for (let i = 0; i < op.changes.length; i += 1) {
        const c = op.changes[i];
        let map = byRow.get(c.rowId);
        if (!map) {
          map = new Map<string, string>();
          byRow.set(c.rowId, map);
        }
        map.set(c.colId, c.after);
      }
      let changed = false;
      const nextRows = sheet.rows.map((row) => {
        const patch = byRow.get(row.id);
        if (!patch) return row;
        const nextCells = { ...row.cells };
        let rowChanged = false;
        for (const [colId, val] of patch) {
          if ((nextCells[colId] ?? '') !== val) {
            nextCells[colId] = val;
            rowChanged = true;
          }
        }
        if (!rowChanged) return row;
        changed = true;
        return { ...row, cells: nextCells };
      });
      return changed ? { ...sheet, rows: nextRows } : sheet;
    }
    case 'insertRows': {
      if (op.entries.length === 0) return sheet;
      const existing = new Set(sheet.rows.map((r) => r.id));
      const nextRows = sheet.rows.slice();
      const sorted = op.entries.slice().sort((a, b) => a.index - b.index);
      let changed = false;
      for (let i = 0; i < sorted.length; i += 1) {
        const { index, row } = sorted[i];
        if (existing.has(row.id)) continue;
        const clamped = Math.max(0, Math.min(nextRows.length, index));
        nextRows.splice(clamped, 0, cloneRowDto(row));
        existing.add(row.id);
        changed = true;
      }
      return changed ? { ...sheet, rows: nextRows } : sheet;
    }
    case 'deleteRows': {
      if (op.entries.length === 0) return sheet;
      const ids = new Set(op.entries.map((e) => e.row.id));
      const nextRows = sheet.rows.filter((r) => !ids.has(r.id));
      return nextRows.length === sheet.rows.length
        ? sheet
        : { ...sheet, rows: nextRows };
    }
    case 'moveRow': {
      const curIdx = sheet.rows.findIndex((r) => r.id === op.rowId);
      if (curIdx < 0) return sheet;
      const targetIdx = Math.max(0, Math.min(sheet.rows.length - 1, op.toIndex));
      if (curIdx === targetIdx) return sheet;
      const nextRows = sheet.rows.slice();
      const [moved] = nextRows.splice(curIdx, 1);
      nextRows.splice(targetIdx, 0, moved);
      return { ...sheet, rows: nextRows };
    }
    case 'reorderRows': {
      const byId = new Map<string, PipelineRow>();
      for (let i = 0; i < sheet.rows.length; i += 1) {
        byId.set(sheet.rows[i].id, sheet.rows[i]);
      }
      const nextRows: PipelineRow[] = [];
      const used = new Set<string>();
      for (let i = 0; i < op.afterOrder.length; i += 1) {
        const id = op.afterOrder[i];
        const row = byId.get(id);
        if (row && !used.has(id)) {
          used.add(id);
          nextRows.push(row);
        }
      }
      for (let i = 0; i < sheet.rows.length; i += 1) {
        if (!used.has(sheet.rows[i].id)) nextRows.push(sheet.rows[i]);
      }
      return { ...sheet, rows: nextRows };
    }
    case 'setRowTags': {
      let changed = false;
      const nextRows = sheet.rows.map((row) => {
        if (row.id !== op.rowId) return row;
        changed = true;
        if (op.after.length === 0) {
          const { tags: _removed, ...rest } = row;
          return rest;
        }
        return { ...row, tags: op.after.map(cloneTag) };
      });
      return changed ? { ...sheet, rows: nextRows } : sheet;
    }
    case 'setCellComments': {
      let changed = false;
      const nextRows = sheet.rows.map((row) => {
        if (row.id !== op.rowId) return row;
        changed = true;
        const nextComments: Record<string, CellComment[]> = {
          ...(row.comments ?? {}),
        };
        if (op.after.length === 0) {
          delete nextComments[op.colId];
        } else {
          nextComments[op.colId] = op.after.map(cloneComment);
        }
        if (Object.keys(nextComments).length === 0) {
          const { comments: _removed, ...rest } = row;
          return rest;
        }
        return { ...row, comments: nextComments };
      });
      return changed ? { ...sheet, rows: nextRows } : sheet;
    }
    case 'setCellWrapping': {
      if (op.changes.length === 0) return sheet;
      const byRow = new Map<string, CellWrapDelta[]>();
      for (let i = 0; i < op.changes.length; i += 1) {
        const c = op.changes[i];
        const list = byRow.get(c.rowId);
        if (list) list.push(c);
        else byRow.set(c.rowId, [c]);
      }
      let changed = false;
      const nextRows = sheet.rows.map((row) => {
        const patches = byRow.get(row.id);
        if (!patches) return row;
        changed = true;
        const nextWrap: Record<string, CellWrapMode> = {
          ...(row.wrapping ?? {}),
        };
        for (let i = 0; i < patches.length; i += 1) {
          const p = patches[i];
          if (p.after === undefined) delete nextWrap[p.colId];
          else nextWrap[p.colId] = p.after;
        }
        if (Object.keys(nextWrap).length === 0) {
          const { wrapping: _removed, ...rest } = row;
          return rest;
        }
        return { ...row, wrapping: nextWrap };
      });
      return changed ? { ...sheet, rows: nextRows } : sheet;
    }
    case 'insertColumn': {
      if (sheet.columns.some((c) => c.id === op.column.id)) return sheet;
      const nextCols = sheet.columns.slice();
      const clamped = Math.max(0, Math.min(nextCols.length, op.index));
      nextCols.splice(clamped, 0, cloneColMeta(op.column));
      const valMap = op.values
        ? new Map(op.values.map((v) => [v.rowId, v.value]))
        : null;
      const commentMap = op.comments
        ? new Map(op.comments.map((c) => [c.rowId, c.list]))
        : null;
      const wrapMap = op.wrapping
        ? new Map(op.wrapping.map((w) => [w.rowId, w.mode]))
        : null;
      const nextRows = sheet.rows.map((row) => {
        const nextRow: PipelineRow = {
          ...row,
          cells: {
            ...row.cells,
            [op.column.id]: valMap?.get(row.id) ?? '',
          },
        };
        const cList = commentMap?.get(row.id);
        if (cList && cList.length > 0) {
          nextRow.comments = {
            ...(row.comments ?? {}),
            [op.column.id]: cList.map(cloneComment),
          };
        }
        const mode = wrapMap?.get(row.id);
        if (mode !== undefined) {
          nextRow.wrapping = {
            ...(row.wrapping ?? {}),
            [op.column.id]: mode,
          };
        }
        return nextRow;
      });
      return { ...sheet, columns: nextCols, rows: nextRows };
    }
    case 'updateColumn': {
      let changed = false;
      const nextCols = sheet.columns.map((c) => {
        if (c.id !== op.colId) return c;
        changed = true;
        return cloneColMeta(op.after);
      });
      return changed ? { ...sheet, columns: nextCols } : sheet;
    }
    case 'deleteColumn': {
      const colIdx = sheet.columns.findIndex((c) => c.id === op.column.id);
      if (colIdx < 0) return sheet;
      const nextCols = sheet.columns.filter((c) => c.id !== op.column.id);
      const nextRows = sheet.rows.map((row) => {
        const nextCells = { ...row.cells };
        delete nextCells[op.column.id];
        const nextRow: PipelineRow = { ...row, cells: nextCells };
        if (row.comments && op.column.id in row.comments) {
          const nextComments = { ...row.comments };
          delete nextComments[op.column.id];
          if (Object.keys(nextComments).length === 0) delete nextRow.comments;
          else nextRow.comments = nextComments;
        }
        if (row.wrapping && op.column.id in row.wrapping) {
          const nextWrap = { ...row.wrapping };
          delete nextWrap[op.column.id];
          if (Object.keys(nextWrap).length === 0) delete nextRow.wrapping;
          else nextRow.wrapping = nextWrap;
        }
        return nextRow;
      });
      return { ...sheet, columns: nextCols, rows: nextRows };
    }
    case 'moveColumn': {
      const curIdx = sheet.columns.findIndex((c) => c.id === op.colId);
      if (curIdx < 0) return sheet;
      const targetIdx = Math.max(0, Math.min(sheet.columns.length - 1, op.toIndex));
      if (curIdx === targetIdx) return sheet;
      const nextCols = sheet.columns.slice();
      const [moved] = nextCols.splice(curIdx, 1);
      nextCols.splice(targetIdx, 0, moved);
      return { ...sheet, columns: nextCols };
    }
    case 'reorderColumns': {
      const byId = new Map(sheet.columns.map((c) => [c.id, c]));
      const nextCols: PipelineColumnMeta[] = [];
      const used = new Set<string>();
      for (let i = 0; i < op.afterOrder.length; i += 1) {
        const col = byId.get(op.afterOrder[i]);
        if (col && !used.has(col.id)) {
          used.add(col.id);
          nextCols.push(col);
        }
      }
      for (let i = 0; i < sheet.columns.length; i += 1) {
        if (!used.has(sheet.columns[i].id)) nextCols.push(sheet.columns[i]);
      }
      return { ...sheet, columns: nextCols };
    }
    case 'batch': {
      let cur = sheet;
      for (let i = 0; i < op.ops.length; i += 1) {
        cur = applyOperationToSheet(cur, op.ops[i]);
      }
      return cur;
    }
  }
}

/**
 * Computes a minimal delta SheetOperation between two sheet states without deep-cloning
 * unchanged rows. Ideal for legacy handlers that produce a new PipelineSheet state.
 */
export function diffSheetsToOperation(
  before: { columns: readonly PipelineColumnMeta[]; rows: readonly PipelineRow[] },
  after: { columns: readonly PipelineColumnMeta[]; rows: readonly PipelineRow[] },
  label: string
): SheetOperation | null {
  const ops: SheetOperation[] = [];

  // 1. Column changes
  if (before.columns !== after.columns) {
    const beforeColMap = new Map(before.columns.map((c, idx) => [c.id, { col: c, idx }]));
    const afterColMap = new Map(after.columns.map((c, idx) => [c.id, { col: c, idx }]));

    for (let i = 0; i < before.columns.length; i += 1) {
      const col = before.columns[i];
      if (!afterColMap.has(col.id)) {
        const values: ColumnValueEntry[] = [];
        const comments: Array<{ rowId: string; list: CellComment[] }> = [];
        const wrapping: Array<{ rowId: string; mode: CellWrapMode }> = [];
        for (let r = 0; r < before.rows.length; r += 1) {
          const row = before.rows[r];
          const val = row.cells[col.id];
          if (val) values.push({ rowId: row.id, value: val });
          const cList = row.comments?.[col.id];
          if (cList && cList.length > 0) {
            comments.push({ rowId: row.id, list: cList.map(cloneComment) });
          }
          const mode = row.wrapping?.[col.id];
          if (mode !== undefined) wrapping.push({ rowId: row.id, mode });
        }
        ops.push({
          type: 'deleteColumn',
          index: i,
          column: cloneColMeta(col),
          values,
          ...(comments.length > 0 ? { comments } : {}),
          ...(wrapping.length > 0 ? { wrapping } : {}),
        });
      }
    }

    for (let i = 0; i < after.columns.length; i += 1) {
      const col = after.columns[i];
      const prev = beforeColMap.get(col.id);
      if (!prev) {
        const values: ColumnValueEntry[] = [];
        for (let r = 0; r < after.rows.length; r += 1) {
          const val = after.rows[r].cells[col.id];
          if (val) values.push({ rowId: after.rows[r].id, value: val });
        }
        ops.push({
          type: 'insertColumn',
          index: i,
          column: cloneColMeta(col),
          ...(values.length > 0 ? { values } : {}),
        });
      } else if (!isSameColMeta(prev.col, col)) {
        ops.push({
          type: 'updateColumn',
          colId: col.id,
          before: cloneColMeta(prev.col),
          after: cloneColMeta(col),
        });
      }
    }

    // Check column ordering for shared columns
    const beforeShared = before.columns
      .filter((c) => afterColMap.has(c.id))
      .map((c) => c.id);
    const afterShared = after.columns
      .filter((c) => beforeColMap.has(c.id))
      .map((c) => c.id);
    if (
      beforeShared.length === afterShared.length &&
      beforeShared.some((id, idx) => id !== afterShared[idx])
    ) {
      ops.push({
        type: 'reorderColumns',
        beforeOrder: beforeShared,
        afterOrder: afterShared,
      });
    }
  }

  // 2. Row changes
  if (before.rows !== after.rows) {
    const beforeRowMap = new Map<string, { row: PipelineRow; idx: number }>();
    for (let i = 0; i < before.rows.length; i += 1) {
      beforeRowMap.set(before.rows[i].id, { row: before.rows[i], idx: i });
    }
    const afterRowMap = new Map<string, { row: PipelineRow; idx: number }>();
    for (let i = 0; i < after.rows.length; i += 1) {
      afterRowMap.set(after.rows[i].id, { row: after.rows[i], idx: i });
    }

    const deletedEntries: RowSnapshotEntry[] = [];
    for (let i = 0; i < before.rows.length; i += 1) {
      const r = before.rows[i];
      if (!afterRowMap.has(r.id)) {
        deletedEntries.push({ index: i, row: cloneRowDto(r) });
      }
    }
    if (deletedEntries.length > 0) {
      ops.push({ type: 'deleteRows', entries: deletedEntries });
    }

    const insertedEntries: RowSnapshotEntry[] = [];
    const cellChanges: CellValueDelta[] = [];
    const wrapChanges: CellWrapDelta[] = [];
    const sharedAfterOrder: string[] = [];
    const sharedBeforeOrder: string[] = [];

    for (let i = 0; i < before.rows.length; i += 1) {
      if (afterRowMap.has(before.rows[i].id)) {
        sharedBeforeOrder.push(before.rows[i].id);
      }
    }

    for (let i = 0; i < after.rows.length; i += 1) {
      const afterRow = after.rows[i];
      const prevEntry = beforeRowMap.get(afterRow.id);
      if (!prevEntry) {
        insertedEntries.push({ index: i, row: cloneRowDto(afterRow) });
        continue;
      }
      sharedAfterOrder.push(afterRow.id);

      // Fast pointer-equality skip for untouched rows
      const beforeRow = prevEntry.row;
      if (beforeRow === afterRow) continue;

      // Cells diff
      if (beforeRow.cells !== afterRow.cells) {
        const allKeys = new Set([
          ...Object.keys(beforeRow.cells),
          ...Object.keys(afterRow.cells),
        ]);
        for (const colId of allKeys) {
          const bVal = beforeRow.cells[colId] ?? '';
          const aVal = afterRow.cells[colId] ?? '';
          if (bVal !== aVal) {
            cellChanges.push({ rowId: afterRow.id, colId, before: bVal, after: aVal });
          }
        }
      }

      // Tags diff
      if (beforeRow.tags !== afterRow.tags) {
        const bTags = beforeRow.tags ?? [];
        const aTags = afterRow.tags ?? [];
        if (!isSameTags(bTags, aTags)) {
          ops.push({
            type: 'setRowTags',
            rowId: afterRow.id,
            before: bTags.map(cloneTag),
            after: aTags.map(cloneTag),
          });
        }
      }

      // Comments diff
      if (beforeRow.comments !== afterRow.comments) {
        const bMap = beforeRow.comments ?? {};
        const aMap = afterRow.comments ?? {};
        const allColIds = new Set([...Object.keys(bMap), ...Object.keys(aMap)]);
        for (const colId of allColIds) {
          const bList = bMap[colId] ?? [];
          const aList = aMap[colId] ?? [];
          if (!isSameComments(bList, aList)) {
            ops.push({
              type: 'setCellComments',
              rowId: afterRow.id,
              colId,
              before: bList.map(cloneComment),
              after: aList.map(cloneComment),
            });
          }
        }
      }

      // Wrapping diff
      if (beforeRow.wrapping !== afterRow.wrapping) {
        const bMap = beforeRow.wrapping ?? {};
        const aMap = afterRow.wrapping ?? {};
        const allColIds = new Set([...Object.keys(bMap), ...Object.keys(aMap)]);
        for (const colId of allColIds) {
          if (bMap[colId] !== aMap[colId]) {
            wrapChanges.push({
              rowId: afterRow.id,
              colId,
              before: bMap[colId],
              after: aMap[colId],
            });
          }
        }
      }
    }

    if (cellChanges.length > 0) {
      ops.push({ type: 'setCells', changes: cellChanges });
    }
    if (wrapChanges.length > 0) {
      ops.push({ type: 'setCellWrapping', changes: wrapChanges });
    }
    if (insertedEntries.length > 0) {
      ops.push({ type: 'insertRows', entries: insertedEntries });
    }

    if (
      sharedBeforeOrder.length === sharedAfterOrder.length &&
      sharedBeforeOrder.some((id, idx) => id !== sharedAfterOrder[idx])
    ) {
      ops.push({
        type: 'reorderRows',
        beforeOrder: sharedBeforeOrder,
        afterOrder: sharedAfterOrder,
      });
    }
  }

  if (ops.length === 0) return null;
  if (ops.length === 1) return ops[0];
  return { type: 'batch', label, ops };
}

/**
 * Rough serialized size estimate (bytes) of an operation for diagnostics and scale tests.
 */
export function estimateOperationBytes(op: SheetOperation): number {
  return JSON.stringify(op).length;
}
