import { useMemo, useState } from 'react';
import { AlertTriangle, Plus, Trash2, X } from 'lucide-react';
import type {
  CanonicalColumnType,
  ColumnFormatConfig,
  ColumnValidationRule,
  CurrencyCode,
  DateDisplayPattern,
  PipelineColumn,
  PipelineRow,
} from '../types/management.ts';
import {
  CANONICAL_COLUMN_TYPES,
  assessColumnTypeConversion,
  normalizeColumnType,
} from './columnEngine.ts';

interface ColumnSettingsModalProps {
  column: PipelineColumn;
  rows: readonly PipelineRow[];
  onSave: (updated: PipelineColumn) => void;
  onClose: () => void;
}

const CURRENCY_CODES: CurrencyCode[] = ['USD', 'EUR', 'GBP', 'CAD', 'JPY'];
const DATE_PATTERNS: Array<{ id: DateDisplayPattern; label: string }> = [
  { id: 'MMM D, YYYY', label: 'Jan 15, 2026' },
  { id: 'YYYY-MM-DD', label: '2026-01-15' },
  { id: 'MM/DD/YYYY', label: '01/15/2026' },
  { id: 'DD/MM/YYYY', label: '15/01/2026' },
];

export function ColumnSettingsModal({
  column,
  rows,
  onSave,
  onClose,
}: ColumnSettingsModalProps) {
  const [label, setLabel] = useState(column.label);
  const [type, setType] = useState<CanonicalColumnType>(() => normalizeColumnType(column.type));
  const [options, setOptions] = useState<string[]>(() => [...(column.options ?? [])]);
  const [newOption, setNewOption] = useState('');
  const [defaultValue, setDefaultValue] = useState(column.defaultValue ?? '');
  const [format, setFormat] = useState<ColumnFormatConfig>(() => ({ ...(column.format ?? {}) }));
  const [validation, setValidation] = useState<ColumnValidationRule>(() => ({
    ...(column.validation ?? {}),
  }));
  const [confirmConversion, setConfirmConversion] = useState(false);

  const assessment = useMemo(
    () =>
      assessColumnTypeConversion(
        rows,
        column.id,
        column.type,
        type,
        type === 'select' ? options : undefined
      ),
    [rows, column.id, column.type, type, options]
  );

  const hasConversionWarning = assessment.incompatibleCount > 0;

  const handleAddOption = () => {
    const trimmed = newOption.trim();
    if (!trimmed) return;
    if (!options.some((o) => o.toLowerCase() === trimmed.toLowerCase())) {
      setOptions((prev) => [...prev, trimmed]);
    }
    setNewOption('');
  };

  const commitSave = () => {
    const cleanedLabel = label.trim() || column.label;
    const cleanedOptions =
      type === 'select'
        ? options.map((o) => o.trim()).filter(Boolean)
        : undefined;

    const cleanedFormat: ColumnFormatConfig | undefined =
      type === 'currency' ||
      type === 'number' ||
      type === 'percentage' ||
      type === 'date' ||
      type === 'datetime'
        ? {
            ...(type === 'currency' && format.currencyCode ? { currencyCode: format.currencyCode } : {}),
            ...(format.decimals !== undefined && Number.isFinite(format.decimals)
              ? { decimals: Math.max(0, Math.min(4, Math.round(format.decimals))) }
              : {}),
            ...((type === 'currency' || type === 'number') && format.thousandsSeparator !== undefined
              ? { thousandsSeparator: format.thousandsSeparator }
              : {}),
            ...((type === 'date' || type === 'datetime') && format.datePattern
              ? { datePattern: format.datePattern }
              : {}),
            ...(type === 'datetime' && format.includeSeconds !== undefined
              ? { includeSeconds: format.includeSeconds }
              : {}),
          }
        : undefined;

    const hasValidation =
      Boolean(validation.required) ||
      validation.min !== undefined ||
      validation.max !== undefined ||
      validation.minLength !== undefined ||
      validation.maxLength !== undefined ||
      Boolean(validation.pattern?.trim());

    const nextValidation: ColumnValidationRule | undefined = hasValidation
      ? {
          ...(validation.required ? { required: true } : {}),
          ...(validation.min !== undefined && Number.isFinite(validation.min)
            ? { min: validation.min }
            : {}),
          ...(validation.max !== undefined && Number.isFinite(validation.max)
            ? { max: validation.max }
            : {}),
          ...(validation.minLength !== undefined && Number.isFinite(validation.minLength)
            ? { minLength: Math.max(0, Math.round(validation.minLength)) }
            : {}),
          ...(validation.maxLength !== undefined && Number.isFinite(validation.maxLength)
            ? { maxLength: Math.max(0, Math.round(validation.maxLength)) }
            : {}),
          ...(validation.pattern?.trim() ? { pattern: validation.pattern.trim() } : {}),
          ...(validation.message?.trim() ? { message: validation.message.trim() } : {}),
        }
      : undefined;

    onSave({
      ...column,
      label: cleanedLabel,
      type,
      options: cleanedOptions,
      defaultValue: defaultValue !== '' ? defaultValue : undefined,
      format:
        cleanedFormat && Object.keys(cleanedFormat).length > 0
          ? cleanedFormat
          : undefined,
      validation: nextValidation,
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (hasConversionWarning && !confirmConversion) {
      setConfirmConversion(true);
      return;
    }
    commitSave();
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-900/45 dark:bg-black/65"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="column-settings-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[88vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2
              id="column-settings-title"
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
            >
              Configure column
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Type, formatting, default value, and validation rules.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close column settings"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Name & Type */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="font-medium text-slate-700 dark:text-slate-300">Column name</span>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                required
                className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 dark:focus:border-blue-400"
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="font-medium text-slate-700 dark:text-slate-300">Data type</span>
              <select
                value={type}
                onChange={(e) => {
                  setType(e.target.value as CanonicalColumnType);
                  setConfirmConversion(false);
                }}
                className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 dark:focus:border-blue-400"
              >
                {CANONICAL_COLUMN_TYPES.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Conversion Warning */}
          {hasConversionWarning && (
            <div className="rounded-lg border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/35 px-3 py-2.5 text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-medium">
                  {assessment.incompatibleCount} of {assessment.totalNonEmpty} existing value
                  {assessment.totalNonEmpty === 1 ? '' : 's'} may not match this type.
                </p>
                <p className="text-[11px] opacity-90">
                  Existing values will be preserved as-is so nothing is deleted. Examples:{' '}
                  <span className="font-mono">{assessment.sampleIncompatible.join(', ')}</span>
                </p>
              </div>
            </div>
          )}

          {/* Single-select Options */}
          {type === 'select' && (
            <div className="space-y-2 rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-slate-50/50 dark:bg-slate-950/40">
              <span className="font-medium text-slate-700 dark:text-slate-300 block">
                Single-select options
              </span>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {options.length === 0 && (
                  <p className="text-[11px] text-slate-400">No options configured yet.</p>
                )}
                {options.map((opt, idx) => (
                  <div key={`${idx}-${opt}`} className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={opt}
                      onChange={(e) => {
                        const val = e.target.value;
                        setOptions((prev) => prev.map((item, i) => (i === idx ? val : item)));
                      }}
                      className="flex-1 h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setOptions((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label={`Remove option ${opt}`}
                      className="h-7 w-7 rounded inline-flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  value={newOption}
                  onChange={(e) => setNewOption(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddOption();
                    }
                  }}
                  placeholder="Add an option..."
                  className="flex-1 h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={handleAddOption}
                  className="h-7 px-2.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 font-medium"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  <span>Add</span>
                </button>
              </div>
            </div>
          )}

          {/* Formatting Options */}
          {(type === 'currency' || type === 'number' || type === 'percentage' || type === 'date' || type === 'datetime') && (
            <div className="space-y-2.5 rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-slate-50/50 dark:bg-slate-950/40">
              <span className="font-medium text-slate-700 dark:text-slate-300 block">
                Display formatting
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {type === 'currency' && (
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">Currency</span>
                    <select
                      value={format.currencyCode ?? 'USD'}
                      onChange={(e) =>
                        setFormat((prev) => ({
                          ...prev,
                          currencyCode: e.target.value as CurrencyCode,
                        }))
                      }
                      className="h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    >
                      {CURRENCY_CODES.map((code) => (
                        <option key={code} value={code}>
                          {code}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {(type === 'currency' || type === 'number' || type === 'percentage') && (
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">Decimal places</span>
                    <select
                      value={format.decimals === undefined ? '' : String(format.decimals)}
                      onChange={(e) =>
                        setFormat((prev) => ({
                          ...prev,
                          decimals: e.target.value === '' ? undefined : Number(e.target.value),
                        }))
                      }
                      className="h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    >
                      <option value="">Auto</option>
                      <option value="0">0</option>
                      <option value="1">1</option>
                      <option value="2">2</option>
                      <option value="3">3</option>
                      <option value="4">4</option>
                    </select>
                  </label>
                )}

                {(type === 'currency' || type === 'number') && (
                  <label className="flex items-center gap-2 pt-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={format.thousandsSeparator ?? true}
                      onChange={(e) =>
                        setFormat((prev) => ({
                          ...prev,
                          thousandsSeparator: e.target.checked,
                        }))
                      }
                      className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600"
                    />
                    <span className="text-slate-700 dark:text-slate-300">Thousands separator (1,000)</span>
                  </label>
                )}

                {(type === 'date' || type === 'datetime') && (
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">Date pattern</span>
                    <select
                      value={format.datePattern ?? 'MMM D, YYYY'}
                      onChange={(e) =>
                        setFormat((prev) => ({
                          ...prev,
                          datePattern: e.target.value as DateDisplayPattern,
                        }))
                      }
                      className="h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                    >
                      {DATE_PATTERNS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.id} ({p.label})
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {type === 'datetime' && (
                  <label className="flex items-center gap-2 pt-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(format.includeSeconds)}
                      onChange={(e) =>
                        setFormat((prev) => ({
                          ...prev,
                          includeSeconds: e.target.checked,
                        }))
                      }
                      className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600"
                    />
                    <span className="text-slate-700 dark:text-slate-300">Show seconds (HH:MM:SS)</span>
                  </label>
                )}
              </div>
            </div>
          )}

          {/* Default Value */}
          <label className="flex flex-col gap-1.5">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              Default value for new rows
            </span>
            {type === 'checkbox' ? (
              <select
                value={defaultValue === 'true' ? 'true' : ''}
                onChange={(e) => setDefaultValue(e.target.value)}
                className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="">Unchecked</option>
                <option value="true">Checked</option>
              </select>
            ) : type === 'select' && options.length > 0 ? (
              <select
                value={defaultValue}
                onChange={(e) => setDefaultValue(e.target.value)}
                className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="">— Empty —</option>
                {options.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type={
                  type === 'date'
                    ? 'date'
                    : type === 'datetime'
                      ? 'datetime-local'
                      : 'text'
                }
                value={defaultValue}
                onChange={(e) => setDefaultValue(e.target.value)}
                placeholder="Optional default value..."
                className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
              />
            )}
          </label>

          {/* Data Validation Rules */}
          <div className="space-y-2.5 rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-slate-50/50 dark:bg-slate-950/40">
            <span className="font-medium text-slate-700 dark:text-slate-300 block">
              Data validation rules
            </span>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(validation.required)}
                onChange={(e) =>
                  setValidation((prev) => ({ ...prev, required: e.target.checked }))
                }
                className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600"
              />
              <span className="text-slate-700 dark:text-slate-300">Required field (flag empty cells)</span>
            </label>

            {(type === 'number' || type === 'currency' || type === 'percentage') && (
              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">Minimum value</span>
                  <input
                    type="number"
                    step="any"
                    value={validation.min ?? ''}
                    onChange={(e) =>
                      setValidation((prev) => ({
                        ...prev,
                        min: e.target.value === '' ? undefined : Number(e.target.value),
                      }))
                    }
                    className="h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">Maximum value</span>
                  <input
                    type="number"
                    step="any"
                    value={validation.max ?? ''}
                    onChange={(e) =>
                      setValidation((prev) => ({
                        ...prev,
                        max: e.target.value === '' ? undefined : Number(e.target.value),
                      }))
                    }
                    className="h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </label>
              </div>
            )}

            {(type === 'text' || type === 'longText' || type === 'email' || type === 'phone' || type === 'url') && (
              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">Min length</span>
                  <input
                    type="number"
                    min="0"
                    value={validation.minLength ?? ''}
                    onChange={(e) =>
                      setValidation((prev) => ({
                        ...prev,
                        minLength: e.target.value === '' ? undefined : Number(e.target.value),
                      }))
                    }
                    className="h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">Max length</span>
                  <input
                    type="number"
                    min="0"
                    value={validation.maxLength ?? ''}
                    onChange={(e) =>
                      setValidation((prev) => ({
                        ...prev,
                        maxLength: e.target.value === '' ? undefined : Number(e.target.value),
                      }))
                    }
                    className="h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </label>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Regex pattern (optional)</span>
                <input
                  type="text"
                  value={validation.pattern ?? ''}
                  onChange={(e) =>
                    setValidation((prev) => ({ ...prev, pattern: e.target.value }))
                  }
                  placeholder="e.g. ^[A-Z]{2}-\d+"
                  className="h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[11px] text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">Custom message</span>
                <input
                  type="text"
                  value={validation.message ?? ''}
                  onChange={(e) =>
                    setValidation((prev) => ({ ...prev, message: e.target.value }))
                  }
                  placeholder="Shown on hover..."
                  className="h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn-brand-primary px-4 py-2 rounded-lg font-medium"
            >
              {hasConversionWarning && !confirmConversion
                ? 'Continue with warning'
                : 'Apply changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
