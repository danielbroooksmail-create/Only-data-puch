import type {
  CellComment,
  CellWrapMode,
  ColumnPermissionMode,
  PipelineColumn,
  PipelineRow,
  PipelineSheet,
} from '../src/types/management.ts';
import type { SheetOperation } from '../src/pipeline/history.ts';
import type { AppRole } from './auth.ts';

export class PermissionError extends Error {
  readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'PermissionError';
  }
}

export function isAdminRole(role: AppRole): boolean {
  return role === 'Admin';
}

export function canEditPipelineRole(role: AppRole): boolean {
  return role === 'Admin' || role === 'Editor';
}

export type EffectivePipelineAccessLevel = 'Private' | 'Shared' | 'Company-wide';

export function normalizePipelineAccessLevel(raw?: string): EffectivePipelineAccessLevel {
  if (raw === 'Private' || raw === 'Shared' || raw === 'Company-wide') {
    return raw;
  }
  // Pre-existing legacy sheets without an explicit accessLevel remain accessible company-wide
  return 'Company-wide';
}

export function formatPipelineAccessPermission(
  accessLevel: EffectivePipelineAccessLevel,
  role?: AppRole
): string {
  const base =
    accessLevel === 'Private'
      ? 'Creator & Owner/Admin only'
      : accessLevel === 'Shared'
        ? 'Creator, Owner/Admin & assigned users'
        : 'All authorized employees';
  if (!role) return base;
  if (role === 'Admin') return `${base} (Full access)`;
  if (role === 'Editor') return `${base} (Edit & send)`;
  return `${base} (Read-only)`;
}

export function canAccessPipeline(
  sheet: Pick<PipelineSheet, 'accessLevel' | 'createdByUserId' | 'assignedUserIds'>,
  user: { id: string; role: AppRole }
): boolean {
  if (isAdminRole(user.role)) return true;
  const level = normalizePipelineAccessLevel(sheet.accessLevel);
  if (level === 'Company-wide') return true;
  if (sheet.createdByUserId && sheet.createdByUserId === user.id) return true;
  if (level === 'Shared' && Array.isArray(sheet.assignedUserIds)) {
    return sheet.assignedUserIds.includes(user.id);
  }
  return false;
}

export function canManagePipelineAccess(
  sheet: Pick<PipelineSheet, 'createdByUserId'>,
  user: { id: string; role: AppRole }
): boolean {
  if (isAdminRole(user.role)) return true;
  return Boolean(sheet.createdByUserId && sheet.createdByUserId === user.id);
}

export function getEffectiveColumnPermission(
  col: Pick<PipelineColumn, 'permission' | 'hidden'>
): ColumnPermissionMode {
  if (col.permission === 'hidden' || col.permission === 'readonly' || col.permission === 'editable') {
    return col.permission;
  }
  return col.hidden ? 'hidden' : 'editable';
}

export function getHiddenColumnIdSet(
  sheet: Pick<PipelineSheet, 'columns'>,
  role: AppRole
): Set<string> {
  const hidden = new Set<string>();
  if (role === 'Admin') return hidden;
  for (const col of sheet.columns) {
    if (getEffectiveColumnPermission(col) === 'hidden') {
      hidden.add(col.id);
    }
  }
  return hidden;
}

export function getReadOnlyColumnIdSet(
  sheet: Pick<PipelineSheet, 'columns'>,
  role: AppRole
): Set<string> {
  const readonly = new Set<string>();
  if (role === 'Admin') return readonly;
  for (const col of sheet.columns) {
    const perm = getEffectiveColumnPermission(col);
    if (role === 'Viewer' || perm === 'readonly' || perm === 'hidden') {
      readonly.add(col.id);
    }
  }
  return readonly;
}

/**
 * Strips hidden columns, cell values, comments, and wrapping before JSON serialization
 * so unauthorized roles never receive restricted field data over the wire.
 */
export function sanitizeSheetForRole(
  sheet: PipelineSheet,
  role: AppRole
): PipelineSheet {
  if (role === 'Admin') return sheet;
  const hiddenIds = getHiddenColumnIdSet(sheet, role);
  if (hiddenIds.size === 0) return sheet;

  const visibleColumns = sheet.columns.filter((c) => !hiddenIds.has(c.id));
  const sanitizedRows: PipelineRow[] = sheet.rows.map((row) => {
    const cells: Record<string, string> = {};
    for (const [colId, val] of Object.entries(row.cells)) {
      if (!hiddenIds.has(colId)) {
        cells[colId] = val;
      }
    }
    const nextRow: PipelineRow = { id: row.id, cells };
    if (row.tags && row.tags.length > 0) {
      nextRow.tags = row.tags;
    }
    if (row.comments) {
      const comments: Record<string, CellComment[]> = {};
      for (const [colId, list] of Object.entries(row.comments)) {
        if (!hiddenIds.has(colId)) comments[colId] = list;
      }
      if (Object.keys(comments).length > 0) nextRow.comments = comments;
    }
    if (row.wrapping) {
      const wrapping: Record<string, CellWrapMode> = {};
      for (const [colId, mode] of Object.entries(row.wrapping)) {
        if (!hiddenIds.has(colId)) wrapping[colId] = mode;
      }
      if (Object.keys(wrapping).length > 0) nextRow.wrapping = wrapping;
    }
    return nextRow;
  });

  return {
    ...sheet,
    columns: visibleColumns,
    rows: sanitizedRows,
  };
}

/**
 * Computes currency column totals strictly over columns visible to the caller's role.
 */
export function computeCurrencyTotalForRole(
  sheet: PipelineSheet,
  role: AppRole
): number | undefined {
  const hiddenIds = getHiddenColumnIdSet(sheet, role);
  const currencyCols = sheet.columns.filter(
    (c) => c.type === 'currency' && !hiddenIds.has(c.id)
  );
  if (currencyCols.length === 0) return undefined;
  let total = 0;
  for (const row of sheet.rows) {
    for (const col of currencyCols) {
      const raw = row.cells[col.id];
      if (!raw) continue;
      const num = Number(String(raw).replace(/[^0-9.-]/g, ''));
      if (Number.isFinite(num)) total += num;
    }
  }
  return total;
}

/**
 * Computes sales overview metrics strictly over fields visible to the caller's role.
 */
export function computeSalesOverviewMetricsForRole(
  salesSheet: PipelineSheet | undefined,
  role: AppRole
): {
  openPipelineValue: number;
  openPipelineCount: number;
  closedWonValue: number;
  closedWonCount: number;
  stageBreakdown: Array<{ stage: string; deals: number; value: number }>;
} {
  const stages = ['Qualification', 'Proposal', 'Negotiation', 'Closed Won', 'At Risk'];
  if (!salesSheet) {
    return {
      openPipelineValue: 0,
      openPipelineCount: 0,
      closedWonValue: 0,
      closedWonCount: 0,
      stageBreakdown: stages.map((stage) => ({ stage, deals: 0, value: 0 })),
    };
  }
  const hiddenIds = getHiddenColumnIdSet(salesSheet, role);
  const stageVisible = !hiddenIds.has('stage');
  const dealSizeVisible = !hiddenIds.has('dealSize');

  if (!stageVisible) {
    return {
      openPipelineValue: 0,
      openPipelineCount: 0,
      closedWonValue: 0,
      closedWonCount: 0,
      stageBreakdown: stages.map((stage) => ({ stage, deals: 0, value: 0 })),
    };
  }

  const rows = salesSheet.rows;
  const stageBreakdown = stages.map((stage) => {
    const matching = rows.filter((row) => row.cells.stage === stage);
    return {
      stage,
      deals: matching.length,
      value: dealSizeVisible
        ? matching.reduce((sum, row) => sum + (Number(row.cells.dealSize) || 0), 0)
        : 0,
    };
  });

  const openRows = rows.filter((row) => row.cells.stage !== 'Closed Won');
  const wonRows = rows.filter((row) => row.cells.stage === 'Closed Won');

  return {
    openPipelineValue: dealSizeVisible
      ? openRows.reduce((sum, row) => sum + (Number(row.cells.dealSize) || 0), 0)
      : 0,
    openPipelineCount: openRows.length,
    closedWonValue: dealSizeVisible
      ? wonRows.reduce((sum, row) => sum + (Number(row.cells.dealSize) || 0), 0)
      : 0,
    closedWonCount: wonRows.length,
    stageBreakdown,
  };
}

/**
 * Validates that a list of delta commit operations is permitted for the caller's role
 * and respects column-level editable / readonly / hidden rules.
 */
export function assertOperationsAllowedForRole(
  sheet: PipelineSheet,
  operations: readonly SheetOperation[],
  role: AppRole
): void {
  if (role === 'Admin') return;
  if (role === 'Viewer') {
    throw new PermissionError('Viewer role has read-only access and cannot modify pipeline sheets.');
  }

  const hiddenIds = getHiddenColumnIdSet(sheet, role);
  const readonlyIds = getReadOnlyColumnIdSet(sheet, role);

  for (const op of operations) {
    switch (op.type) {
      case 'insertColumn':
      case 'deleteColumn':
      case 'moveColumn':
      case 'reorderColumns':
        throw new PermissionError('Only Admin users can add, delete, or reorder columns.');
      case 'updateColumn': {
        if (hiddenIds.has(op.colId) || readonlyIds.has(op.colId)) {
          throw new PermissionError('You do not have permission to modify this column.');
        }
        if (
          op.before.permission !== op.after.permission ||
          op.before.hidden !== op.after.hidden ||
          op.before.type !== op.after.type ||
          op.before.label !== op.after.label ||
          JSON.stringify(op.before.options ?? null) !== JSON.stringify(op.after.options ?? null)
        ) {
          throw new PermissionError('Only Admin users can change column schema, options, or permissions.');
        }
        break;
      }
      case 'setCells':
        for (const change of op.changes) {
          if (hiddenIds.has(change.colId) || readonlyIds.has(change.colId)) {
            throw new PermissionError(
              `Column "${change.colId}" is read-only or restricted for your role.`
            );
          }
        }
        break;
      case 'setCellComments':
        if (hiddenIds.has(op.colId) || readonlyIds.has(op.colId)) {
          throw new PermissionError(
            `Comments on column "${op.colId}" are restricted for your role.`
          );
        }
        break;
      case 'setCellWrapping':
        for (const change of op.changes) {
          if (hiddenIds.has(change.colId) || readonlyIds.has(change.colId)) {
            throw new PermissionError(
              `Formatting on column "${change.colId}" is restricted for your role.`
            );
          }
        }
        break;
      case 'insertRows':
        for (const entry of op.entries) {
          for (const [colId, val] of Object.entries(entry.row.cells ?? {})) {
            if (hiddenIds.has(colId) && val !== '') {
              throw new PermissionError(`Cannot write hidden column "${colId}".`);
            }
            if (readonlyIds.has(colId) && val !== '') {
              throw new PermissionError(`Cannot write read-only column "${colId}".`);
            }
          }
        }
        break;
      case 'batch':
        assertOperationsAllowedForRole(sheet, op.ops, role);
        break;
      case 'deleteRows':
      case 'moveRow':
      case 'reorderRows':
      case 'setRowTags':
        break;
    }
  }
}

/**
 * Checks a legacy PUT full-sheet replacement payload for column permission violations.
 */
export function assertPutSheetAllowedForRole(
  existing: PipelineSheet,
  incomingColumns: PipelineColumn[],
  incomingRows: PipelineRow[],
  role: AppRole
): void {
  if (role === 'Admin') return;
  if (role === 'Viewer') {
    throw new PermissionError('Viewer role has read-only access.');
  }

  const hiddenIds = getHiddenColumnIdSet(existing, role);
  const readonlyIds = getReadOnlyColumnIdSet(existing, role);

  // Prevent Editors from dropping, adding, or changing permissions on columns
  const existingVisible = existing.columns.filter((c) => !hiddenIds.has(c.id));
  if (incomingColumns.length !== existingVisible.length) {
    throw new PermissionError('Only Admin users can add or remove columns.');
  }
  for (let i = 0; i < existingVisible.length; i += 1) {
    if (incomingColumns[i]?.id !== existingVisible[i].id) {
      throw new PermissionError('Only Admin users can reorder or replace columns.');
    }
    if (
      incomingColumns[i]?.permission !== existingVisible[i].permission ||
      incomingColumns[i]?.hidden !== existingVisible[i].hidden
    ) {
      throw new PermissionError('Only Admin users can change column permissions.');
    }
  }

  const existingRowMap = new Map(existing.rows.map((r) => [r.id, r]));
  for (const row of incomingRows) {
    const prev = existingRowMap.get(row.id);
    if (!prev) continue;
    for (const colId of readonlyIds) {
      if (hiddenIds.has(colId)) continue;
      if ((prev.cells[colId] ?? '') !== (row.cells[colId] ?? '')) {
        throw new PermissionError(`Column "${colId}" is read-only for your role.`);
      }
    }
  }
}
