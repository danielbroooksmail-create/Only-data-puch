import { invertOperation, isOperationEmpty, type SheetOperation } from './history.ts';

export interface PendingOperationEntry {
  /** History entry ID for cancellation on Undo/Redo; positive for forward edits, negative for undo-past-saved, null for untracked. */
  historyId: number | null;
  op: SheetOperation;
  label: string;
}

export interface DirtyTrackerState {
  sheetId: string | null;
  baseVersion: number;
  entries: PendingOperationEntry[];
  saving: boolean;
  saveError: string | null;
  conflict: boolean;
  lastSavedAt: string | null;
}

export interface SheetCommitPayload {
  baseVersion: number;
  operations: SheetOperation[];
  actionLabel?: string;
}

export function createDirtyTracker(
  sheetId: string | null = null,
  baseVersion = 1,
  lastSavedAt: string | null = null
): DirtyTrackerState {
  return {
    sheetId,
    baseVersion,
    entries: [],
    saving: false,
    saveError: null,
    conflict: false,
    lastSavedAt,
  };
}

export function resetDirtyTracker(
  sheetId: string | null,
  baseVersion = 1,
  lastSavedAt: string | null = null
): DirtyTrackerState {
  return createDirtyTracker(sheetId, baseVersion, lastSavedAt);
}

export function isTrackerDirty(state: DirtyTrackerState): boolean {
  return state.entries.length > 0;
}

export function getPendingOpCount(state: DirtyTrackerState): number {
  return state.entries.length;
}

/**
 * Records a new forward edit operation onto the pending dirty queue.
 * Clears any previous non-conflict save error so the user can retry cleanly.
 */
export function recordDirtyOp(
  state: DirtyTrackerState,
  op: SheetOperation,
  label: string,
  historyId: number | null = null
): DirtyTrackerState {
  if (isOperationEmpty(op)) return state;
  return {
    ...state,
    entries: [...state.entries, { historyId, op, label }],
    saveError: null,
  };
}

/**
 * Tracks an Undo against the pending dirty queue.
 * If the undone history entry is at the top of the unsaved queue, it cancels out
 * directly so undoing back to the saved baseline clears dirty state cleanly.
 */
export function recordDirtyUndo(
  state: DirtyTrackerState,
  historyId: number,
  op: SheetOperation,
  label: string
): DirtyTrackerState {
  const last = state.entries[state.entries.length - 1];
  if (last && last.historyId === historyId) {
    return {
      ...state,
      entries: state.entries.slice(0, -1),
      saveError: null,
    };
  }
  return {
    ...state,
    entries: [
      ...state.entries,
      {
        historyId: -historyId,
        op: invertOperation(op),
        label: `Undid ${label}`,
      },
    ],
    saveError: null,
  };
}

/**
 * Tracks a Redo against the pending dirty queue.
 * Cancels an undo-past-saved inverse when it sits at the top of the queue.
 */
export function recordDirtyRedo(
  state: DirtyTrackerState,
  historyId: number,
  op: SheetOperation,
  label: string
): DirtyTrackerState {
  const last = state.entries[state.entries.length - 1];
  if (last && last.historyId === -historyId) {
    return {
      ...state,
      entries: state.entries.slice(0, -1),
      saveError: null,
    };
  }
  return {
    ...state,
    entries: [
      ...state.entries,
      {
        historyId,
        op,
        label: `Redid ${label}`,
      },
    ],
    saveError: null,
  };
}

/**
 * Coalesces consecutive setCells operations into a compact final-state delta list
 * without dropping ordering guarantees across structural ops.
 */
export function compactPendingOperations(
  ops: readonly SheetOperation[]
): SheetOperation[] {
  const compacted: SheetOperation[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (isOperationEmpty(op)) continue;
    const prev = compacted[compacted.length - 1];
    if (prev && prev.type === 'setCells' && op.type === 'setCells') {
      const merged = new Map<string, { rowId: string; colId: string; before: string; after: string }>();
      for (const c of prev.changes) {
        merged.set(`${c.rowId}\0${c.colId}`, { ...c });
      }
      for (const c of op.changes) {
        const key = `${c.rowId}\0${c.colId}`;
        const existing = merged.get(key);
        if (existing) {
          existing.after = c.after;
          if (existing.before === existing.after) {
            merged.delete(key);
          }
        } else if (c.before !== c.after) {
          merged.set(key, { ...c });
        }
      }
      if (merged.size === 0) {
        compacted.pop();
      } else {
        compacted[compacted.length - 1] = {
          type: 'setCells',
          changes: Array.from(merged.values()),
        };
      }
    } else {
      compacted.push(op);
    }
  }
  return compacted;
}

export function buildCommitPayload(
  state: DirtyTrackerState,
  actionLabel?: string
): SheetCommitPayload {
  const operations = compactPendingOperations(state.entries.map((e) => e.op));
  const fallbackLabel =
    state.entries.length === 1
      ? state.entries[0].label
      : state.entries.length > 1
        ? `Saved ${state.entries.length} changes`
        : undefined;
  return {
    baseVersion: state.baseVersion,
    operations,
    ...((actionLabel ?? fallbackLabel) ? { actionLabel: actionLabel ?? fallbackLabel } : {}),
  };
}

export function markSaving(state: DirtyTrackerState): DirtyTrackerState {
  return {
    ...state,
    saving: true,
    saveError: null,
  };
}

/**
 * Clears only the operations included in a committed snapshot (so any edits made
 * while the Save request was in flight remain safely queued as dirty).
 */
export function markSaveSucceeded(
  state: DirtyTrackerState,
  committedCount: number,
  nextVersion: number,
  savedAt: string
): DirtyTrackerState {
  const remaining =
    committedCount >= state.entries.length
      ? []
      : state.entries.slice(committedCount);
  return {
    ...state,
    baseVersion: nextVersion,
    entries: remaining,
    saving: false,
    saveError: null,
    conflict: false,
    lastSavedAt: savedAt,
  };
}

export function markSaveFailed(
  state: DirtyTrackerState,
  message: string,
  isConflict = false
): DirtyTrackerState {
  return {
    ...state,
    saving: false,
    saveError: message,
    conflict: isConflict,
  };
}
