import { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Replace, X } from 'lucide-react';

interface FindReplaceDialogProps {
  open: boolean;
  onClose: () => void;
  findValue: string;
  onFindChange: (value: string) => void;
  replaceValue: string;
  onReplaceChange: (value: string) => void;
  matchCase: boolean;
  onMatchCaseChange: (checked: boolean) => void;
  matchWholeCell: boolean;
  onMatchWholeCellChange: (checked: boolean) => void;
  matchCount: number;
  activeMatchIndex: number;
  onPrevMatch: () => void;
  onNextMatch: () => void;
  onReplaceCurrent: () => void;
  onReplaceAll: () => void;
  canEdit: boolean;
}

export function FindReplaceDialog({
  open,
  onClose,
  findValue,
  onFindChange,
  replaceValue,
  onReplaceChange,
  matchCase,
  onMatchCaseChange,
  matchWholeCell,
  onMatchWholeCellChange,
  matchCount,
  activeMatchIndex,
  onPrevMatch,
  onNextMatch,
  onReplaceCurrent,
  onReplaceAll,
  canEdit,
}: FindReplaceDialogProps) {
  const findInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }, 20);
    return () => window.clearTimeout(t);
  }, [open]);

  if (!open) return null;

  const hasQuery = findValue.length > 0;
  const displayIndex = matchCount > 0 ? Math.min(activeMatchIndex + 1, matchCount) : 0;

  return (
    <div
      role="dialog"
      aria-label="Find and replace"
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
      className="fixed top-20 right-4 sm:right-6 z-50 w-[min(360px,calc(100vw-2rem))] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-[0_14px_38px_-10px_rgba(15,23,42,0.22)] dark:shadow-[0_18px_42px_-12px_rgba(0,0,0,0.7)] overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
          <Replace className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
          <span>Find &amp; Replace</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close find and replace"
          className="h-6 w-6 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="p-3.5 space-y-3">
        <div className="space-y-1.5">
          <label
            htmlFor="sheet-find-input"
            className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
          >
            Find
          </label>
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 h-9 focus-within:border-blue-600 dark:focus-within:border-blue-400 transition-colors">
            <input
              ref={findInputRef}
              id="sheet-find-input"
              type="text"
              value={findValue}
              onChange={(e) => onFindChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (e.shiftKey) onPrevMatch();
                  else onNextMatch();
                }
              }}
              placeholder="Text to find across all rows"
              className="flex-1 min-w-0 bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
            />
            {hasQuery && (
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                {matchCount > 0 ? `${displayIndex}/${matchCount}` : '0'}
              </span>
            )}
            <div className="flex items-center shrink-0">
              <button
                type="button"
                disabled={matchCount === 0}
                onClick={onPrevMatch}
                title="Previous match (Shift+Enter)"
                aria-label="Previous match"
                className="h-6 w-6 rounded inline-flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35"
              >
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={matchCount === 0}
                onClick={onNextMatch}
                title="Next match (Enter)"
                aria-label="Next match"
                className="h-6 w-6 rounded inline-flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35"
              >
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="sheet-replace-input"
            className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
          >
            Replace with
          </label>
          <input
            id="sheet-replace-input"
            type="text"
            value={replaceValue}
            onChange={(e) => onReplaceChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && canEdit && matchCount > 0) {
                e.preventDefault();
                onReplaceCurrent();
              }
            }}
            disabled={!canEdit}
            placeholder={canEdit ? 'Replacement text' : 'Read-only access'}
            className="w-full h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-blue-600 dark:focus:border-blue-400 disabled:opacity-50"
          />
        </div>

        <div className="flex items-center gap-4 pt-0.5">
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={matchCase}
              onChange={(e) => onMatchCaseChange(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500"
            />
            <span>Match case</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={matchWholeCell}
              onChange={(e) => onMatchWholeCellChange(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600 text-blue-600 focus:ring-blue-500"
            />
            <span>Match entire cell</span>
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            disabled={!canEdit || !hasQuery || matchCount === 0}
            onClick={onReplaceCurrent}
            className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
          >
            Replace
          </button>
          <button
            type="button"
            disabled={!canEdit || !hasQuery || matchCount === 0}
            onClick={onReplaceAll}
            className="h-8 px-3 rounded-lg btn-brand-primary text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
          >
            Replace all
          </button>
        </div>
      </div>
    </div>
  );
}
