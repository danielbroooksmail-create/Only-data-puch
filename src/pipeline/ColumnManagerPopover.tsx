import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Lock,
  Pencil,
  Pin,
  Plus,
  Settings2,
  Trash2,
} from 'lucide-react';
import type {
  ColumnPermissionMode,
  PipelineColumn,
  SheetColumnType,
} from '../types/management.ts';
import { normalizeColumnType } from './columnEngine.ts';
import {
  COLUMN_TYPE_OPTIONS,
  getColumnPermission,
} from './formatters.ts';

interface ColumnManagerPopoverProps {
  columns: readonly PipelineColumn[];
  frozenColumnCount: number;
  isAdmin: boolean;
  insertingColumn: boolean;
  colIndexToLetter: (index: number) => string;
  onSetPermission: (colId: string, permission: ColumnPermissionMode) => void;
  onSetColumnType: (colId: string, type: SheetColumnType) => void;
  onMoveColumn: (fromIdx: number, direction: -1 | 1) => void;
  onSetFrozenColumnCount: (count: number) => void;
  onDeleteColumn: (colId: string) => void;
  onConfigureColumn?: (col: PipelineColumn) => void;
  onAddColumn: () => void;
}

export function ColumnManagerPopover({
  columns,
  frozenColumnCount,
  isAdmin,
  insertingColumn,
  colIndexToLetter,
  onSetPermission,
  onSetColumnType,
  onMoveColumn,
  onSetFrozenColumnCount,
  onDeleteColumn,
  onConfigureColumn,
  onAddColumn,
}: ColumnManagerPopoverProps) {
  return (
    <div
      role="dialog"
      aria-label="Manage columns"
      onMouseDown={(e) => e.stopPropagation()}
      className="absolute right-0 mt-1.5 w-[min(360px,calc(100vw-2rem))] z-50 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-[0_14px_38px_-10px_rgba(15,23,42,0.22)] dark:shadow-[0_18px_42px_-12px_rgba(0,0,0,0.7)] overflow-hidden"
    >
      <div className="px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          Columns
        </span>
        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
          {columns.length} total
        </span>
      </div>

      <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
        {columns.map((col, idx) => {
          const perm = getColumnPermission(col);
          const isHidden = perm === 'hidden';
          const isReadOnly = perm === 'readonly';
          const isFrozen = idx < frozenColumnCount;

          return (
            <div
              key={col.id}
              className="px-3 py-2.5 flex flex-col gap-2 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-5 text-[11px] font-mono text-slate-400 dark:text-slate-500 shrink-0 text-center">
                  {colIndexToLetter(idx)}
                </span>
                <span
                  className={`flex-1 min-w-0 text-xs font-medium truncate ${
                    isHidden
                      ? 'text-slate-400 dark:text-slate-500 line-through'
                      : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {col.label}
                </span>

                {/* Pin / Freeze indicator toggle (leading columns) */}
                {idx <= 2 && (
                  <button
                    type="button"
                    onClick={() =>
                      onSetFrozenColumnCount(isFrozen ? idx : idx + 1)
                    }
                    title={
                      isFrozen
                        ? `Unfreeze columns from ${col.label}`
                        : `Freeze through ${col.label}`
                    }
                    aria-label={
                      isFrozen
                        ? `Unfreeze through ${col.label}`
                        : `Freeze through ${col.label}`
                    }
                    className={`h-6 w-6 rounded inline-flex items-center justify-center transition-colors shrink-0 ${
                      isFrozen
                        ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400'
                        : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}

                {isAdmin && (
                  <>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => onMoveColumn(idx, -1)}
                      title={`Move ${col.label} left`}
                      aria-label={`Move ${col.label} left`}
                      className="h-6 w-6 rounded inline-flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 shrink-0"
                    >
                      <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === columns.length - 1}
                      onClick={() => onMoveColumn(idx, 1)}
                      title={`Move ${col.label} right`}
                      aria-label={`Move ${col.label} right`}
                      className="h-6 w-6 rounded inline-flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 shrink-0"
                    >
                      <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onSetPermission(col.id, isHidden ? 'editable' : 'hidden')
                      }
                      title={isHidden ? `Show ${col.label}` : `Hide ${col.label}`}
                      aria-label={isHidden ? `Show ${col.label}` : `Hide ${col.label}`}
                      className={`h-6 w-6 rounded inline-flex items-center justify-center transition-colors shrink-0 ${
                        isHidden
                          ? 'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40'
                          : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {isHidden ? (
                        <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </>
                )}
              </div>

              <div className="pl-7 flex items-center justify-between gap-2">
                {isAdmin ? (
                  <select
                    value={normalizeColumnType(col.type)}
                    onChange={(e) =>
                      onSetColumnType(col.id, e.target.value as SheetColumnType)
                    }
                    aria-label={`Data type for ${col.label}`}
                    className="h-7 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 text-[11px] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-blue-500"
                  >
                    {COLUMN_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 capitalize">
                    {col.type}
                    {isReadOnly ? ' · Read-only' : ''}
                    {isFrozen ? ' · Frozen' : ''}
                  </span>
                )}

                {isAdmin && (
                  <div className="flex items-center gap-1">
                    <div className="inline-flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5">
                      {(
                        [
                          { id: 'editable' as const, label: 'Edit', icon: Pencil },
                          { id: 'readonly' as const, label: 'Lock', icon: Lock },
                        ]
                      ).map((mode) => {
                        const ModeIcon = mode.icon;
                        const active = perm === mode.id;
                        return (
                          <button
                            key={mode.id}
                            type="button"
                            onClick={() => onSetPermission(col.id, mode.id)}
                            title={
                              mode.id === 'editable'
                                ? 'Editable by all editors'
                                : 'Read-only for editors'
                            }
                            className={`inline-flex items-center gap-1 h-5 px-1.5 rounded text-[10px] font-medium transition-colors ${
                              active
                                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                            }`}
                          >
                            <ModeIcon className="h-2.5 w-2.5" aria-hidden="true" />
                            <span>{mode.label}</span>
                          </button>
                        );
                      })}
                    </div>
                    {onConfigureColumn && (
                      <button
                        type="button"
                        onClick={() => onConfigureColumn(col)}
                        title={`Configure ${col.label} (options, format, validation)`}
                        aria-label={`Configure ${col.label}`}
                        className="h-6 w-6 rounded inline-flex items-center justify-center text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 shrink-0"
                      >
                        <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={columns.length <= 1}
                      onClick={() => onDeleteColumn(col.id)}
                      title={`Delete ${col.label}`}
                      aria-label={`Delete ${col.label}`}
                      className="h-6 w-6 rounded inline-flex items-center justify-center text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-30 shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {isAdmin && (
        <div className="p-2 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900">
          <button
            type="button"
            disabled={insertingColumn}
            onClick={onAddColumn}
            className="w-full h-8 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-600 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add column</span>
          </button>
        </div>
      )}
    </div>
  );
}
