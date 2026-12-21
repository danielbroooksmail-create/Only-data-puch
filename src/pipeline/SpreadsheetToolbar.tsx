import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  ArrowDownAZ,
  ArrowUpDown,
  ArrowUpZA,
  Check,
  ChevronDown,
  ChevronUp,
  Columns3,
  Download,
  Filter,
  Lock,
  Mail,
  Palette,
  PencilLine,
  Pin,
  Plus,
  Redo2,
  Replace,
  Rows3,
  Search,
  Tag,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ColumnPermissionMode,
  LeadTag,
  PipelineColumn,
  SheetColumnType,
} from '../types/management.ts';
import { ColumnManagerPopover } from './ColumnManagerPopover.tsx';
import type { DataToolsTab } from './DataToolsModal.tsx';
import {
  getColumnTypeLabel,
  ROW_DENSITY_OPTIONS,
  type RowDensityId,
} from './formatters.ts';

interface ActiveCellBarInfo {
  addressLabel: string;
  col: PipelineColumn;
  rawValue: string;
  isReadOnly: boolean;
  isMultiCell: boolean;
}

interface SpreadsheetToolbarProps {
  columns: readonly PipelineColumn[];
  availableTags: readonly LeadTag[];
  activeFilterColCount: number;
  rowTagFilter: string;
  onRowTagFilterChange: (label: string) => void;
  onClearAllFilters: () => void;
  onOpenColumnFilter: (col: PipelineColumn, anchorEl: HTMLElement) => void;
  sortColId: string | null;
  sortDir: 'asc' | 'desc' | null;
  onSortByColumn: (col: PipelineColumn, dir: 'asc' | 'desc') => void;
  search: string;
  onSearchChange: (value: string) => void;
  matchCount: number;
  activeMatchIndex: number;
  onPrevMatch: () => void;
  onNextMatch: () => void;
  findReplaceOpen: boolean;
  onToggleFindReplace: () => void;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string;
  redoLabel: string;
  onUndo: () => void;
  onRedo: () => void;
  frozenColumnCount: number;
  onSetFrozenColumnCount: (count: number) => void;
  rowDensity: RowDensityId;
  onSetRowDensity: (density: RowDensityId) => void;
  isAdmin: boolean;
  canEdit: boolean;
  importingSheet: boolean;
  insertingColumn: boolean;
  colIndexToLetter: (index: number) => string;
  onTriggerImport: () => void;
  onExportSheet: (format: 'csv' | 'xlsx') => void;
  onSetColumnPermission: (colId: string, permission: ColumnPermissionMode) => void;
  onSetColumnType: (colId: string, type: SheetColumnType) => void;
  onMoveColumn: (fromIdx: number, direction: -1 | 1) => void;
  onDeleteColumn: (colId: string) => void;
  onConfigureColumn?: (col: PipelineColumn) => void;
  onOpenDataTools?: (tab: DataToolsTab) => void;
  multiSortCount?: number;
  conditionalRuleCount?: number;
  onAddColumn: () => void;
  onAddRow: () => void;
  activeCell: ActiveCellBarInfo | null;
  onCommitFormulaBarValue: (nextValue: string) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onReturnFocusToGrid?: () => void;
  disabled: boolean;
}

export function SpreadsheetToolbar({
  columns,
  availableTags,
  activeFilterColCount,
  rowTagFilter,
  onRowTagFilterChange,
  onClearAllFilters,
  onOpenColumnFilter,
  sortColId,
  sortDir,
  onSortByColumn,
  search,
  onSearchChange,
  matchCount,
  activeMatchIndex,
  onPrevMatch,
  onNextMatch,
  findReplaceOpen,
  onToggleFindReplace,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
  frozenColumnCount,
  onSetFrozenColumnCount,
  rowDensity,
  onSetRowDensity,
  isAdmin,
  canEdit,
  importingSheet,
  insertingColumn,
  colIndexToLetter,
  onTriggerImport,
  onExportSheet,
  onSetColumnPermission,
  onSetColumnType,
  onMoveColumn,
  onDeleteColumn,
  onConfigureColumn,
  onOpenDataTools,
  multiSortCount = 0,
  conditionalRuleCount = 0,
  onAddColumn,
  onAddRow,
  activeCell,
  onCommitFormulaBarValue,
  searchInputRef,
  onReturnFocusToGrid,
  disabled,
}: SpreadsheetToolbarProps) {
  const [openMenu, setOpenMenu] = useState<
    'filter' | 'sort' | 'columns' | 'freeze' | 'density' | 'export' | null
  >(null);
  const [formulaDraft, setFormulaDraft] = useState('');
  const [isFormulaFocused, setIsFormulaFocused] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isFormulaFocused) {
      setFormulaDraft(activeCell?.rawValue ?? '');
    }
  }, [activeCell?.addressLabel, activeCell?.rawValue, isFormulaFocused]);

  useEffect(() => {
    if (!openMenu) return;
    const onDocDown = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
    };
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onDocKey);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onDocKey);
    };
  }, [openMenu]);

  const totalFilters = activeFilterColCount + (rowTagFilter ? 1 : 0);
  const sortCol = sortColId ? columns.find((c) => c.id === sortColId) : null;
  const activeDensity =
    ROW_DENSITY_OPTIONS.find((opt) => opt.id === rowDensity) ??
    ROW_DENSITY_OPTIONS[1];

  return (
    <div ref={menuContainerRef} className="shrink-0 bg-white dark:bg-slate-900 border-y border-slate-200 dark:border-slate-800">
      {/* Row 1: Practical single-line spreadsheet toolbar */}
      <div className="px-3 sm:px-6 min-h-11 py-1.5 flex items-center justify-between gap-2 flex-wrap border-b border-slate-100 dark:border-slate-800/80">
        {/* Left group: History + Search + Find & Replace + Data tools */}
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          {/* Undo / Redo */}
          <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-hidden shrink-0">
            <button
              type="button"
              disabled={!canUndo || disabled}
              onClick={onUndo}
              title={canUndo ? `Undo ${undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)'}
              aria-label="Undo"
              className="inline-flex items-center justify-center h-8 w-8 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed border-r border-slate-200 dark:border-slate-700 transition-colors"
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={!canRedo || disabled}
              onClick={onRedo}
              title={canRedo ? `Redo ${redoLabel} (Ctrl+Y)` : 'Redo (Ctrl+Y)'}
              aria-label="Redo"
              className="inline-flex items-center justify-center h-8 w-8 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
            >
              <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <span className="hidden sm:inline-block h-5 w-px bg-slate-200 dark:bg-slate-700 mx-0.5" aria-hidden="true" />

          {/* Quick Search */}
          <div className="flex items-center h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 px-2.5 gap-1.5 focus-within:bg-white dark:focus-within:bg-slate-900 focus-within:border-blue-600 dark:focus-within:border-blue-400 transition-colors min-w-0">
            <Search className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              disabled={disabled}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (e.shiftKey) onPrevMatch();
                  else onNextMatch();
                } else if (e.key === 'Escape') {
                  e.stopPropagation();
                  if (search) {
                    onSearchChange('');
                  } else {
                    (e.currentTarget as HTMLInputElement).blur();
                    onReturnFocusToGrid?.();
                  }
                }
              }}
              placeholder="Find in sheet..."
              aria-label="Find in sheet"
              className="w-28 sm:w-40 bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
            />
            {search.trim() !== '' && (
              <div className="flex items-center gap-0.5 shrink-0">
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap mr-0.5">
                  {matchCount > 0 ? `${Math.min(activeMatchIndex + 1, matchCount)}/${matchCount}` : '0'}
                </span>
                <button
                  type="button"
                  disabled={matchCount === 0}
                  onClick={onPrevMatch}
                  aria-label="Previous match"
                  className="h-5 w-5 rounded inline-flex items-center justify-center text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-35"
                >
                  <ChevronUp className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={matchCount === 0}
                  onClick={onNextMatch}
                  aria-label="Next match"
                  className="h-5 w-5 rounded inline-flex items-center justify-center text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-35"
                >
                  <ChevronDown className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  aria-label="Clear search"
                  className="h-5 w-5 rounded inline-flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

          {/* Find & Replace */}
          <button
            type="button"
            disabled={disabled}
            onClick={onToggleFindReplace}
            title="Find & Replace (Ctrl+H)"
            className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-40 ${
              findReplaceOpen
                ? 'border-blue-600 dark:border-blue-400 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Replace className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden lg:inline">Replace</span>
          </button>

          <span className="hidden md:inline-block h-5 w-px bg-slate-200 dark:bg-slate-700 mx-0.5" aria-hidden="true" />

          {/* Filter Dropdown */}
          <div className="relative shrink-0">
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                setOpenMenu((prev) => (prev === 'filter' ? null : 'filter'))
              }
              aria-expanded={openMenu === 'filter'}
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-40 ${
                totalFilters > 0 || openMenu === 'filter'
                  ? 'border-blue-600/60 dark:border-blue-400/70 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Filter className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Filter</span>
              {totalFilters > 0 && (
                <span className="font-mono tabular-nums text-[11px]">
                  ({totalFilters})
                </span>
              )}
            </button>
            {openMenu === 'filter' && (
              <div
                role="menu"
                aria-label="Filter options"
                className="absolute left-0 mt-1.5 w-64 z-50 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden"
              >
                <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Filter by column
                  </span>
                  {totalFilters > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onClearAllFilters();
                        setOpenMenu(null);
                      }}
                      className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      Clear all
                    </button>
                  )}
                </div>
                <div className="max-h-56 overflow-y-auto py-1">
                  {columns.map((col, idx) => (
                    <button
                      key={col.id}
                      type="button"
                      role="menuitem"
                      onClick={(e) => {
                        const rectEl = e.currentTarget;
                        setOpenMenu(null);
                        onOpenColumnFilter(col, rectEl);
                      }}
                      className="w-full px-3 py-2 text-left text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-between gap-2 transition-colors"
                    >
                      <span className="truncate">
                        <span className="font-mono text-[11px] text-slate-400 mr-2">
                          {colIndexToLetter(idx)}
                        </span>
                        {col.label}
                      </span>
                      <span className="text-[11px] text-slate-400 shrink-0">
                        {getColumnTypeLabel(col.type)}
                      </span>
                    </button>
                  ))}
                </div>
                {availableTags.length > 0 && (
                  <div className="border-t border-slate-100 dark:border-slate-800 p-2">
                    <div className="px-1 pb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      <Tag className="h-3 w-3" aria-hidden="true" />
                      <span>Filter by tag</span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onRowTagFilterChange('');
                          setOpenMenu(null);
                        }}
                        className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                          !rowTagFilter
                            ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                        }`}
                      >
                        All
                      </button>
                      {availableTags.map((tag) => (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() => {
                            onRowTagFilterChange(
                              rowTagFilter === tag.label ? '' : tag.label
                            );
                            setOpenMenu(null);
                          }}
                          className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                            rowTagFilter === tag.label
                              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                          }`}
                        >
                          {tag.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Sort Dropdown */}
          <div className="relative shrink-0">
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                setOpenMenu((prev) => (prev === 'sort' ? null : 'sort'))
              }
              aria-expanded={openMenu === 'sort'}
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-40 ${
                sortCol || openMenu === 'sort'
                  ? 'border-blue-600/60 dark:border-blue-400/70 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <ArrowUpDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                {multiSortCount > 1
                  ? `Sorted (${multiSortCount})`
                  : sortCol
                    ? `Sorted: ${sortCol.label}`
                    : 'Sort'}
              </span>
            </button>
            {openMenu === 'sort' && (
              <div
                role="menu"
                aria-label="Sort sheet by column"
                className="absolute left-0 mt-1.5 w-72 z-50 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden"
              >
                <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Sort entire sheet
                  </span>
                  {onOpenDataTools && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenDataTools('sort');
                      }}
                      className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                    >
                      Multi-sort…
                    </button>
                  )}
                </div>
                <div className="max-h-64 overflow-y-auto py-1">
                  {columns.map((col) => {
                    const isAsc = sortColId === col.id && sortDir === 'asc';
                    const isDesc = sortColId === col.id && sortDir === 'desc';
                    return (
                      <div
                        key={col.id}
                        className="px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/70"
                      >
                        <span className="text-xs text-slate-700 dark:text-slate-200 truncate">
                          {col.label}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              onSortByColumn(col, 'asc');
                              setOpenMenu(null);
                            }}
                            title={`Sort ${col.label} ascending`}
                            className={`h-6 px-1.5 rounded inline-flex items-center gap-1 text-[11px] font-medium transition-colors ${
                              isAsc
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700'
                            }`}
                          >
                            <ArrowDownAZ className="h-3 w-3" aria-hidden="true" />
                            <span>Asc</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onSortByColumn(col, 'desc');
                              setOpenMenu(null);
                            }}
                            title={`Sort ${col.label} descending`}
                            className={`h-6 px-1.5 rounded inline-flex items-center gap-1 text-[11px] font-medium transition-colors ${
                              isDesc
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700'
                            }`}
                          >
                            <ArrowUpZA className="h-3 w-3" aria-hidden="true" />
                            <span>Desc</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {onOpenDataTools && (
            <>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onOpenDataTools('rules')}
                title="Conditional formatting rules"
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-40 ${
                  conditionalRuleCount > 0
                    ? 'border-blue-600/60 dark:border-blue-400/70 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Palette className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden xl:inline">Rules</span>
                {conditionalRuleCount > 0 && (
                  <span className="font-mono tabular-nums text-[11px]">
                    ({conditionalRuleCount})
                  </span>
                )}
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onOpenDataTools('duplicates')}
                title="Detect duplicate records by Email"
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-40"
              >
                <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden xl:inline">Dupes</span>
              </button>
              {canEdit && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onOpenDataTools('bulk')}
                  title="Bulk edit, clear, or delete selected rows"
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-40"
                >
                  <PencilLine className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden xl:inline">Bulk</span>
                </button>
              )}
            </>
          )}
        </div>

        {/* Right group: Freeze, Row height, Columns, Import/Export, Add Row */}
        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          {/* Freeze columns */}
          <div className="relative shrink-0">
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                setOpenMenu((prev) => (prev === 'freeze' ? null : 'freeze'))
              }
              title="Freeze leading identifier columns"
              aria-expanded={openMenu === 'freeze'}
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-40 ${
                frozenColumnCount > 0 || openMenu === 'freeze'
                  ? 'border-blue-600/60 dark:border-blue-400/70 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Pin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden xl:inline">
                {frozenColumnCount > 0 ? `Frozen (${frozenColumnCount})` : 'Freeze'}
              </span>
            </button>
            {openMenu === 'freeze' && (
              <div
                role="menu"
                aria-label="Freeze columns"
                className="absolute right-0 mt-1.5 w-48 z-50 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-lg"
              >
                {[
                  { count: 0, label: 'No frozen columns' },
                  { count: 1, label: 'Freeze 1st column' },
                  { count: 2, label: 'Freeze 2 columns' },
                ].map((opt) => (
                  <button
                    key={opt.count}
                    type="button"
                    role="menuitemradio"
                    aria-checked={frozenColumnCount === opt.count}
                    onClick={() => {
                      onSetFrozenColumnCount(opt.count);
                      setOpenMenu(null);
                    }}
                    className="w-full px-3 py-2 text-left text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-between gap-2"
                  >
                    <span>{opt.label}</span>
                    {frozenColumnCount === opt.count && (
                      <Check className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Row height density */}
          <div className="relative shrink-0">
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                setOpenMenu((prev) => (prev === 'density' ? null : 'density'))
              }
              title={`Row height: ${activeDensity.label}`}
              aria-expanded={openMenu === 'density'}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-40 transition-colors"
            >
              <Rows3 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden xl:inline">{activeDensity.label}</span>
            </button>
            {openMenu === 'density' && (
              <div
                role="menu"
                aria-label="Row height density"
                className="absolute right-0 mt-1.5 w-44 z-50 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-lg"
              >
                {ROW_DENSITY_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={rowDensity === opt.id}
                    onClick={() => {
                      onSetRowDensity(opt.id);
                      setOpenMenu(null);
                    }}
                    className="w-full px-3 py-2 text-left text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-between gap-2"
                  >
                    <span>
                      {opt.label}{' '}
                      <span className="font-mono text-[11px] text-slate-400">
                        {opt.height}px
                      </span>
                    </span>
                    {rowDensity === opt.id && (
                      <Check className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Columns Manager */}
          <div className="relative shrink-0">
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                setOpenMenu((prev) => (prev === 'columns' ? null : 'columns'))
              }
              aria-expanded={openMenu === 'columns'}
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-40 ${
                openMenu === 'columns'
                  ? 'border-blue-600/60 dark:border-blue-400/70 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Columns3 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Columns</span>
            </button>
            {openMenu === 'columns' && (
              <ColumnManagerPopover
                columns={columns}
                frozenColumnCount={frozenColumnCount}
                isAdmin={isAdmin}
                insertingColumn={insertingColumn}
                colIndexToLetter={colIndexToLetter}
                onSetPermission={onSetColumnPermission}
                onSetColumnType={onSetColumnType}
                onMoveColumn={onMoveColumn}
                onSetFrozenColumnCount={onSetFrozenColumnCount}
                onDeleteColumn={onDeleteColumn}
                onConfigureColumn={
                  onConfigureColumn
                    ? (col) => {
                        setOpenMenu(null);
                        onConfigureColumn(col);
                      }
                    : undefined
                }
                onAddColumn={() => {
                  setOpenMenu(null);
                  onAddColumn();
                }}
              />
            )}
          </div>

          <span className="hidden sm:inline-block h-5 w-px bg-slate-200 dark:bg-slate-700 mx-0.5" aria-hidden="true" />

          {/* Import (Admin) */}
          {isAdmin && (
            <button
              type="button"
              disabled={disabled || importingSheet}
              onClick={onTriggerImport}
              title="Import CSV or Excel"
              aria-label="Import CSV or Excel"
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap transition-colors"
            >
              <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden lg:inline">Import</span>
            </button>
          )}

          {/* Export */}
          <div className="relative shrink-0">
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                setOpenMenu((prev) => (prev === 'export' ? null : 'export'))
              }
              aria-expanded={openMenu === 'export'}
              title="Export CSV or Excel"
              aria-label="Export CSV or Excel"
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap transition-colors"
            >
              <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden lg:inline">Export</span>
            </button>
            {openMenu === 'export' && (
              <div
                role="menu"
                aria-label="Export sheet options"
                className="absolute right-0 mt-1.5 w-44 z-50 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-lg"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    onExportSheet('csv');
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Export CSV (.csv)
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenu(null);
                    onExportSheet('xlsx');
                  }}
                  className="w-full px-3 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Export Excel (.xlsx)
                </button>
              </div>
            )}
          </div>

          {canEdit && (
            <button
              type="button"
              disabled={disabled}
              onClick={onAddRow}
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-xs font-medium hover:opacity-90 disabled:opacity-40 whitespace-nowrap transition-opacity"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Row</span>
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Active cell reference & synchronized formula/value bar */}
      <div className="h-9 px-3 sm:px-6 flex items-center gap-2.5 bg-slate-50/70 dark:bg-slate-950/60">
        <div
          className="h-6 min-w-16 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex items-center justify-center font-mono text-[11px] font-medium tabular-nums text-slate-700 dark:text-slate-200 shrink-0"
          title="Selected cell or range reference"
        >
          {activeCell?.addressLabel ?? '—'}
        </div>

        <span className="h-4 w-px bg-slate-200 dark:bg-slate-800 shrink-0" aria-hidden="true" />

        {activeCell && (
          <div className="hidden sm:flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 shrink-0 max-w-48">
            <span className="font-medium text-slate-700 dark:text-slate-300 truncate">
              {activeCell.col.label}
            </span>
            <span aria-hidden="true">·</span>
            <span className="shrink-0">{getColumnTypeLabel(activeCell.col.type)}</span>
            {activeCell.isReadOnly && (
              <Lock className="h-3 w-3 text-slate-400 shrink-0" aria-label="Read-only field" />
            )}
          </div>
        )}

        <span
          className={`font-serif italic text-xs font-semibold select-none shrink-0 ${
            activeCell?.rawValue.startsWith('=')
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-400 dark:text-slate-500'
          }`}
          title="Formula bar — start with = to calculate values"
          aria-hidden="true"
        >
          fx
        </span>

        <input
          type="text"
          value={
            activeCell
              ? isFormulaFocused
                ? formulaDraft
                : activeCell.rawValue
              : ''
          }
          disabled={!activeCell || !canEdit || activeCell.isReadOnly}
          placeholder={
            activeCell
              ? activeCell.isReadOnly
                ? 'Read-only field'
                : 'Enter value or =formula (e.g. =SUM(A1:A5))'
              : 'Select a cell to view or edit its value'
          }
          aria-label="Active cell value or formula editor"
          onFocus={() => {
            setIsFormulaFocused(true);
            setFormulaDraft(activeCell?.rawValue ?? '');
          }}
          onChange={(e) => setFormulaDraft(e.target.value)}
          onBlur={() => {
            setIsFormulaFocused(false);
            if (activeCell && !activeCell.isReadOnly && formulaDraft !== activeCell.rawValue) {
              onCommitFormulaBarValue(formulaDraft);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              setIsFormulaFocused(false);
              if (activeCell && !activeCell.isReadOnly && formulaDraft !== activeCell.rawValue) {
                onCommitFormulaBarValue(formulaDraft);
              }
              (e.currentTarget as HTMLInputElement).blur();
              onReturnFocusToGrid?.();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setFormulaDraft(activeCell?.rawValue ?? '');
              setIsFormulaFocused(false);
              (e.currentTarget as HTMLInputElement).blur();
              onReturnFocusToGrid?.();
            }
          }}
          className="flex-1 min-w-0 h-7 px-2.5 rounded border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-blue-600 dark:focus:border-blue-400 bg-transparent focus:bg-white dark:focus:bg-slate-900 text-xs font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none disabled:cursor-default disabled:opacity-75 transition-colors"
        />
      </div>
    </div>
  );
}
