import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Mail,
  Palette,
  PencilLine,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ConditionalFormatOperator,
  ConditionalFormatRule,
  ConditionalFormatTone,
  PipelineColumn,
  PipelineRow,
} from '../types/management.ts';
import {
  findBestEmailColumnId,
  findEmailDuplicates,
  type MultiSortRule,
} from './columnEngine.ts';

export type DataToolsTab = 'sort' | 'rules' | 'duplicates' | 'bulk';

interface DataToolsModalProps {
  initialTab: DataToolsTab;
  columns: readonly PipelineColumn[];
  rows: readonly PipelineRow[];
  selectedRowCount: number;
  selectedRangeLabel: string | null;
  sortRules: MultiSortRule[];
  conditionalRules: ConditionalFormatRule[];
  canEdit: boolean;
  onApplyMultiSort: (rules: MultiSortRule[]) => void;
  onSaveConditionalRules: (rules: ConditionalFormatRule[]) => void;
  onDeleteDuplicateRows: (rowIds: string[]) => void;
  onBulkEditColumn: (colId: string, value: string) => void;
  onBulkClearSelection: () => void;
  onRequestBulkDeleteSelection: () => void;
  onClose: () => void;
}

const RULE_OPERATORS: Array<{ id: ConditionalFormatOperator; label: string; needsValue: boolean }> = [
  { id: 'equals', label: 'equals', needsValue: true },
  { id: 'notEquals', label: 'does not equal', needsValue: true },
  { id: 'contains', label: 'contains', needsValue: true },
  { id: 'gt', label: '>', needsValue: true },
  { id: 'gte', label: '>=', needsValue: true },
  { id: 'lt', label: '<', needsValue: true },
  { id: 'lte', label: '<=', needsValue: true },
  { id: 'empty', label: 'is empty', needsValue: false },
  { id: 'notEmpty', label: 'is not empty', needsValue: false },
];

const TONE_OPTIONS: Array<{ id: ConditionalFormatTone; label: string; swatch: string }> = [
  { id: 'emerald', label: 'Green', swatch: 'bg-emerald-500' },
  { id: 'amber', label: 'Amber', swatch: 'bg-amber-500' },
  { id: 'rose', label: 'Red', swatch: 'bg-rose-500' },
  { id: 'blue', label: 'Blue', swatch: 'bg-blue-500' },
  { id: 'slate', label: 'Neutral', swatch: 'bg-slate-400' },
];

export function DataToolsModal({
  initialTab,
  columns,
  rows,
  selectedRowCount,
  selectedRangeLabel,
  sortRules,
  conditionalRules,
  canEdit,
  onApplyMultiSort,
  onSaveConditionalRules,
  onDeleteDuplicateRows,
  onBulkEditColumn,
  onBulkClearSelection,
  onRequestBulkDeleteSelection,
  onClose,
}: DataToolsModalProps) {
  const [tab, setTab] = useState<DataToolsTab>(initialTab);
  const [draftSort, setDraftSort] = useState<MultiSortRule[]>(() =>
    sortRules.length > 0
      ? sortRules.map((r) => ({ ...r }))
      : columns[0]
        ? [{ colId: columns[0].id, direction: 'asc' }]
        : []
  );
  const [draftRules, setDraftRules] = useState<ConditionalFormatRule[]>(() =>
    conditionalRules.map((r) => ({ ...r }))
  );

  // Email-only duplicate detection (strictly Email column alone, case-insensitive, trimmed).
  const [emailColId, setEmailColId] = useState<string>(
    () => findBestEmailColumnId(columns) ?? ''
  );
  const [selectedDupeRowIds, setSelectedDupeRowIds] = useState<Set<string>>(() => new Set());
  const [confirmDeleteDupes, setConfirmDeleteDupes] = useState(false);

  // Bulk edit state
  const [bulkColId, setBulkColId] = useState<string>(columns[0]?.id ?? '');
  const [bulkValue, setBulkValue] = useState<string>('');

  const emailReport = useMemo(() => {
    if (!emailColId) return null;
    return findEmailDuplicates(rows, emailColId);
  }, [rows, emailColId]);

  const rowById = useMemo(() => {
    const map = new Map<string, PipelineRow>();
    for (const r of rows) map.set(r.id, r);
    return map;
  }, [rows]);

  const nameColId = columns[0]?.id ?? '';

  const selectAllExtraDupes = () => {
    if (!emailReport) return;
    const ids = new Set<string>();
    for (const g of emailReport.groups) {
      for (let i = 1; i < g.entries.length; i += 1) {
        ids.add(g.entries[i].rowId);
      }
    }
    setSelectedDupeRowIds(ids);
    setConfirmDeleteDupes(false);
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-900/45 dark:bg-black/65"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Spreadsheet data tools"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[86vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="px-5 pt-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-1 overflow-x-auto">
            {(
              [
                { id: 'sort' as const, label: 'Multi-sort' },
                { id: 'rules' as const, label: 'Conditional formatting' },
                { id: 'duplicates' as const, label: 'Email duplicates' },
                { id: 'bulk' as const, label: 'Bulk actions' },
              ]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3 py-2.5 text-xs font-medium whitespace-nowrap border-b-2 transition-colors ${
                  tab === item.id
                    ? 'border-blue-600 dark:border-blue-400 text-blue-700 dark:text-blue-300'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close data tools"
            className="mb-1.5 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 text-xs space-y-4">
          {/* MULTI-COLUMN SORT */}
          {tab === 'sort' && (
            <div className="space-y-3">
              <p className="text-slate-600 dark:text-slate-300">
                Sort rows by multiple columns in priority order. Empty values are placed at the end.
              </p>
              <div className="space-y-2">
                {draftSort.map((rule, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <span className="w-12 text-[11px] font-medium text-slate-400 shrink-0">
                      {idx === 0 ? 'Sort by' : 'Then by'}
                    </span>
                    <select
                      value={rule.colId}
                      onChange={(e) =>
                        setDraftSort((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, colId: e.target.value } : r))
                        )
                      }
                      className="flex-1 h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      {columns.map((col) => (
                        <option key={col.id} value={col.id}>
                          {col.label}
                        </option>
                      ))}
                    </select>
                    <select
                      value={rule.direction}
                      onChange={(e) =>
                        setDraftSort((prev) =>
                          prev.map((r, i) =>
                            i === idx
                              ? { ...r, direction: e.target.value as 'asc' | 'desc' }
                              : r
                          )
                        )
                      }
                      className="w-32 h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    >
                      <option value="asc">Ascending</option>
                      <option value="desc">Descending</option>
                    </select>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() =>
                        setDraftSort((prev) => {
                          const next = [...prev];
                          [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                          return next;
                        })
                      }
                      aria-label="Move sort priority up"
                      className="h-8 w-8 rounded border border-slate-200 dark:border-slate-700 inline-flex items-center justify-center text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === draftSort.length - 1}
                      onClick={() =>
                        setDraftSort((prev) => {
                          const next = [...prev];
                          [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                          return next;
                        })
                      }
                      aria-label="Move sort priority down"
                      className="h-8 w-8 rounded border border-slate-200 dark:border-slate-700 inline-flex items-center justify-center text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-30"
                    >
                      <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDraftSort((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label="Remove sort level"
                      className="h-8 w-8 rounded inline-flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                disabled={columns.length === 0}
                onClick={() =>
                  setDraftSort((prev) => [
                    ...prev,
                    { colId: columns[0].id, direction: 'asc' },
                  ])
                }
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add sort level</span>
              </button>
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!canEdit || draftSort.length === 0}
                  onClick={() => {
                    onApplyMultiSort(draftSort);
                    onClose();
                  }}
                  className="btn-brand-primary px-4 py-2 rounded-lg font-medium disabled:opacity-40"
                >
                  Apply sort
                </button>
              </div>
            </div>
          )}

          {/* CONDITIONAL FORMATTING */}
          {tab === 'rules' && (
            <div className="space-y-3">
              <p className="text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Palette className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <span>Highlight cells automatically when values match a rule. First match wins.</span>
              </p>
              <div className="space-y-2">
                {draftRules.length === 0 && (
                  <p className="py-6 text-center text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
                    No conditional formatting rules yet.
                  </p>
                )}
                {draftRules.map((rule, idx) => {
                  const opMeta = RULE_OPERATORS.find((o) => o.id === rule.operator);
                  return (
                    <div key={rule.id} className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                      <select
                        value={rule.colId}
                        onChange={(e) =>
                          setDraftRules((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, colId: e.target.value } : r))
                          )
                        }
                        className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 max-w-40"
                      >
                        {columns.map((col) => (
                          <option key={col.id} value={col.id}>
                            {col.label}
                          </option>
                        ))}
                      </select>
                      <select
                        value={rule.operator}
                        onChange={(e) =>
                          setDraftRules((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? { ...r, operator: e.target.value as ConditionalFormatOperator }
                                : r
                            )
                          )
                        }
                        className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      >
                        {RULE_OPERATORS.map((op) => (
                          <option key={op.id} value={op.id}>
                            {op.label}
                          </option>
                        ))}
                      </select>
                      {opMeta?.needsValue && (
                        <input
                          type="text"
                          value={rule.value ?? ''}
                          onChange={(e) =>
                            setDraftRules((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r))
                            )
                          }
                          placeholder="Value..."
                          className="flex-1 min-w-24 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                        />
                      )}
                      <select
                        value={rule.tone}
                        onChange={(e) =>
                          setDraftRules((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, tone: e.target.value as ConditionalFormatTone } : r
                            )
                          )
                        }
                        className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      >
                        {TONE_OPTIONS.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftRules((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label="Remove formatting rule"
                        className="h-8 w-8 rounded inline-flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
              <button
                type="button"
                disabled={columns.length === 0}
                onClick={() =>
                  setDraftRules((prev) => [
                    ...prev,
                    {
                      id: `cf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                      colId: columns[0].id,
                      operator: 'equals',
                      value: '',
                      tone: 'emerald',
                    },
                  ])
                }
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add rule</span>
              </button>
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!canEdit}
                  onClick={() => {
                    onSaveConditionalRules(draftRules);
                    onClose();
                  }}
                  className="btn-brand-primary px-4 py-2 rounded-lg font-medium disabled:opacity-40"
                >
                  Save rules
                </button>
              </div>
            </div>
          )}

          {/* EMAIL-ONLY DUPLICATE DETECTION */}
          {tab === 'duplicates' && (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <p className="text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                  <Mail className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                  <span>
                    Matches are compared strictly by <strong>Email alone</strong> (case-insensitive, trimmed).
                  </span>
                </p>
                <select
                  value={emailColId}
                  onChange={(e) => {
                    setEmailColId(e.target.value);
                    setSelectedDupeRowIds(new Set());
                    setConfirmDeleteDupes(false);
                  }}
                  aria-label="Email column for duplicate detection"
                  className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shrink-0"
                >
                  <option value="">Select Email column...</option>
                  {columns.map((col) => (
                    <option key={col.id} value={col.id}>
                      {col.label}
                    </option>
                  ))}
                </select>
              </div>

              {!emailColId ? (
                <div className="py-8 text-center text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
                  Choose the Email column above to scan for duplicate addresses.
                </div>
              ) : emailReport && emailReport.groups.length === 0 ? (
                <div className="py-8 text-center text-emerald-700 dark:text-emerald-400 bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-900/50 rounded-lg">
                  No duplicate email addresses found in this column.
                </div>
              ) : (
                emailReport && (
                  <>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                      <span>
                        <strong className="font-semibold">{emailReport.groups.length}</strong> duplicate email
                        {emailReport.groups.length === 1 ? '' : 's'} ({emailReport.totalDuplicateRows} matching records).
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={selectAllExtraDupes}
                          className="text-blue-600 dark:text-blue-400 font-medium hover:underline"
                        >
                          Select extras (keep 1st)
                        </button>
                        {selectedDupeRowIds.size > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDupeRowIds(new Set());
                              setConfirmDeleteDupes(false);
                            }}
                            className="text-slate-500 hover:underline"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                      {emailReport.groups.map((group) => (
                        <div
                          key={group.normalizedEmail}
                          className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden"
                        >
                          <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                            <span className="font-mono text-[11px] font-medium text-slate-800 dark:text-slate-100 truncate">
                              {group.normalizedEmail}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                              {group.entries.length} rows
                            </span>
                          </div>
                          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {group.entries.map((entry, idx) => {
                              const row = rowById.get(entry.rowId);
                              const labelText = nameColId ? row?.cells[nameColId] : '';
                              const checked = selectedDupeRowIds.has(entry.rowId);
                              return (
                                <label
                                  key={entry.rowId}
                                  className="px-3 py-2 flex items-center gap-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    disabled={!canEdit}
                                    checked={checked}
                                    onChange={() => {
                                      setConfirmDeleteDupes(false);
                                      setSelectedDupeRowIds((prev) => {
                                        const next = new Set(prev);
                                        if (next.has(entry.rowId)) next.delete(entry.rowId);
                                        else next.add(entry.rowId);
                                        return next;
                                      });
                                    }}
                                    className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600"
                                  />
                                  <span className="font-mono text-[11px] text-slate-400 w-12 shrink-0">
                                    Row {entry.rowIndex + 1}
                                  </span>
                                  <span className="flex-1 min-w-0 truncate text-slate-800 dark:text-slate-100">
                                    {labelText || '—'}
                                  </span>
                                  <span className="text-[11px] text-slate-400 shrink-0">
                                    {idx === 0 ? 'First seen' : 'Duplicate'}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {confirmDeleteDupes
                          ? `Confirm deleting ${selectedDupeRowIds.size} selected row${selectedDupeRowIds.size === 1 ? '' : 's'}?`
                          : 'Nothing is merged or deleted automatically.'}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={onClose}
                          className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium"
                        >
                          Close
                        </button>
                        <button
                          type="button"
                          disabled={!canEdit || selectedDupeRowIds.size === 0}
                          onClick={() => {
                            if (!confirmDeleteDupes) {
                              setConfirmDeleteDupes(true);
                              return;
                            }
                            onDeleteDuplicateRows(Array.from(selectedDupeRowIds));
                            setSelectedDupeRowIds(new Set());
                            setConfirmDeleteDupes(false);
                            onClose();
                          }}
                          className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium disabled:opacity-40"
                        >
                          {confirmDeleteDupes
                            ? `Confirm delete (${selectedDupeRowIds.size})`
                            : `Delete selected (${selectedDupeRowIds.size})`}
                        </button>
                      </div>
                    </div>
                  </>
                )
              )}
            </div>
          )}

          {/* BULK EDIT / CLEAR / DELETE */}
          {tab === 'bulk' && (
            <div className="space-y-4">
              <p className="text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <PencilLine className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                <span>
                  {selectedRowCount > 0
                    ? `Active selection: ${selectedRowCount} row${selectedRowCount === 1 ? '' : 's'}${selectedRangeLabel ? ` (${selectedRangeLabel})` : ''}.`
                    : 'Select one or more rows in the spreadsheet to run bulk actions.'}
                </span>
              </p>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5">
                <span className="font-medium text-slate-800 dark:text-slate-100 block">
                  Bulk edit column across selected rows
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <select
                    value={bulkColId}
                    onChange={(e) => setBulkColId(e.target.value)}
                    className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    {columns.map((col) => (
                      <option key={col.id} value={col.id}>
                        {col.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={bulkValue}
                    onChange={(e) => setBulkValue(e.target.value)}
                    placeholder="New value for selected rows..."
                    className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <button
                  type="button"
                  disabled={!canEdit || selectedRowCount === 0 || !bulkColId}
                  onClick={() => {
                    onBulkEditColumn(bulkColId, bulkValue);
                    onClose();
                  }}
                  className="btn-brand-primary px-3.5 py-1.5 rounded-lg font-medium disabled:opacity-40"
                >
                  Apply to {selectedRowCount} row{selectedRowCount === 1 ? '' : 's'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={!canEdit || selectedRowCount === 0}
                  onClick={() => {
                    onBulkClearSelection();
                    onClose();
                  }}
                  className="px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 font-medium text-left disabled:opacity-40"
                >
                  Clear selected cell contents
                </button>
                <button
                  type="button"
                  disabled={!canEdit || selectedRowCount === 0}
                  onClick={() => {
                    onClose();
                    onRequestBulkDeleteSelection();
                  }}
                  className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/35 font-medium text-left disabled:opacity-40"
                >
                  Delete {selectedRowCount} selected row{selectedRowCount === 1 ? '' : 's'}...
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
