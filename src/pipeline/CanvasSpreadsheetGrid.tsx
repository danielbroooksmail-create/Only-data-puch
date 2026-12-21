import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Filter, Pencil, Plus, Trash2, X } from 'lucide-react';
import type {
  CellWrapMode,
  ConditionalFormatRule,
  ConditionalFormatTone,
  LeadTag,
  PipelineColumn,
  PipelineRow,
  SheetColumnType,
} from '../types/management.ts';
import type { SpreadsheetStore } from './types.ts';
import {
  evaluateConditionalFormat,
  isCheckboxChecked,
  normalizeColumnType,
  validateCellValue,
} from './columnEngine.ts';
import {
  isFormulaErrorText,
  isFormulaInput,
  shiftFormulaReferences,
} from './formulaEngine.ts';
import {
  getCellComments,
  getCellWrapping,
  getDisplayCellByIndex,
  getRawCellByIndex,
  getRowTags,
} from './model.ts';
import {
  HEADER_HEIGHT,
  ROW_HEIGHT,
  clampColumnWidth,
  clampRowHeight,
  computeFillSequence,
  computeGridLayout,
  domScrollTopToLogicalY,
  formatHtmlTable,
  formatTsvMatrix,
  getCellViewportRect,
  getTagsCellViewportRect,
  getVisualColumnScreenX,
  getVisibleRange,
  hitTestGrid,
  logicalYToDomScrollTop,
  normalizePastedValue,
  parseClipboardMatrix,
  type CellScreenRect,
  type GridLayoutMetrics,
} from './canvasLayout.ts';

export interface CellSelectionRange {
  anchorRowIdx: number;
  anchorColIdx: number;
  focusRowIdx: number;
  focusColIdx: number;
}

export interface NormalizedSelectionRange {
  anchorRowIdx: number;
  anchorColIdx: number;
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
  rowCount: number;
  colCount: number;
}

export interface EditingCellState {
  rowId: string;
  colId: string;
  value: string;
  quickEdit?: boolean;
}

export interface EditingColumnState {
  colId: string;
  label: string;
}

export interface CellBatchUpdate {
  rowId: string;
  colId: string;
  value: string;
}

export interface CanvasSpreadsheetGridHandle {
  scrollToCell: (rowIdx: number, colIdx: number) => void;
  focusGrid: () => void;
  clearClipboardIndicator: () => void;
  selectAll: () => void;
}

export interface CanvasSpreadsheetGridProps {
  /** Columnar in-memory store containing 100% of sheet rows. */
  store: SpreadsheetStore;
  /** Projection of visible row indices into `store.rowIds` (all matching rows, zero pagination). */
  viewRowIndices: Int32Array;
  /** Label shown in the sheet header/ARIA description. */
  sheetName: string;
  /** Active selection range in projected view coordinates. */
  selectedRange: CellSelectionRange | null;
  normalizedRange: NormalizedSelectionRange | null;
  selectedEmptyColIdx: number | null;
  onSelectRange: React.Dispatch<React.SetStateAction<CellSelectionRange | null>>;
  onSelectEmptyColIdx: (colIdx: number | null) => void;
  editingCell: EditingCellState | null;
  onStartEditCell: (state: EditingCellState) => void;
  onChangeEditingCell: (next: EditingCellState) => void;
  onCommitCell: (rowId: string, colId: string, value: string) => void;
  onCancelEditCell: () => void;
  onCellKeyDown: (
    e: React.KeyboardEvent<HTMLInputElement>,
    row: PipelineRow,
    colId: string,
    value: string,
    rowIdx: number,
    colIdx: number,
    quickEdit?: boolean
  ) => void;
  onMoveSelectionAfterEdit: (
    rowIdx: number,
    colIdx: number,
    dir: 'up' | 'down' | 'left' | 'right'
  ) => void;
  editingColumn: EditingColumnState | null;
  onStartEditColumn: (col: PipelineColumn) => void;
  onChangeEditingColumn: (next: EditingColumnState) => void;
  onCommitColumnLabel: (col: PipelineColumn, label: string) => void;
  onCancelEditColumn: () => void;
  /** Column width overrides (in px). */
  columnWidths: Record<string, number>;
  onResizeColumn: (colId: string, widthPx: number) => void;
  /** Active column filter lookup (used for filter badge highlight on header). */
  activeFilterColIds: ReadonlySet<string>;
  openFilterColId: string | null;
  onOpenColumnFilter: (col: PipelineColumn, anchorEl: HTMLElement) => void;
  onColumnContextMenu: (e: React.MouseEvent, col: PipelineColumn) => void;
  onInsertColumnAt: (index: number) => void;
  insertingColumn?: boolean;
  onInsertRowAt: (index?: number) => void;
  insertingRow?: boolean;
  onDeleteRow: (rowId: string) => void;
  onReorderColumn: (fromIndex: number, gapIndex: number) => void;
  onReorderRow: (fromIndex: number, gapIndex: number) => void;
  onBatchCellUpdates: (updates: CellBatchUpdate[], actionLabel: string) => void;
  onOpenRowTagPopover: (
    rowId: string,
    anchorRect: { top: number; bottom: number; left: number }
  ) => void;
  onRemoveRowTag: (rowId: string, tagId: string) => void;
  search: string;
  matchCellKeys: ReadonlySet<string>;
  activeMatch: { rowId: string; colId: string } | null;
  formatCellDisplay: (value: string, typeOrCol: SheetColumnType | PipelineColumn) => string;
  colIndexToLetter: (index: number) => string;
  getRowDtoByViewIndex: (viewRowIdx: number) => PipelineRow | undefined;
  getTagBadgeStyles: (color: string) => {
    backgroundColor: string;
    borderColor: string;
    dotColor: string;
  };
  emptyFilterMessage?: string | null;
  onClearFilters?: () => void;
  /** Max viewport height of the scrollable canvas container. Defaults to responsive calc. */
  maxHeightClassName?: string;
  /** Optional custom row height (px). Supports compact/standard/tall presets and drag resizing. */
  rowHeight?: number;
  /** Optional live callback when dragging a row border to resize row height. */
  onResizeRowHeight?: (heightPx: number) => void;
  /** Number of leading data columns pinned to the left beside the row gutter (0, 1, or 2). */
  frozenColumnCount?: number;
  /** Contextual right-click menu for a body cell. */
  onCellContextMenu?: (
    e: React.MouseEvent,
    info: { rowId: string; rowIndex: number; col: PipelineColumn; colIndex: number }
  ) => void;
  /** Contextual right-click menu for a row gutter identifier. */
  onRowContextMenu?: (
    e: React.MouseEvent,
    info: { rowId: string; rowIndex: number }
  ) => void;
  /** Optional permission gate to prevent editing/cutting/pasting/filling read-only or hidden cells. */
  canEditCell?: (col: PipelineColumn) => boolean;
  /** Optional sheet-level conditional formatting rules. */
  conditionalRules?: readonly ConditionalFormatRule[];
  /** Optional lookup returning a human-readable message for formula error cells. */
  getFormulaError?: (rowId: string, colId: string) => string | undefined;
}

interface ThemePalette {
  bg: string;
  headerBg: string;
  headerHoverBg: string;
  headerSelectedBg: string;
  headerText: string;
  headerMuted: string;
  headerSelectedText: string;
  gutterBg: string;
  gutterHoverBg: string;
  gutterSelectedBg: string;
  gutterText: string;
  gutterSelectedText: string;
  border: string;
  cellText: string;
  cellPlaceholder: string;
  rowHoverBg: string;
  rowSelectedBg: string;
  rangeBg: string;
  anchorBg: string;
  accent: string;
  searchBg: string;
  searchActiveBg: string;
  searchActiveRing: string;
  searchTextBg: string;
  commentCorner: string;
  danger: string;
  dangerBg: string;
  dropLine: string;
  tagText: string;
  tagPlusBg: string;
  tagPlusText: string;
  filterActiveBg: string;
  resizeLine: string;
  fillPreviewBg: string;
}

const LIGHT_PALETTE: ThemePalette = {
  bg: '#ffffff',
  headerBg: '#f8fafc',
  headerHoverBg: '#f1f5f9',
  headerSelectedBg: '#eff6ff',
  headerText: '#475569',
  headerMuted: '#94a3b8',
  headerSelectedText: '#1d4ed8',
  gutterBg: '#f8fafc',
  gutterHoverBg: '#f1f5f9',
  gutterSelectedBg: '#eff6ff',
  gutterText: '#94a3b8',
  gutterSelectedText: '#1d4ed8',
  border: '#e2e8f0',
  cellText: '#1e293b',
  cellPlaceholder: '#cbd5e1',
  rowHoverBg: 'rgba(248, 250, 252, 0.85)',
  rowSelectedBg: 'rgba(239, 246, 255, 0.45)',
  rangeBg: 'rgba(219, 234, 254, 0.48)',
  anchorBg: 'rgba(239, 246, 255, 0.72)',
  accent: '#2563eb',
  searchBg: '#fefce8',
  searchActiveBg: '#fef3c7',
  searchActiveRing: '#f59e0b',
  searchTextBg: '#fde68a',
  commentCorner: '#f59e0b',
  danger: '#dc2626',
  dangerBg: '#fef2f2',
  dropLine: '#2563eb',
  tagText: '#1e293b',
  tagPlusBg: '#f1f5f9',
  tagPlusText: '#64748b',
  filterActiveBg: '#dbeafe',
  resizeLine: '#3b82f6',
  fillPreviewBg: 'rgba(37, 99, 235, 0.08)',
};

const DARK_PALETTE: ThemePalette = {
  bg: '#0f172a',
  headerBg: '#1e293b',
  headerHoverBg: '#334155',
  headerSelectedBg: 'rgba(30, 58, 138, 0.55)',
  headerText: '#cbd5e1',
  headerMuted: '#64748b',
  headerSelectedText: '#93c5fd',
  gutterBg: '#0f172a',
  gutterHoverBg: '#1e293b',
  gutterSelectedBg: 'rgba(30, 58, 138, 0.55)',
  gutterText: '#64748b',
  gutterSelectedText: '#93c5fd',
  border: '#1e293b',
  cellText: '#e2e8f0',
  cellPlaceholder: '#334155',
  rowHoverBg: 'rgba(30, 41, 59, 0.45)',
  rowSelectedBg: 'rgba(30, 58, 138, 0.22)',
  rangeBg: 'rgba(30, 64, 175, 0.28)',
  anchorBg: 'rgba(30, 58, 138, 0.42)',
  accent: '#60a5fa',
  searchBg: 'rgba(120, 53, 15, 0.28)',
  searchActiveBg: 'rgba(120, 53, 15, 0.52)',
  searchActiveRing: '#fbbf24',
  searchTextBg: 'rgba(245, 158, 11, 0.35)',
  commentCorner: '#f59e0b',
  danger: '#f87171',
  dangerBg: 'rgba(127, 29, 29, 0.35)',
  dropLine: '#60a5fa',
  tagText: '#f1f5f9',
  tagPlusBg: '#1e293b',
  tagPlusText: '#94a3b8',
  filterActiveBg: 'rgba(30, 58, 138, 0.7)',
  resizeLine: '#60a5fa',
  fillPreviewBg: 'rgba(96, 165, 250, 0.12)',
};

const FONT_HEADER = '600 12px "Plus Jakarta Sans", "DM Sans", ui-sans-serif, system-ui, sans-serif';
const FONT_HEADER_LETTER = '600 10px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace';
const FONT_CELL = '400 13px "DM Sans", ui-sans-serif, system-ui, sans-serif';
const FONT_CELL_MONO = '400 12.5px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace';
const FONT_GUTTER = '500 11px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace';
const FONT_TAG = '500 11px "DM Sans", ui-sans-serif, system-ui, sans-serif';

const CONDITIONAL_BG_LIGHT: Record<ConditionalFormatTone, string> = {
  emerald: 'rgba(16, 185, 129, 0.14)',
  amber: 'rgba(245, 158, 11, 0.16)',
  rose: 'rgba(244, 63, 94, 0.14)',
  blue: 'rgba(59, 130, 246, 0.13)',
  slate: 'rgba(148, 163, 184, 0.16)',
};

const CONDITIONAL_BG_DARK: Record<ConditionalFormatTone, string> = {
  emerald: 'rgba(16, 185, 129, 0.2)',
  amber: 'rgba(245, 158, 11, 0.22)',
  rose: 'rgba(244, 63, 94, 0.22)',
  blue: 'rgba(59, 130, 246, 0.2)',
  slate: 'rgba(148, 163, 184, 0.18)',
};

function drawHeaderTypeGlyph(
  ctx: CanvasRenderingContext2D,
  type: SheetColumnType | 'tags',
  cx: number,
  cy: number,
  color: string
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.25;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const normalized = type === 'tags' ? 'tags' : normalizeColumnType(type);

  if (normalized === 'tags') {
    ctx.beginPath();
    ctx.moveTo(cx - 4.5, cy - 4);
    ctx.lineTo(cx, cy - 4);
    ctx.lineTo(cx + 4.5, cy + 0.5);
    ctx.lineTo(cx + 0.5, cy + 4.5);
    ctx.lineTo(cx - 4.5, cy - 0.5);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx - 2, cy - 1.5, 0.85, 0, Math.PI * 2);
    ctx.fill();
  } else if (normalized === 'select') {
    ctx.beginPath();
    ctx.arc(cx, cy, 4.4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 2.1, cy - 0.6);
    ctx.lineTo(cx, cy + 1.5);
    ctx.lineTo(cx + 2.1, cy - 0.6);
    ctx.stroke();
  } else if (normalized === 'date' || normalized === 'datetime') {
    ctx.strokeRect(cx - 4.2, cy - 3.4, 8.4, 7.6);
    ctx.beginPath();
    ctx.moveTo(cx - 4.2, cy - 1);
    ctx.lineTo(cx + 4.2, cy - 1);
    ctx.moveTo(cx - 2, cy - 4.6);
    ctx.lineTo(cx - 2, cy - 2.6);
    ctx.moveTo(cx + 2, cy - 4.6);
    ctx.lineTo(cx + 2, cy - 2.6);
    ctx.stroke();
    if (normalized === 'datetime') {
      ctx.beginPath();
      ctx.arc(cx + 2.5, cy + 2.5, 2.2, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (normalized === 'currency' || normalized === 'number') {
    ctx.beginPath();
    ctx.moveTo(cx - 4.2, cy - 2.8);
    ctx.lineTo(cx + 4.2, cy - 2.8);
    ctx.moveTo(cx - 4.2, cy + 0.2);
    ctx.lineTo(cx + 1.5, cy + 0.2);
    ctx.moveTo(cx - 4.2, cy + 3.2);
    ctx.lineTo(cx + 3, cy + 3.2);
    ctx.stroke();
  } else if (normalized === 'percentage') {
    ctx.beginPath();
    ctx.moveTo(cx - 3.8, cy + 3.8);
    ctx.lineTo(cx + 3.8, cy - 3.8);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx - 2.6, cy - 2.6, 1.3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 2.6, cy + 2.6, 1.3, 0, Math.PI * 2);
    ctx.stroke();
  } else if (normalized === 'checkbox') {
    ctx.strokeRect(cx - 4, cy - 4, 8, 8);
    ctx.beginPath();
    ctx.moveTo(cx - 2.2, cy + 0.2);
    ctx.lineTo(cx - 0.4, cy + 2);
    ctx.lineTo(cx + 2.6, cy - 1.8);
    ctx.stroke();
  } else if (normalized === 'longText') {
    ctx.beginPath();
    ctx.moveTo(cx - 4.2, cy - 3);
    ctx.lineTo(cx + 4.2, cy - 3);
    ctx.moveTo(cx - 4.2, cy);
    ctx.lineTo(cx + 4.2, cy);
    ctx.moveTo(cx - 4.2, cy + 3);
    ctx.lineTo(cx + 1.5, cy + 3);
    ctx.stroke();
  } else if (normalized === 'email') {
    ctx.strokeRect(cx - 4.5, cy - 3, 9, 6.2);
    ctx.beginPath();
    ctx.moveTo(cx - 4.2, cy - 2.8);
    ctx.lineTo(cx, cy + 0.4);
    ctx.lineTo(cx + 4.2, cy - 2.8);
    ctx.stroke();
  } else if (normalized === 'phone') {
    ctx.beginPath();
    ctx.moveTo(cx - 3.2, cy - 4);
    ctx.lineTo(cx - 1.2, cy - 2);
    ctx.lineTo(cx - 2.2, cy - 0.4);
    ctx.quadraticCurveTo(cx - 0.5, cy + 1.8, cx + 1.2, cy + 2.2);
    ctx.lineTo(cx + 2.4, cy + 1);
    ctx.lineTo(cx + 4, cy + 2.8);
    ctx.stroke();
  } else if (normalized === 'url') {
    ctx.beginPath();
    ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 4.2, cy);
    ctx.lineTo(cx + 4.2, cy);
    ctx.moveTo(cx, cy - 4.2);
    ctx.quadraticCurveTo(cx + 2.4, cy, cx, cy + 4.2);
    ctx.stroke();
  }

  ctx.restore();
}

function drawLockGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeRect(cx - 3.6, cy - 0.8, 7.2, 5.2);
  ctx.beginPath();
  ctx.arc(cx, cy - 0.8, 2.2, Math.PI, 0);
  ctx.stroke();
  ctx.restore();
}

function drawEyeOffGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 4.5, cy);
  ctx.quadraticCurveTo(cx, cy - 3.8, cx + 4.5, cy);
  ctx.quadraticCurveTo(cx, cy + 3.8, cx - 4.5, cy);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - 4, cy + 3.5);
  ctx.lineTo(cx + 4, cy - 3.5);
  ctx.stroke();
  ctx.restore();
}

function drawTrashGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 5, cy - 3.5);
  ctx.lineTo(cx + 5, cy - 3.5);
  ctx.moveTo(cx - 2, cy - 3.5);
  ctx.lineTo(cx - 2, cy - 5.2);
  ctx.lineTo(cx + 2, cy - 5.2);
  ctx.lineTo(cx + 2, cy - 3.5);
  ctx.moveTo(cx - 3.6, cy - 3.5);
  ctx.lineTo(cx - 3.1, cy + 4.8);
  ctx.lineTo(cx + 3.1, cy + 4.8);
  ctx.lineTo(cx + 3.6, cy - 3.5);
  ctx.moveTo(cx - 1.2, cy - 1);
  ctx.lineTo(cx - 1.1, cy + 2.8);
  ctx.moveTo(cx + 1.2, cy - 1);
  ctx.lineTo(cx + 1.1, cy + 2.8);
  ctx.stroke();
  ctx.restore();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (maxWidth <= 6 || !text) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW >= maxWidth) return '';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid)).width + ellipsisW <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, lo) + ellipsis;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2
): string[] {
  if (!text || maxWidth <= 6) return [''];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate;
    } else {
      if (line) {
        lines.push(line);
        if (lines.length === maxLines - 1) {
          lines.push(truncateText(ctx, words.slice(i).join(' '), maxWidth));
          return lines;
        }
      }
      line = truncateText(ctx, word, maxWidth);
    }
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [''];
}

export const CanvasSpreadsheetGrid = forwardRef<
  CanvasSpreadsheetGridHandle,
  CanvasSpreadsheetGridProps
>(function CanvasSpreadsheetGrid(props, ref) {
  const {
    store,
    viewRowIndices,
    sheetName,
    selectedRange,
    normalizedRange,
    selectedEmptyColIdx,
    onSelectRange,
    onSelectEmptyColIdx,
    editingCell,
    onStartEditCell,
    onChangeEditingCell,
    onCommitCell,
    onCancelEditCell,
    onCellKeyDown,
    onMoveSelectionAfterEdit,
    editingColumn,
    onStartEditColumn,
    onChangeEditingColumn,
    onCommitColumnLabel,
    onCancelEditColumn,
    columnWidths,
    onResizeColumn,
    activeFilterColIds,
    openFilterColId,
    onOpenColumnFilter,
    onColumnContextMenu,
    onInsertColumnAt,
    insertingColumn = false,
    onInsertRowAt,
    insertingRow = false,
    onDeleteRow,
    onReorderColumn,
    onReorderRow,
    onBatchCellUpdates,
    onOpenRowTagPopover,
    onRemoveRowTag,
    search,
    matchCellKeys,
    activeMatch,
    formatCellDisplay,
    colIndexToLetter,
    getRowDtoByViewIndex,
    getTagBadgeStyles,
    emptyFilterMessage,
    onClearFilters,
    maxHeightClassName = 'h-[calc(100vh-14.5rem)] min-h-[420px]',
    rowHeight: rowHeightProp = ROW_HEIGHT,
    onResizeRowHeight,
    frozenColumnCount = 0,
    onCellContextMenu,
    onRowContextMenu,
    canEditCell,
    conditionalRules,
    getFormulaError,
  } = props;

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const skipBlurCommitRef = useRef(false);

  const [viewportSize, setViewportSize] = useState({ width: 960, height: 480 });
  const [scrollPos, setScrollPos] = useState({ scrollLeft: 0, domScrollTop: 0 });
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined'
      ? document.documentElement.classList.contains('dark')
      : false
  );

  // Hover & drag interaction state
  const [hoveredCell, setHoveredCell] = useState<{
    rowIndex: number;
    colId: string;
  } | null>(null);
  const [hoveredRowIdx, setHoveredRowIdx] = useState<number | null>(null);
  const [hoveredHeaderColIdx, setHoveredHeaderColIdx] = useState<number | null>(null);
  const [hoveredTagsRowIdx, setHoveredTagsRowIdx] = useState<number | null>(null);
  const [hoveredActionRowIdx, setHoveredActionRowIdx] = useState<number | null>(null);
  const [cursor, setCursor] = useState<string>('default');

  const [resizingCol, setResizingCol] = useState<{
    colId: string;
    dataColIndex: number;
    startX: number;
    startWidth: number;
    currentWidth: number;
  } | null>(null);
  const [resizingRow, setResizingRow] = useState<{
    rowIndex: number;
    startY: number;
    startHeight: number;
    currentHeight: number;
  } | null>(null);
  const [draggingCol, setDraggingCol] = useState<{
    fromIndex: number;
    gapIndex: number;
  } | null>(null);
  const [draggingRow, setDraggingRow] = useState<{
    fromIndex: number;
    gapIndex: number;
  } | null>(null);
  const [fillDrag, setFillDrag] = useState<{
    source: NormalizedSelectionRange;
    targetRow: number;
    targetCol: number;
  } | null>(null);
  const [clipboardRange, setClipboardRange] = useState<{
    bounds: NormalizedSelectionRange;
    mode: 'copy' | 'cut';
  } | null>(null);

  const isSelectingRef = useRef(false);
  const lastPointerClientRef = useRef<{ x: number; y: number } | null>(null);
  const lastSelectedRowRef = useRef<number | null>(null);
  const lastSelectedColRef = useRef<number | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const dragColStartRef = useRef<{
    fromIndex: number;
    startX: number;
    active: boolean;
  } | null>(null);
  const dragRowStartRef = useRef<{
    fromIndex: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const fillDragRef = useRef(fillDrag);
  fillDragRef.current = fillDrag;
  const resizingColRef = useRef(resizingCol);
  resizingColRef.current = resizingCol;
  const resizingRowRef = useRef(resizingRow);
  resizingRowRef.current = resizingRow;
  const draggingColRef = useRef(draggingCol);
  draggingColRef.current = draggingCol;
  const draggingRowRef = useRef(draggingRow);
  draggingRowRef.current = draggingRow;

  // Apply live resize preview into layout without waiting for parent state round-trip
  const effectiveColumnWidths = useMemo(() => {
    if (!resizingCol) return columnWidths;
    return { ...columnWidths, [resizingCol.colId]: resizingCol.currentWidth };
  }, [columnWidths, resizingCol]);

  const effectiveRowHeight = resizingRow ? resizingRow.currentHeight : rowHeightProp;

  const rowCount = viewRowIndices.length;

  const layout: GridLayoutMetrics = useMemo(
    () =>
      computeGridLayout(store.columns, rowCount, {
        columnWidths: effectiveColumnWidths,
        showTagsColumn: true,
        rowHeight: effectiveRowHeight,
        headerHeight: HEADER_HEIGHT,
        frozenColumnCount,
      }),
    [store.columns, rowCount, effectiveColumnWidths, effectiveRowHeight, frozenColumnCount]
  );

  const bodyViewportHeight = Math.max(0, viewportSize.height - layout.headerHeight);
  const logicalScrollTop = useMemo(
    () => domScrollTopToLogicalY(layout, scrollPos.domScrollTop, bodyViewportHeight),
    [layout, scrollPos.domScrollTop, bodyViewportHeight]
  );

  // Observe dark mode class changes on <html>
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return;
    }
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  // Measure viewport dimensions with ResizeObserver
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const measure = () => {
      const nextW = Math.max(1, el.clientWidth);
      const nextH = Math.max(1, el.clientHeight);
      setViewportSize((prev) =>
        prev.width === nextW && prev.height === nextH
          ? prev
          : { width: nextW, height: nextH }
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scrollToCell = useCallback(
    (rowIdx: number, colIdx: number) => {
      const el = scrollContainerRef.current;
      if (!el) return;
      const bodyH = Math.max(1, el.clientHeight - layout.headerHeight);
      const dataW = Math.max(1, el.clientWidth - layout.gutterWidth - layout.actionWidth);

      // Vertical scroll
      const currentLogicalTop = domScrollTopToLogicalY(layout, el.scrollTop, bodyH);
      const cellTop = rowIdx * layout.rowHeight;
      const cellBottom = cellTop + layout.rowHeight;
      let nextLogicalTop = currentLogicalTop;
      if (cellTop < currentLogicalTop) {
        nextLogicalTop = cellTop;
      } else if (cellBottom > currentLogicalTop + bodyH) {
        nextLogicalTop = cellBottom - bodyH;
      }
      if (nextLogicalTop !== currentLogicalTop) {
        el.scrollTop = logicalYToDomScrollTop(layout, nextLogicalTop, bodyH);
      }

      // Horizontal scroll (respect frozen leading columns so target cell is never tucked underneath)
      const vIdx = layout.dataColToVisualIndex[colIdx];
      if (vIdx >= 0 && vIdx >= layout.frozenVisualColCount) {
        const slot = layout.visualColumns[vIdx];
        const minVisibleContentX = el.scrollLeft + layout.frozenWidth;
        const maxVisibleContentX = el.scrollLeft + dataW;
        if (slot.x < minVisibleContentX) {
          el.scrollLeft = Math.max(0, slot.x - layout.frozenWidth);
        } else if (slot.right > maxVisibleContentX) {
          el.scrollLeft = Math.max(0, slot.right - dataW);
        }
      }
    },
    [layout]
  );

  const focusGrid = useCallback(() => {
    scrollContainerRef.current?.focus({ preventScroll: true });
  }, []);

  const clearClipboardIndicator = useCallback(() => {
    setClipboardRange(null);
  }, []);

  const selectAll = useCallback(() => {
    if (rowCount === 0 || store.columns.length === 0) return;
    onCancelEditCell();
    onCancelEditColumn();
    onSelectEmptyColIdx(null);
    onSelectRange({
      anchorRowIdx: 0,
      anchorColIdx: 0,
      focusRowIdx: rowCount - 1,
      focusColIdx: store.columns.length - 1,
    });
  }, [rowCount, store.columns.length, onCancelEditCell, onCancelEditColumn, onSelectEmptyColIdx, onSelectRange]);

  useImperativeHandle(
    ref,
    () => ({ scrollToCell, focusGrid, clearClipboardIndicator, selectAll }),
    [scrollToCell, focusGrid, clearClipboardIndicator, selectAll]
  );

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const target = e.currentTarget;
    setScrollPos({
      scrollLeft: target.scrollLeft,
      domScrollTop: target.scrollTop,
    });
  }, []);

  // Compute fill preview bounds while dragging the fill handle
  const fillPreviewBounds = useMemo(() => {
    if (!fillDrag) return null;
    const { source, targetRow, targetCol } = fillDrag;
    const minRow = Math.min(source.minRow, targetRow);
    const maxRow = Math.max(source.maxRow, targetRow);
    const minCol = Math.min(source.minCol, targetCol);
    const maxCol = Math.max(source.maxCol, targetCol);
    if (
      minRow === source.minRow &&
      maxRow === source.maxRow &&
      minCol === source.minCol &&
      maxCol === source.maxCol
    ) {
      return null;
    }
    return { minRow, maxRow, minCol, maxCol };
  }, [fillDrag]);

  // ---------------------------------------------------------------------------
  // High-DPI Canvas Painting
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const palette = isDark ? DARK_PALETTE : LIGHT_PALETTE;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = viewportSize.width;
    const height = viewportSize.height;

    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Clear canvas background
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, width, height);

    const { scrollLeft } = scrollPos;
    const visible = getVisibleRange(
      layout,
      scrollLeft,
      logicalScrollTop,
      width,
      height,
      2
    );
    const dataRightClip = width - layout.actionWidth;
    const searchLower = search.trim().toLowerCase();

    const frozenRightX = layout.gutterWidth + layout.frozenWidth;
    const readOnlyBg = isDark ? 'rgba(30, 41, 59, 0.35)' : 'rgba(248, 250, 252, 0.75)';
    const hiddenBg = isDark ? 'rgba(15, 23, 42, 0.65)' : 'rgba(241, 245, 249, 0.7)';

    const paintCellSlot = (
      vr: number,
      rawRowIdx: number,
      rowId: string,
      y: number,
      isRowHovered: boolean,
      vc: number,
      opaqueBase: boolean
    ) => {
      const slot = layout.visualColumns[vc];
      if (!slot) return;
      const x = getVisualColumnScreenX(layout, vc, slot, scrollLeft);
      const w = slot.width;

      if (opaqueBase) {
        ctx.fillStyle = palette.bg;
        ctx.fillRect(x, y, w, layout.rowHeight);
        if (
          normalizedRange !== null &&
          vr >= normalizedRange.minRow &&
          vr <= normalizedRange.maxRow
        ) {
          ctx.fillStyle = palette.rowSelectedBg;
          ctx.fillRect(x, y, w, layout.rowHeight);
        } else if (isRowHovered) {
          ctx.fillStyle = palette.rowHoverBg;
          ctx.fillRect(x, y, w, layout.rowHeight);
        }
      }

      if (slot.kind === 'tags') {
        const tags = getRowTags(store, rowId);
        if (tags.length > 0) {
          ctx.font = FONT_TAG;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          let tx = x + 8;
          const maxRight = x + w - 8;
          for (let t = 0; t < tags.length; t += 1) {
            const tag = tags[t];
            const styles = getTagBadgeStyles(tag.color);
            const maxLabelW = Math.min(115, maxRight - tx - 22);
            if (maxLabelW < 22) break;
            const labelText = truncateText(ctx, tag.label, maxLabelW);
            const pillW = Math.ceil(ctx.measureText(labelText).width) + 20;
            const pillH = Math.min(22, layout.rowHeight - 8);
            const pillY = y + Math.floor((layout.rowHeight - pillH) / 2);

            drawRoundedRect(ctx, tx, pillY, pillW, pillH, 5);
            ctx.fillStyle = styles.backgroundColor;
            ctx.fill();
            ctx.strokeStyle = styles.borderColor;
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(tx + 8, pillY + pillH / 2, 3, 0, Math.PI * 2);
            ctx.fillStyle = styles.dotColor;
            ctx.fill();

            ctx.fillStyle = palette.tagText;
            ctx.fillText(labelText, tx + 14, pillY + pillH / 2 + 0.5);
            tx += pillW + 4;
            if (tx + 24 >= maxRight) break;
          }
        } else {
          ctx.font = FONT_TAG;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          ctx.fillStyle = palette.tagPlusText;
          ctx.globalAlpha = isRowHovered ? 0.95 : 0.55;
          ctx.fillText('+ Tag', x + 10, y + layout.rowHeight / 2);
          ctx.globalAlpha = 1;
        }
      } else {
        const col = store.columns[slot.dataColIndex];
        if (!col) return;
        const cellKey = `${rowId}:${col.id}`;
        const isDraggedCol = draggingCol?.fromIndex === slot.dataColIndex;
        const isColHidden = col.permission === 'hidden' || Boolean(col.hidden);
        const isColReadOnly = col.permission === 'readonly';
        const isInRange =
          normalizedRange !== null &&
          vr >= normalizedRange.minRow &&
          vr <= normalizedRange.maxRow &&
          slot.dataColIndex >= normalizedRange.minCol &&
          slot.dataColIndex <= normalizedRange.maxCol;
        const isAnchor =
          normalizedRange !== null &&
          vr === normalizedRange.anchorRowIdx &&
          slot.dataColIndex === normalizedRange.anchorColIdx;
        const isActiveMatch =
          activeMatch?.rowId === rowId && activeMatch?.colId === col.id;
        const isSearchMatch = searchLower !== '' && matchCellKeys.has(cellKey);

        if (isAnchor) {
          ctx.fillStyle = palette.anchorBg;
          ctx.fillRect(x, y, w, layout.rowHeight);
        } else if (isInRange) {
          ctx.fillStyle = palette.rangeBg;
          ctx.fillRect(x, y, w, layout.rowHeight);
        } else if (isActiveMatch) {
          ctx.fillStyle = palette.searchActiveBg;
          ctx.fillRect(x, y, w, layout.rowHeight);
        } else if (isSearchMatch) {
          ctx.fillStyle = palette.searchBg;
          ctx.fillRect(x, y, w, layout.rowHeight);
        } else if (isColHidden) {
          ctx.fillStyle = hiddenBg;
          ctx.fillRect(x, y, w, layout.rowHeight);
        } else if (isColReadOnly) {
          ctx.fillStyle = readOnlyBg;
          ctx.fillRect(x, y, w, layout.rowHeight);
        }

        if (isDraggedCol) ctx.globalAlpha = 0.45;
        if (isColHidden && !isDraggedCol) ctx.globalAlpha = 0.6;

        const rawVal = getDisplayCellByIndex(store, rawRowIdx, col.id);
        const isFormulaErr = isFormulaErrorText(rawVal);
        const canonicalType = normalizeColumnType(col.type);
        const condTone = evaluateConditionalFormat(rawVal, col, conditionalRules);
        if (condTone && !isAnchor && !isInRange && !isActiveMatch && !isSearchMatch) {
          ctx.fillStyle = (isDark ? CONDITIONAL_BG_DARK : CONDITIONAL_BG_LIGHT)[condTone];
          ctx.fillRect(x, y, w, layout.rowHeight);
        }

        const validationRes = col.validation && !isFormulaErr ? validateCellValue(rawVal, col) : null;

        if (canonicalType === 'checkbox' && !isFormulaErr) {
          const checked = isCheckboxChecked(rawVal);
          const boxSize = 15;
          const bx = Math.floor(x + (w - boxSize) / 2);
          const by = Math.floor(y + (layout.rowHeight - boxSize) / 2);
          drawRoundedRect(ctx, bx, by, boxSize, boxSize, 3.5);
          if (checked) {
            ctx.fillStyle = isColReadOnly ? palette.headerMuted : palette.accent;
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.8;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(bx + 3.5, by + 7.6);
            ctx.lineTo(bx + 6.4, by + 10.6);
            ctx.lineTo(bx + 11.4, by + 4.8);
            ctx.stroke();
          } else {
            ctx.fillStyle = isDark ? '#0f172a' : '#ffffff';
            ctx.fill();
            ctx.strokeStyle = isDark ? '#475569' : '#cbd5e1';
            ctx.lineWidth = 1.25;
            ctx.stroke();
          }
        } else {
          const displayStr = isFormulaErr ? rawVal : formatCellDisplay(rawVal, col);
          const hasDropdown = Boolean(col.options && col.options.length > 0);
          const isNumericOrDate =
            canonicalType === 'currency' ||
            canonicalType === 'number' ||
            canonicalType === 'percentage' ||
            canonicalType === 'date' ||
            canonicalType === 'datetime';
          const align = isFormulaErr ? 'center' : (col.align ?? (isNumericOrDate ? 'right' : 'left'));
          const wrapMode: CellWrapMode =
            getCellWrapping(store, rowId, col.id) ?? 'clip';
          const padLeft = 10;
          const padRight = hasDropdown ? 24 : 10;
          const maxTextW = Math.max(0, w - padLeft - padRight);

          ctx.font = isFormulaErr || isNumericOrDate ? FONT_CELL_MONO : FONT_CELL;
          ctx.textBaseline = 'middle';

          if (displayStr) {
            ctx.save();
            if (wrapMode !== 'overflow') {
              ctx.beginPath();
              ctx.rect(x + 2, y + 1, w - 4, layout.rowHeight - 2);
              ctx.clip();
            }

            const baseTextColor = isFormulaErr
              ? palette.danger
              : canonicalType === 'url' && !isColReadOnly
                ? palette.accent
                : isColReadOnly
                  ? palette.headerText
                  : palette.cellText;

            if (wrapMode === 'wrap') {
              const lines = wrapLines(ctx, displayStr, maxTextW, 2);
              ctx.fillStyle = baseTextColor;
              ctx.textAlign = align;
              const drawX =
                align === 'right'
                  ? x + w - padRight
                  : align === 'center'
                    ? x + w / 2
                    : x + padLeft;
              if (lines.length === 1) {
                ctx.fillText(lines[0], drawX, y + layout.rowHeight / 2);
              } else {
                ctx.fillText(lines[0], drawX, y + layout.rowHeight / 2 - 7);
                ctx.fillText(lines[1], drawX, y + layout.rowHeight / 2 + 7);
              }
            } else {
              const shown =
                wrapMode === 'overflow'
                  ? displayStr
                  : truncateText(ctx, displayStr, maxTextW);

              if (isSearchMatch && searchLower && align === 'left') {
                const foundAt = shown.toLowerCase().indexOf(searchLower);
                if (foundAt >= 0) {
                  const prefixW = ctx.measureText(shown.slice(0, foundAt)).width;
                  const matchW = ctx.measureText(
                    shown.slice(foundAt, foundAt + searchLower.length)
                  ).width;
                  ctx.fillStyle = palette.searchTextBg;
                  ctx.fillRect(
                    x + padLeft + prefixW - 1,
                    y + layout.rowHeight / 2 - 9,
                    matchW + 2,
                    18
                  );
                }
              }

              ctx.fillStyle = baseTextColor;
              ctx.textAlign = align;
              const drawX =
                align === 'right'
                  ? x + w - padRight
                  : align === 'center'
                    ? x + w / 2
                    : x + padLeft;
              ctx.fillText(shown, drawX, y + layout.rowHeight / 2);
            }
            ctx.restore();
          } else {
            ctx.fillStyle = palette.cellPlaceholder;
            ctx.textAlign = align;
            const drawX =
              align === 'right'
                ? x + w - padRight
                : align === 'center'
                  ? x + w / 2
                  : x + padLeft;
            ctx.fillText('—', drawX, y + layout.rowHeight / 2);
          }

          if (hasDropdown) {
            const cx = x + w - 12;
            const cy = y + layout.rowHeight / 2;
            ctx.strokeStyle = palette.headerMuted;
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.moveTo(cx - 3.2, cy - 1.5);
            ctx.lineTo(cx, cy + 1.8);
            ctx.lineTo(cx + 3.2, cy - 1.5);
            ctx.stroke();
          }
        }

        if (validationRes && !validationRes.valid) {
          ctx.fillStyle = palette.danger;
          ctx.fillRect(x, y + layout.rowHeight - 2, w, 2);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + 7, y);
          ctx.lineTo(x, y + 7);
          ctx.closePath();
          ctx.fill();
        }

        const comments = getCellComments(store, rowId, col.id);
        if (comments.length > 0) {
          ctx.fillStyle = palette.commentCorner;
          ctx.beginPath();
          ctx.moveTo(x + w - 8, y);
          ctx.lineTo(x + w, y);
          ctx.lineTo(x + w, y + 8);
          ctx.closePath();
          ctx.fill();
        }

        if (isActiveMatch && !isAnchor) {
          ctx.strokeStyle = palette.searchActiveRing;
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 1, y + 1, w - 2, layout.rowHeight - 2);
        }

        ctx.globalAlpha = 1;
      }

      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.floor(x + w) + 0.5, y);
      ctx.lineTo(Math.floor(x + w) + 0.5, y + layout.rowHeight);
      ctx.stroke();
    };

    // 1. Paint Body Cells (scrollable middle pane first, clipped past frozen columns)
    ctx.save();
    ctx.beginPath();
    ctx.rect(
      frozenRightX,
      layout.headerHeight,
      Math.max(0, dataRightClip - frozenRightX),
      Math.max(0, height - layout.headerHeight)
    );
    ctx.clip();

    if (rowCount > 0 && visible.endRow >= visible.startRow) {
      const startScrollCol = Math.max(visible.startVisualCol, layout.frozenVisualColCount);
      for (let vr = visible.startRow; vr <= visible.endRow; vr += 1) {
        const rawRowIdx = viewRowIndices[vr];
        const rowId = store.rowIds[rawRowIdx];
        if (rowId === undefined) continue;
        const y = layout.headerHeight + vr * layout.rowHeight - logicalScrollTop;
        const isRowHovered = hoveredRowIdx === vr;
        const isRowSelected =
          normalizedRange !== null &&
          vr >= normalizedRange.minRow &&
          vr <= normalizedRange.maxRow;

        if (isRowSelected) {
          ctx.fillStyle = palette.rowSelectedBg;
          ctx.fillRect(frozenRightX, y, dataRightClip - frozenRightX, layout.rowHeight);
        } else if (isRowHovered) {
          ctx.fillStyle = palette.rowHoverBg;
          ctx.fillRect(frozenRightX, y, dataRightClip - frozenRightX, layout.rowHeight);
        }

        for (let vc = startScrollCol; vc <= visible.endVisualCol; vc += 1) {
          paintCellSlot(vr, rawRowIdx, rowId, y, isRowHovered, vc, false);
        }

        ctx.strokeStyle = palette.border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(frozenRightX, Math.floor(y + layout.rowHeight) + 0.5);
        ctx.lineTo(dataRightClip, Math.floor(y + layout.rowHeight) + 0.5);
        ctx.stroke();
      }
    }
    ctx.restore();

    // 1b. Paint Frozen Leading Columns (solid surface above scrolling cells)
    if (layout.frozenVisualColCount > 0 && rowCount > 0 && visible.endRow >= visible.startRow) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(
        layout.gutterWidth,
        layout.headerHeight,
        Math.max(0, Math.min(layout.frozenWidth, dataRightClip - layout.gutterWidth)),
        Math.max(0, height - layout.headerHeight)
      );
      ctx.clip();

      for (let vr = visible.startRow; vr <= visible.endRow; vr += 1) {
        const rawRowIdx = viewRowIndices[vr];
        const rowId = store.rowIds[rawRowIdx];
        if (rowId === undefined) continue;
        const y = layout.headerHeight + vr * layout.rowHeight - logicalScrollTop;
        const isRowHovered = hoveredRowIdx === vr;

        for (let vc = 0; vc < layout.frozenVisualColCount; vc += 1) {
          paintCellSlot(vr, rawRowIdx, rowId, y, isRowHovered, vc, true);
        }

        ctx.strokeStyle = palette.border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(layout.gutterWidth, Math.floor(y + layout.rowHeight) + 0.5);
        ctx.lineTo(frozenRightX, Math.floor(y + layout.rowHeight) + 0.5);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Re-open body clip region for selection border, fill handle, and drag guides
    ctx.save();
    ctx.beginPath();
    ctx.rect(
      layout.gutterWidth,
      layout.headerHeight,
      Math.max(0, dataRightClip - layout.gutterWidth),
      Math.max(0, height - layout.headerHeight)
    );
    ctx.clip();

    // Active selection border + fill handle (drawn cleanly above cell grid lines)
    if (normalizedRange && rowCount > 0) {
      const startRect = getCellViewportRect(
        layout,
        normalizedRange.minRow,
        normalizedRange.minCol,
        scrollLeft,
        logicalScrollTop
      );
      const endRect = getCellViewportRect(
        layout,
        normalizedRange.maxRow,
        normalizedRange.maxCol,
        scrollLeft,
        logicalScrollTop
      );
      if (startRect && endRect) {
        const rx = startRect.x;
        const ry = startRect.y;
        const rw = endRect.x + endRect.width - startRect.x;
        const rh = endRect.y + endRect.height - startRect.y;
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2;
        ctx.strokeRect(rx + 1, ry + 1, rw - 2, rh - 2);

        // Anchor highlight ring inside multi-cell selection
        if (normalizedRange.rowCount > 1 || normalizedRange.colCount > 1) {
          const anchorRect = getCellViewportRect(
            layout,
            normalizedRange.anchorRowIdx,
            normalizedRange.anchorColIdx,
            scrollLeft,
            logicalScrollTop
          );
          if (anchorRect) {
            ctx.strokeStyle = palette.accent;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(
              anchorRect.x + 1,
              anchorRect.y + 1,
              anchorRect.width - 2,
              anchorRect.height - 2
            );
          }
        }

        // Bottom-right drag-to-fill handle
        const hx = endRect.x + endRect.width - 4;
        const hy = endRect.y + endRect.height - 4;
        ctx.fillStyle = palette.accent;
        ctx.fillRect(hx - 1, hy - 1, 7, 7);
        ctx.strokeStyle = palette.bg;
        ctx.lineWidth = 1;
        ctx.strokeRect(hx - 1, hy - 1, 7, 7);
      }
    }

    // Drag-to-fill target dashed preview rectangle
    if (fillPreviewBounds) {
      const startRect = getCellViewportRect(
        layout,
        fillPreviewBounds.minRow,
        fillPreviewBounds.minCol,
        scrollLeft,
        logicalScrollTop
      );
      const endRect = getCellViewportRect(
        layout,
        fillPreviewBounds.maxRow,
        fillPreviewBounds.maxCol,
        scrollLeft,
        logicalScrollTop
      );
      if (startRect && endRect) {
        const px = startRect.x;
        const py = startRect.y;
        const pw = endRect.x + endRect.width - startRect.x;
        const ph = endRect.y + endRect.height - startRect.y;
        ctx.save();
        ctx.fillStyle = palette.fillPreviewBg;
        ctx.fillRect(px, py, pw, ph);
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 3]);
        ctx.strokeRect(px + 1, py + 1, pw - 2, ph - 2);
        ctx.restore();
      }
    }

    // Active copy / cut range dashed indicator (Excel / Google Sheets feedback)
    if (clipboardRange && rowCount > 0) {
      const cb = clipboardRange.bounds;
      if (
        cb.maxRow < rowCount &&
        cb.maxCol < store.columns.length
      ) {
        const startRect = getCellViewportRect(
          layout,
          cb.minRow,
          cb.minCol,
          scrollLeft,
          logicalScrollTop
        );
        const endRect = getCellViewportRect(
          layout,
          cb.maxRow,
          cb.maxCol,
          scrollLeft,
          logicalScrollTop
        );
        if (startRect && endRect) {
          const cx = startRect.x;
          const cy = startRect.y;
          const cw = endRect.x + endRect.width - startRect.x;
          const ch = endRect.y + endRect.height - startRect.y;
          ctx.save();
          if (clipboardRange.mode === 'cut') {
            ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.35)' : 'rgba(248, 250, 252, 0.55)';
            ctx.fillRect(cx, cy, cw, ch);
          }
          ctx.strokeStyle = palette.accent;
          ctx.lineWidth = 1.75;
          ctx.setLineDash([6, 4]);
          ctx.strokeRect(cx + 1, cy + 1, cw - 2, ch - 2);
          ctx.restore();
        }
      }
    }

    // Drag-reorder drop indicators (column / row)
    if (draggingCol && draggingCol.gapIndex !== draggingCol.fromIndex && draggingCol.gapIndex !== draggingCol.fromIndex + 1) {
      const dropX =
        draggingCol.gapIndex < store.columns.length
          ? layout.gutterWidth +
            layout.visualColumns[layout.dataColToVisualIndex[draggingCol.gapIndex]].x -
            scrollLeft
          : layout.gutterWidth + layout.contentWidth - scrollLeft;
      ctx.fillStyle = palette.dropLine;
      ctx.fillRect(dropX - 1.5, layout.headerHeight, 3, height - layout.headerHeight);
    }

    if (draggingRow && draggingRow.gapIndex !== draggingRow.fromIndex && draggingRow.gapIndex !== draggingRow.fromIndex + 1) {
      const dropY =
        layout.headerHeight + draggingRow.gapIndex * layout.rowHeight - logicalScrollTop;
      ctx.fillStyle = palette.dropLine;
      ctx.fillRect(layout.gutterWidth, dropY - 1.5, dataRightClip - layout.gutterWidth, 3);
    }

    // Live column resize vertical guide line
    if (resizingCol) {
      const vIdx = layout.dataColToVisualIndex[resizingCol.dataColIndex];
      if (vIdx >= 0) {
        const slot = layout.visualColumns[vIdx];
        const rx = getVisualColumnScreenX(layout, vIdx, slot, scrollLeft) + slot.width;
        ctx.strokeStyle = palette.resizeLine;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(rx, 0);
        ctx.lineTo(rx, height);
        ctx.stroke();
      }
    }

    // Live row resize horizontal guide line
    if (resizingRow) {
      const ry =
        layout.headerHeight +
        (resizingRow.rowIndex + 1) * layout.rowHeight -
        logicalScrollTop;
      ctx.strokeStyle = palette.resizeLine;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, ry);
      ctx.lineTo(width, ry);
      ctx.stroke();
    }

    ctx.restore(); // end middle body clip

    // Subtle elevation divider along frozen column seam
    if (layout.frozenVisualColCount > 0) {
      ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.35)' : 'rgba(15, 23, 42, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.floor(frozenRightX) + 0.5, 0);
      ctx.lineTo(Math.floor(frozenRightX) + 0.5, height);
      ctx.stroke();
      if (scrollLeft > 0) {
        const grad = ctx.createLinearGradient(frozenRightX, 0, frozenRightX + 8, 0);
        grad.addColorStop(0, isDark ? 'rgba(0,0,0,0.42)' : 'rgba(15,23,42,0.08)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(frozenRightX + 1, 0, 8, height);
      }
    }

    // 2. Paint Sticky Left Row Gutter
    ctx.fillStyle = palette.gutterBg;
    ctx.fillRect(0, layout.headerHeight, layout.gutterWidth, height - layout.headerHeight);

    if (rowCount > 0 && visible.endRow >= visible.startRow) {
      ctx.font = FONT_GUTTER;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (let vr = visible.startRow; vr <= visible.endRow; vr += 1) {
        const rawRowIdx = viewRowIndices[vr];
        const y = layout.headerHeight + vr * layout.rowHeight - logicalScrollTop;
        const isSelectedRow =
          normalizedRange !== null &&
          vr >= normalizedRange.minRow &&
          vr <= normalizedRange.maxRow;
        const isHoveredRow = hoveredRowIdx === vr;

        if (isSelectedRow) {
          ctx.fillStyle = palette.gutterSelectedBg;
          ctx.fillRect(0, y, layout.gutterWidth, layout.rowHeight);
        } else if (isHoveredRow) {
          ctx.fillStyle = palette.gutterHoverBg;
          ctx.fillRect(0, y, layout.gutterWidth, layout.rowHeight);
        }

        ctx.fillStyle = isSelectedRow
          ? palette.gutterSelectedText
          : palette.gutterText;
        ctx.fillText(
          String(rawRowIdx + 1),
          layout.gutterWidth / 2,
          y + layout.rowHeight / 2
        );

        ctx.strokeStyle = palette.border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, Math.floor(y + layout.rowHeight) + 0.5);
        ctx.lineTo(layout.gutterWidth, Math.floor(y + layout.rowHeight) + 0.5);
        ctx.stroke();
      }
    }

    // Gutter right border
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(layout.gutterWidth - 0.5, layout.headerHeight);
    ctx.lineTo(layout.gutterWidth - 0.5, height);
    ctx.stroke();

    // 3. Paint Sticky Right Action Column (Delete Row)
    ctx.fillStyle = palette.bg;
    ctx.fillRect(dataRightClip, layout.headerHeight, layout.actionWidth, height - layout.headerHeight);

    if (rowCount > 0 && visible.endRow >= visible.startRow) {
      for (let vr = visible.startRow; vr <= visible.endRow; vr += 1) {
        const y = layout.headerHeight + vr * layout.rowHeight - logicalScrollTop;
        const isSelectedRow =
          normalizedRange !== null &&
          vr >= normalizedRange.minRow &&
          vr <= normalizedRange.maxRow;
        const isHoveredAction = hoveredActionRowIdx === vr;

        if (isHoveredAction) {
          ctx.fillStyle = palette.dangerBg;
          ctx.fillRect(dataRightClip, y, layout.actionWidth, layout.rowHeight);
        } else if (isSelectedRow) {
          ctx.fillStyle = palette.rowSelectedBg;
          ctx.fillRect(dataRightClip, y, layout.actionWidth, layout.rowHeight);
        } else if (hoveredRowIdx === vr) {
          ctx.fillStyle = palette.rowHoverBg;
          ctx.fillRect(dataRightClip, y, layout.actionWidth, layout.rowHeight);
        }

        drawTrashGlyph(
          ctx,
          dataRightClip + layout.actionWidth / 2,
          y + layout.rowHeight / 2,
          isHoveredAction ? palette.danger : palette.headerMuted
        );

        ctx.strokeStyle = palette.border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(dataRightClip, Math.floor(y + layout.rowHeight) + 0.5);
        ctx.lineTo(width, Math.floor(y + layout.rowHeight) + 0.5);
        ctx.stroke();
      }
    }

    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(dataRightClip + 0.5, layout.headerHeight);
    ctx.lineTo(dataRightClip + 0.5, height);
    ctx.stroke();

    // 4. Paint Sticky Top Header Bar
    ctx.fillStyle = palette.headerBg;
    ctx.fillRect(0, 0, width, layout.headerHeight);

    const paintHeaderSlot = (vc: number) => {
      const slot = layout.visualColumns[vc];
      if (!slot) return;
      const x = getVisualColumnScreenX(layout, vc, slot, scrollLeft);
      const w = slot.width;

      ctx.fillStyle = palette.headerBg;
      ctx.fillRect(x, 0, w, layout.headerHeight);

      if (slot.kind === 'tags') {
        drawHeaderTypeGlyph(ctx, 'tags', x + 16, layout.headerHeight / 2, palette.headerMuted);
        ctx.font = FONT_HEADER;
        ctx.fillStyle = palette.headerText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('Tags', x + 28, layout.headerHeight / 2);
      } else {
        const col = store.columns[slot.dataColIndex];
        if (!col) return;
        const isFullColSelected =
          (normalizedRange !== null &&
            rowCount > 0 &&
            normalizedRange.minRow === 0 &&
            normalizedRange.maxRow === rowCount - 1 &&
            slot.dataColIndex >= normalizedRange.minCol &&
            slot.dataColIndex <= normalizedRange.maxCol) ||
          (rowCount === 0 && selectedEmptyColIdx === slot.dataColIndex);
        const isHoveredHeader = hoveredHeaderColIdx === slot.dataColIndex;
        const hasFilter = activeFilterColIds.has(col.id);
        const isColHidden = col.permission === 'hidden' || Boolean(col.hidden);
        const isColReadOnly = col.permission === 'readonly';

        if (isFullColSelected) {
          ctx.fillStyle = palette.headerSelectedBg;
          ctx.fillRect(x, 0, w, layout.headerHeight);
        } else if (isHoveredHeader) {
          ctx.fillStyle = palette.headerHoverBg;
          ctx.fillRect(x, 0, w, layout.headerHeight);
        } else if (isColHidden) {
          ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.85)' : '#f1f5f9';
          ctx.fillRect(x, 0, w, layout.headerHeight);
        }

        let cursorX = x + 10;
        const colLetter = colIndexToLetter(slot.dataColIndex);
        ctx.font = FONT_HEADER_LETTER;
        ctx.fillStyle = isFullColSelected
          ? palette.headerSelectedText
          : palette.headerMuted;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(colLetter, cursorX, layout.headerHeight / 2);
        cursorX += ctx.measureText(colLetter).width + 6;

        if (col.type !== 'text') {
          drawHeaderTypeGlyph(
            ctx,
            col.type,
            cursorX + 4,
            layout.headerHeight / 2,
            isFullColSelected ? palette.headerSelectedText : palette.headerMuted
          );
          cursorX += 15;
        }

        let reserveRight = 10;
        if (isHoveredHeader) reserveRight = 56;
        else if (hasFilter) reserveRight = 30;
        else if (isColHidden || isColReadOnly) reserveRight = 24;

        const label = truncateText(
          ctx,
          col.label,
          Math.max(0, x + w - reserveRight - cursorX)
        );
        ctx.font = FONT_HEADER;
        ctx.fillStyle = isFullColSelected
          ? palette.headerSelectedText
          : isColHidden
            ? palette.headerMuted
            : palette.headerText;
        ctx.fillText(label, cursorX, layout.headerHeight / 2);

        if (!isHoveredHeader && !hasFilter && isColHidden) {
          drawEyeOffGlyph(ctx, x + w - 13, layout.headerHeight / 2, palette.headerMuted);
        } else if (!isHoveredHeader && !hasFilter && isColReadOnly) {
          drawLockGlyph(ctx, x + w - 13, layout.headerHeight / 2, palette.headerMuted);
        }

        if (hasFilter && !isHoveredHeader) {
          ctx.fillStyle = palette.filterActiveBg;
          drawRoundedRect(ctx, x + w - 26, layout.headerHeight / 2 - 9, 18, 18, 4);
          ctx.fill();
          ctx.fillStyle = palette.accent;
          ctx.beginPath();
          ctx.arc(x + w - 17, layout.headerHeight / 2, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.floor(x + w) + 0.5, 0);
      ctx.lineTo(Math.floor(x + w) + 0.5, layout.headerHeight);
      ctx.stroke();
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(
      frozenRightX,
      0,
      Math.max(0, dataRightClip - frozenRightX),
      layout.headerHeight
    );
    ctx.clip();

    const startScrollHeaderCol = Math.max(visible.startVisualCol, layout.frozenVisualColCount);
    for (let vc = startScrollHeaderCol; vc <= visible.endVisualCol; vc += 1) {
      paintHeaderSlot(vc);
    }

    if (draggingCol && draggingCol.gapIndex !== draggingCol.fromIndex && draggingCol.gapIndex !== draggingCol.fromIndex + 1) {
      const dropX =
        draggingCol.gapIndex < store.columns.length
          ? layout.gutterWidth +
            layout.visualColumns[layout.dataColToVisualIndex[draggingCol.gapIndex]].x -
            scrollLeft
          : layout.gutterWidth + layout.contentWidth - scrollLeft;
      ctx.fillStyle = palette.dropLine;
      ctx.fillRect(dropX - 1.5, 0, 3, layout.headerHeight);
    }
    ctx.restore();

    if (layout.frozenVisualColCount > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(
        layout.gutterWidth,
        0,
        Math.max(0, Math.min(layout.frozenWidth, dataRightClip - layout.gutterWidth)),
        layout.headerHeight
      );
      ctx.clip();
      for (let vc = 0; vc < layout.frozenVisualColCount; vc += 1) {
        paintHeaderSlot(vc);
      }
      ctx.restore();
    }

    // Header top-left `#` corner
    ctx.fillStyle = palette.headerBg;
    ctx.fillRect(0, 0, layout.gutterWidth, layout.headerHeight);
    ctx.font = FONT_GUTTER;
    ctx.fillStyle = palette.headerMuted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('#', layout.gutterWidth / 2, layout.headerHeight / 2);

    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(layout.gutterWidth - 0.5, 0);
    ctx.lineTo(layout.gutterWidth - 0.5, layout.headerHeight);
    ctx.moveTo(dataRightClip + 0.5, 0);
    ctx.lineTo(dataRightClip + 0.5, layout.headerHeight);
    ctx.moveTo(0, layout.headerHeight - 0.5);
    ctx.lineTo(width, layout.headerHeight - 0.5);
    ctx.stroke();

    ctx.restore();
  }, [
    store,
    store.revision,
    viewRowIndices,
    rowCount,
    layout,
    viewportSize,
    scrollPos,
    logicalScrollTop,
    isDark,
    normalizedRange,
    selectedEmptyColIdx,
    hoveredRowIdx,
    hoveredHeaderColIdx,
    hoveredActionRowIdx,
    activeFilterColIds,
    draggingCol,
    draggingRow,
    resizingCol,
    resizingRow,
    fillPreviewBounds,
    clipboardRange,
    search,
    matchCellKeys,
    activeMatch,
    formatCellDisplay,
    colIndexToLetter,
    getTagBadgeStyles,
    conditionalRules,
  ]);

  // ---------------------------------------------------------------------------
  // Pointer Interaction Handlers
  // ---------------------------------------------------------------------------
  const getLocalCoords = useCallback((clientX: number, clientY: number) => {
    const el = scrollContainerRef.current;
    if (!el) return { x: -1, y: -1, rect: null };
    const rect = el.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top, rect };
  }, []);

  const handleCanvasMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (resizingColRef.current || resizingRowRef.current || draggingColRef.current || draggingRowRef.current || fillDragRef.current || isSelectingRef.current) {
        return;
      }
      const { x, y } = getLocalCoords(e.clientX, e.clientY);
      const hit = hitTestGrid(
        layout,
        x,
        y,
        viewportSize.width,
        scrollPos.scrollLeft,
        logicalScrollTop,
        normalizedRange
      );

      let nextCursor = 'default';
      let nextRowIdx: number | null = null;
      let nextHeaderColIdx: number | null = null;
      let nextTagsRowIdx: number | null = null;
      let nextActionRowIdx: number | null = null;
      let nextCell: { rowIndex: number; colId: string } | null = null;

      if (hit.zone === 'col-resize') {
        nextCursor = 'col-resize';
        nextHeaderColIdx = hit.dataColIndex;
      } else if (hit.zone === 'row-resize') {
        nextCursor = 'row-resize';
        nextRowIdx = hit.rowIndex;
      } else if (hit.zone === 'fill-handle') {
        nextCursor = 'crosshair';
      } else if (hit.zone === 'col-header') {
        nextCursor = 'grab';
        nextHeaderColIdx = hit.dataColIndex;
      } else if (hit.zone === 'row-gutter') {
        nextCursor = 'grab';
        nextRowIdx = hit.rowIndex;
      } else if (hit.zone === 'action-cell') {
        nextCursor = 'pointer';
        nextRowIdx = hit.rowIndex;
        nextActionRowIdx = hit.rowIndex;
      } else if (hit.zone === 'tags-cell') {
        nextCursor = 'pointer';
        nextRowIdx = hit.rowIndex;
        nextTagsRowIdx = hit.rowIndex;
      } else if (hit.zone === 'cell') {
        nextCursor = 'cell';
        nextRowIdx = hit.rowIndex;
        nextCell = { rowIndex: hit.rowIndex, colId: hit.colId };
      }

      setCursor((prev) => (prev === nextCursor ? prev : nextCursor));
      setHoveredRowIdx((prev) => (prev === nextRowIdx ? prev : nextRowIdx));
      setHoveredHeaderColIdx((prev) => (prev === nextHeaderColIdx ? prev : nextHeaderColIdx));
      setHoveredTagsRowIdx((prev) => (prev === nextTagsRowIdx ? prev : nextTagsRowIdx));
      setHoveredActionRowIdx((prev) => (prev === nextActionRowIdx ? prev : nextActionRowIdx));
      setHoveredCell((prev) => {
        if (prev === null && nextCell === null) return prev;
        if (
          prev !== null &&
          nextCell !== null &&
          prev.rowIndex === nextCell.rowIndex &&
          prev.colId === nextCell.colId
        ) {
          return prev;
        }
        return nextCell;
      });
    },
    [layout, viewportSize.width, scrollPos.scrollLeft, logicalScrollTop, normalizedRange, getLocalCoords]
  );

  const handleCanvasMouseLeave = useCallback(() => {
    if (isSelectingRef.current || resizingColRef.current || resizingRowRef.current || draggingColRef.current || draggingRowRef.current || fillDragRef.current) {
      return;
    }
    setHoveredCell((prev) => (prev === null ? prev : null));
    setHoveredRowIdx((prev) => (prev === null ? prev : null));
    setHoveredHeaderColIdx((prev) => (prev === null ? prev : null));
    setHoveredTagsRowIdx((prev) => (prev === null ? prev : null));
    setHoveredActionRowIdx((prev) => (prev === null ? prev : null));
    setCursor((prev) => (prev === 'default' ? prev : 'default'));
  }, []);

  const handleCanvasMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      // Ignore clicks originating from DOM overlay controls (editors, buttons)
      if (e.target !== canvasRef.current) return;

      const { x, y } = getLocalCoords(e.clientX, e.clientY);
      const hit = hitTestGrid(
        layout,
        x,
        y,
        viewportSize.width,
        scrollPos.scrollLeft,
        logicalScrollTop,
        normalizedRange
      );

      // Focus the grid container for keyboard navigation
      if (hit.zone !== 'none') {
        scrollContainerRef.current?.focus({ preventScroll: true });
      }

      if (hit.zone === 'corner') {
        selectAll();
        return;
      }

      if (hit.zone === 'col-resize') {
        e.preventDefault();
        const col = store.columns[hit.dataColIndex];
        const vIdx = layout.dataColToVisualIndex[hit.dataColIndex];
        const currentW = layout.visualColumns[vIdx]?.width ?? 175;
        setResizingCol({
          colId: col.id,
          dataColIndex: hit.dataColIndex,
          startX: e.clientX,
          startWidth: currentW,
          currentWidth: currentW,
        });
        return;
      }

      if (hit.zone === 'row-resize') {
        e.preventDefault();
        setResizingRow({
          rowIndex: hit.rowIndex,
          startY: e.clientY,
          startHeight: layout.rowHeight,
          currentHeight: layout.rowHeight,
        });
        return;
      }

      if (hit.zone === 'fill-handle' && normalizedRange) {
        e.preventDefault();
        lastPointerClientRef.current = { x: e.clientX, y: e.clientY };
        setFillDrag({
          source: { ...normalizedRange },
          targetRow: hit.rowIndex,
          targetCol: hit.dataColIndex,
        });
        return;
      }

      if (hit.zone === 'col-header') {
        if (editingColumn?.colId === hit.colId) return;
        onCancelEditCell();
        onCancelEditColumn();
        if (e.shiftKey && lastSelectedColRef.current !== null && rowCount > 0) {
          onSelectEmptyColIdx(null);
          onSelectRange({
            anchorRowIdx: 0,
            anchorColIdx: lastSelectedColRef.current,
            focusRowIdx: rowCount - 1,
            focusColIdx: hit.dataColIndex,
          });
          return;
        }
        lastSelectedColRef.current = hit.dataColIndex;
        if (rowCount > 0) {
          onSelectEmptyColIdx(null);
          onSelectRange({
            anchorRowIdx: 0,
            anchorColIdx: hit.dataColIndex,
            focusRowIdx: rowCount - 1,
            focusColIdx: hit.dataColIndex,
          });
        } else {
          onSelectEmptyColIdx(hit.dataColIndex);
        }
        dragColStartRef.current = {
          fromIndex: hit.dataColIndex,
          startX: e.clientX,
          active: false,
        };
        return;
      }

      if (hit.zone === 'row-gutter') {
        onCancelEditCell();
        onCancelEditColumn();
        const maxC = Math.max(0, store.columns.length - 1);
        if (e.shiftKey && lastSelectedRowRef.current !== null) {
          onSelectRange({
            anchorRowIdx: lastSelectedRowRef.current,
            anchorColIdx: 0,
            focusRowIdx: hit.rowIndex,
            focusColIdx: maxC,
          });
          return;
        }
        lastSelectedRowRef.current = hit.rowIndex;
        onSelectRange({
          anchorRowIdx: hit.rowIndex,
          anchorColIdx: 0,
          focusRowIdx: hit.rowIndex,
          focusColIdx: maxC,
        });
        dragRowStartRef.current = {
          fromIndex: hit.rowIndex,
          startY: e.clientY,
          active: false,
        };
        return;
      }

      if (hit.zone === 'action-cell') {
        const rawIdx = viewRowIndices[hit.rowIndex];
        const rowId = store.rowIds[rawIdx];
        if (rowId) onDeleteRow(rowId);
        return;
      }

      if (hit.zone === 'tags-cell') {
        const rawIdx = viewRowIndices[hit.rowIndex];
        const rowId = store.rowIds[rawIdx];
        const el = scrollContainerRef.current;
        if (rowId && el) {
          const cellRect = getTagsCellViewportRect(
            layout,
            hit.rowIndex,
            scrollPos.scrollLeft,
            logicalScrollTop
          );
          if (cellRect) {
            const box = el.getBoundingClientRect();
            onOpenRowTagPopover(rowId, {
              top: box.top + cellRect.y,
              bottom: box.top + cellRect.y + cellRect.height,
              left: box.left + cellRect.x,
            });
          }
        }
        return;
      }

      if (hit.zone === 'cell') {
        const rawIdx = viewRowIndices[hit.rowIndex];
        const rowId = store.rowIds[rawIdx];
        if (!rowId) return;

        onCancelEditColumn();
        onSelectEmptyColIdx(null);

        if (e.shiftKey && selectedRange) {
          onSelectRange({
            ...selectedRange,
            focusRowIdx: hit.rowIndex,
            focusColIdx: hit.dataColIndex,
          });
        } else {
          const clickedCol = store.columns[hit.dataColIndex];
          if (
            clickedCol &&
            normalizeColumnType(clickedCol.type) === 'checkbox' &&
            (!canEditCell || canEditCell(clickedCol))
          ) {
            const cellRect = getCellViewportRect(
              layout,
              hit.rowIndex,
              hit.dataColIndex,
              scrollPos.scrollLeft,
              logicalScrollTop
            );
            if (cellRect) {
              const cx = cellRect.x + cellRect.width / 2;
              const cy = cellRect.y + cellRect.height / 2;
              if (Math.abs(x - cx) <= 13 && Math.abs(y - cy) <= 13) {
                const currentRaw = getRawCellByIndex(store, rawIdx, clickedCol.id);
                onCommitCell(rowId, clickedCol.id, isCheckboxChecked(currentRaw) ? '' : 'true');
              }
            }
          }
          isSelectingRef.current = true;
          lastPointerClientRef.current = { x: e.clientX, y: e.clientY };
          lastSelectedRowRef.current = hit.rowIndex;
          lastSelectedColRef.current = hit.dataColIndex;
          onSelectRange({
            anchorRowIdx: hit.rowIndex,
            anchorColIdx: hit.dataColIndex,
            focusRowIdx: hit.rowIndex,
            focusColIdx: hit.dataColIndex,
          });
        }
      }
    },
    [
      layout,
      viewportSize.width,
      scrollPos.scrollLeft,
      logicalScrollTop,
      normalizedRange,
      selectedRange,
      store.columns,
      store.rowIds,
      viewRowIndices,
      rowCount,
      editingColumn,
      getLocalCoords,
      onCancelEditCell,
      onCancelEditColumn,
      onSelectRange,
      onSelectEmptyColIdx,
      onDeleteRow,
      onOpenRowTagPopover,
      selectAll,
      canEditCell,
      onCommitCell,
    ]
  );

  // Auto-fill downward to last contiguous non-empty row in an adjacent column (Excel / Sheets double-click fill handle).
  const autoFillDownFromSelection = useCallback(
    (source: NormalizedSelectionRange) => {
      if (source.maxRow >= rowCount - 1) return;
      // Pick reference column: left neighbor if non-empty right below, otherwise right neighbor.
      const candidateCols: number[] = [];
      if (source.minCol > 0) candidateCols.push(source.minCol - 1);
      if (source.maxCol + 1 < store.columns.length) candidateCols.push(source.maxCol + 1);
      let refColIdx = -1;
      let lastFillRow = source.maxRow;
      for (const cIdx of candidateCols) {
        const refColId = store.columns[cIdx]?.id;
        if (!refColId) continue;
        const nextRowRaw = viewRowIndices[source.maxRow + 1];
        if (nextRowRaw === undefined) continue;
        if (!getRawCellByIndex(store, nextRowRaw, refColId).trim()) continue;
        let end = source.maxRow + 1;
        while (end + 1 < rowCount) {
          const rRaw = viewRowIndices[end + 1];
          if (rRaw === undefined || !getRawCellByIndex(store, rRaw, refColId).trim()) {
            break;
          }
          end += 1;
        }
        refColIdx = cIdx;
        lastFillRow = end;
        break;
      }
      if (refColIdx < 0 || lastFillRow <= source.maxRow) return;
      const fillLen = lastFillRow - source.maxRow;
      const updates: CellBatchUpdate[] = [];
      for (let c = source.minCol; c <= source.maxCol; c += 1) {
        const col = store.columns[c];
        if (!col) continue;
        if (canEditCell && !canEditCell(col)) continue;
        const srcVals: string[] = [];
        for (let r = source.minRow; r <= source.maxRow; r += 1) {
          srcVals.push(getRawCellByIndex(store, viewRowIndices[r], col.id));
        }
        const anyFormula = srcVals.some((v) => isFormulaInput(v));
        const generated = anyFormula
          ? Array.from({ length: fillLen }, (_, i) => {
              const srcIdx = i % srcVals.length;
              const srcVal = srcVals[srcIdx];
              const dRow = (source.maxRow + 1 + i) - (source.minRow + srcIdx);
              return isFormulaInput(srcVal)
                ? shiftFormulaReferences(srcVal, dRow, 0)
                : srcVal;
            })
          : computeFillSequence(srcVals, fillLen);
        for (let i = 0; i < fillLen; i += 1) {
          const rowId = store.rowIds[viewRowIndices[source.maxRow + 1 + i]];
          if (rowId) updates.push({ rowId, colId: col.id, value: generated[i] });
        }
      }
      if (updates.length > 0) {
        onBatchCellUpdates(updates, 'Auto-filled range');
        onSelectRange({
          anchorRowIdx: source.minRow,
          anchorColIdx: source.minCol,
          focusRowIdx: lastFillRow,
          focusColIdx: source.maxCol,
        });
      }
    },
    [rowCount, store, viewRowIndices, canEditCell, onBatchCellUpdates, onSelectRange]
  );

  const handleCanvasDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.target !== canvasRef.current) return;
      const { x, y } = getLocalCoords(e.clientX, e.clientY);
      const hit = hitTestGrid(
        layout,
        x,
        y,
        viewportSize.width,
        scrollPos.scrollLeft,
        logicalScrollTop,
        normalizedRange
      );
      if (hit.zone === 'fill-handle' && normalizedRange) {
        autoFillDownFromSelection(normalizedRange);
        return;
      }
      if (hit.zone === 'col-resize') {
        const col = store.columns[hit.dataColIndex];
        const canvas = canvasRef.current;
        if (!col || !canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        let maxW = 0;
        ctx.font = FONT_HEADER;
        maxW = Math.max(maxW, ctx.measureText(col.label).width + 58);
        const isNumericOrDate =
          col.type === 'currency' || col.type === 'number' || col.type === 'date';
        ctx.font = isNumericOrDate ? FONT_CELL_MONO : FONT_CELL;
        const vis = getVisibleRange(
          layout,
          scrollPos.scrollLeft,
          logicalScrollTop,
          viewportSize.width,
          viewportSize.height,
          8
        );
        for (let vr = vis.startRow; vr <= vis.endRow; vr += 1) {
          const rawIdx = viewRowIndices[vr];
          if (rawIdx === undefined) continue;
          const display = formatCellDisplay(getDisplayCellByIndex(store, rawIdx, col.id), col);
          if (display) {
            maxW = Math.max(maxW, ctx.measureText(display).width + (col.options?.length ? 36 : 24));
          }
        }
        onResizeColumn(col.id, clampColumnWidth(Math.ceil(maxW)));
        return;
      }
      if (hit.zone === 'cell') {
        const col = store.columns[hit.dataColIndex];
        if (!col) return;
        if (canEditCell && !canEditCell(col)) return;
        const rawIdx = viewRowIndices[hit.rowIndex];
        const rowId = store.rowIds[rawIdx];
        if (!rowId) return;
        if (normalizeColumnType(col.type) === 'checkbox') {
          const currentRaw = getRawCellByIndex(store, rawIdx, col.id);
          onCommitCell(rowId, col.id, isCheckboxChecked(currentRaw) ? '' : 'true');
          return;
        }
        skipBlurCommitRef.current = false;
        setClipboardRange(null);
        onStartEditCell({
          rowId,
          colId: hit.colId,
          value: getRawCellByIndex(store, rawIdx, hit.colId),
          quickEdit: false,
        });
      } else if (hit.zone === 'col-header') {
        const col = store.columns[hit.dataColIndex];
        if (col) onStartEditColumn(col);
      }
    },
    [
      layout,
      viewportSize,
      scrollPos.scrollLeft,
      logicalScrollTop,
      normalizedRange,
      store,
      viewRowIndices,
      getLocalCoords,
      onStartEditCell,
      onStartEditColumn,
      onResizeColumn,
      formatCellDisplay,
      canEditCell,
      autoFillDownFromSelection,
      onCommitCell,
    ]
  );

  const handleCanvasContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const { x, y } = getLocalCoords(e.clientX, e.clientY);
      const hit = hitTestGrid(
        layout,
        x,
        y,
        viewportSize.width,
        scrollPos.scrollLeft,
        logicalScrollTop,
        normalizedRange
      );
      if (hit.zone === 'col-header') {
        const col = store.columns[hit.dataColIndex];
        if (col) {
          onColumnContextMenu(e, col);
        }
      } else if (hit.zone === 'cell') {
        const col = store.columns[hit.dataColIndex];
        const rawIdx = viewRowIndices[hit.rowIndex];
        const rowId = rawIdx !== undefined ? store.rowIds[rawIdx] : undefined;
        if (col && rowId) {
          onSelectRange({
            anchorRowIdx: hit.rowIndex,
            anchorColIdx: hit.dataColIndex,
            focusRowIdx: hit.rowIndex,
            focusColIdx: hit.dataColIndex,
          });
          if (onCellContextMenu) {
            onCellContextMenu(e, {
              rowId,
              rowIndex: hit.rowIndex,
              col,
              colIndex: hit.dataColIndex,
            });
          } else {
            onColumnContextMenu(e, col);
          }
        }
      } else if (hit.zone === 'row-gutter') {
        const rawIdx = viewRowIndices[hit.rowIndex];
        const rowId = rawIdx !== undefined ? store.rowIds[rawIdx] : undefined;
        if (rowId && onRowContextMenu) {
          onRowContextMenu(e, { rowId, rowIndex: hit.rowIndex });
        }
      }
    },
    [
      layout,
      viewportSize.width,
      scrollPos.scrollLeft,
      logicalScrollTop,
      normalizedRange,
      store.columns,
      store.rowIds,
      viewRowIndices,
      getLocalCoords,
      onColumnContextMenu,
      onCellContextMenu,
      onRowContextMenu,
      onSelectRange,
    ]
  );

  // Global window mousemove/mouseup for drag-select, resize, reorder, and fill-handle
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const resize = resizingColRef.current;
      if (resize) {
        const nextW = clampColumnWidth(resize.startWidth + (e.clientX - resize.startX));
        setResizingCol({ ...resize, currentWidth: nextW });
        return;
      }

      const rowResize = resizingRowRef.current;
      if (rowResize) {
        const nextH = clampRowHeight(rowResize.startHeight + (e.clientY - rowResize.startY));
        setResizingRow({ ...rowResize, currentHeight: nextH });
        return;
      }

      const fd = fillDragRef.current;
      if (fd) {
        lastPointerClientRef.current = { x: e.clientX, y: e.clientY };
        const { x, y } = getLocalCoords(e.clientX, e.clientY);
        const clampedX = Math.max(
          layout.gutterWidth + 4,
          Math.min(viewportSize.width - layout.actionWidth - 4, x)
        );
        const clampedY = Math.max(layout.headerHeight + 4, Math.min(viewportSize.height - 4, y));
        const hit = hitTestGrid(
          layout,
          clampedX,
          clampedY,
          viewportSize.width,
          scrollPos.scrollLeft,
          logicalScrollTop,
          null
        );
        if (hit.zone === 'cell') {
          const dr = Math.max(
            0,
            hit.rowIndex < fd.source.minRow
              ? fd.source.minRow - hit.rowIndex
              : hit.rowIndex > fd.source.maxRow
                ? hit.rowIndex - fd.source.maxRow
                : 0
          );
          const dc = Math.max(
            0,
            hit.dataColIndex < fd.source.minCol
              ? fd.source.minCol - hit.dataColIndex
              : hit.dataColIndex > fd.source.maxCol
                ? hit.dataColIndex - fd.source.maxCol
                : 0
          );
          // Snap fill to primary axis (Excel/Sheets behavior)
          if (dr >= dc) {
            setFillDrag((prev) =>
              prev && prev.targetRow === hit.rowIndex && prev.targetCol === fd.source.maxCol
                ? prev
                : { ...fd, targetRow: hit.rowIndex, targetCol: fd.source.maxCol }
            );
          } else {
            setFillDrag((prev) =>
              prev && prev.targetRow === fd.source.maxRow && prev.targetCol === hit.dataColIndex
                ? prev
                : { ...fd, targetRow: fd.source.maxRow, targetCol: hit.dataColIndex }
            );
          }
        }
        return;
      }

      if (dragColStartRef.current) {
        const start = dragColStartRef.current;
        if (!start.active && Math.abs(e.clientX - start.startX) > 6) {
          start.active = true;
        }
        if (start.active) {
          const { x } = getLocalCoords(e.clientX, e.clientY);
          const contentX = x - layout.gutterWidth + scrollPos.scrollLeft;
          let gapIndex = store.columns.length;
          for (let i = 0; i < store.columns.length; i += 1) {
            const vIdx = layout.dataColToVisualIndex[i];
            const slot = layout.visualColumns[vIdx];
            if (slot && contentX < slot.x + slot.width / 2) {
              gapIndex = i;
              break;
            }
          }
          setDraggingCol((prev) =>
            prev && prev.fromIndex === start.fromIndex && prev.gapIndex === gapIndex
              ? prev
              : { fromIndex: start.fromIndex, gapIndex }
          );
        }
        return;
      }

      if (dragRowStartRef.current) {
        const start = dragRowStartRef.current;
        if (!start.active && Math.abs(e.clientY - start.startY) > 6) {
          start.active = true;
        }
        if (start.active) {
          const { y } = getLocalCoords(e.clientX, e.clientY);
          const logicalY = y - layout.headerHeight + logicalScrollTop;
          const gapIndex = Math.max(
            0,
            Math.min(rowCount, Math.round(logicalY / layout.rowHeight))
          );
          setDraggingRow((prev) =>
            prev && prev.fromIndex === start.fromIndex && prev.gapIndex === gapIndex
              ? prev
              : { fromIndex: start.fromIndex, gapIndex }
          );
        }
        return;
      }

      if (isSelectingRef.current) {
        lastPointerClientRef.current = { x: e.clientX, y: e.clientY };
        const { x, y } = getLocalCoords(e.clientX, e.clientY);
        const clampedX = Math.max(
          layout.gutterWidth + 2,
          Math.min(viewportSize.width - layout.actionWidth - 2, x)
        );
        const clampedY = Math.max(layout.headerHeight + 2, Math.min(viewportSize.height - 2, y));
        const hit = hitTestGrid(
          layout,
          clampedX,
          clampedY,
          viewportSize.width,
          scrollPos.scrollLeft,
          logicalScrollTop,
          null
        );
        if (hit.zone === 'cell') {
          onSelectRange((prev) =>
            prev && prev.focusRowIdx === hit.rowIndex && prev.focusColIdx === hit.dataColIndex
              ? prev
              : prev
                ? { ...prev, focusRowIdx: hit.rowIndex, focusColIdx: hit.dataColIndex }
                : prev
          );
        }
      }
    };

    // Lazy auto-scroll loop: runs only while actively drag-selecting or dragging the fill handle
    const stopAutoScroll = () => {
      if (autoScrollRafRef.current !== null) {
        window.cancelAnimationFrame(autoScrollRafRef.current);
        autoScrollRafRef.current = null;
      }
    };
    const tickAutoScroll = () => {
      if (!(isSelectingRef.current || fillDragRef.current) || !lastPointerClientRef.current) {
        autoScrollRafRef.current = null;
        return;
      }
      const el = scrollContainerRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const lx = lastPointerClientRef.current.x - rect.left;
        const ly = lastPointerClientRef.current.y - rect.top;
        const edge = 28;
        let dx = 0;
        let dy = 0;
        if (ly < layout.headerHeight + edge) dy = -Math.min(28, (layout.headerHeight + edge - ly) * 0.7);
        else if (ly > rect.height - edge) dy = Math.min(28, (ly - (rect.height - edge)) * 0.7);
        if (lx < layout.gutterWidth + layout.frozenWidth + edge) dx = -Math.min(28, (layout.gutterWidth + layout.frozenWidth + edge - lx) * 0.7);
        else if (lx > rect.width - layout.actionWidth - edge) dx = Math.min(28, (lx - (rect.width - layout.actionWidth - edge)) * 0.7);
        if (dx !== 0 || dy !== 0) {
          el.scrollLeft += dx;
          el.scrollTop += dy;
          autoScrollRafRef.current = window.requestAnimationFrame(tickAutoScroll);
          return;
        }
      }
      autoScrollRafRef.current = null;
    };
    const maybeStartAutoScroll = () => {
      if (autoScrollRafRef.current === null && (isSelectingRef.current || fillDragRef.current)) {
        autoScrollRafRef.current = window.requestAnimationFrame(tickAutoScroll);
      }
    };

    const onMoveWithAutoScroll = (e: MouseEvent) => {
      onMove(e);
      if (isSelectingRef.current || fillDragRef.current) {
        maybeStartAutoScroll();
      }
    };

    const onUp = () => {
      stopAutoScroll();
      lastPointerClientRef.current = null;
      if (resizingColRef.current) {
        const done = resizingColRef.current;
        setResizingCol(null);
        onResizeColumn(done.colId, done.currentWidth);
      }

      if (resizingRowRef.current) {
        const done = resizingRowRef.current;
        setResizingRow(null);
        onResizeRowHeight?.(done.currentHeight);
      }

      if (fillDragRef.current) {
        const { source, targetRow, targetCol } = fillDragRef.current;
        setFillDrag(null);
        const updates: CellBatchUpdate[] = [];

        if (targetRow > source.maxRow) {
          const fillLen = targetRow - source.maxRow;
          for (let c = source.minCol; c <= source.maxCol; c += 1) {
            const col = store.columns[c];
            if (!col || (canEditCell && !canEditCell(col))) continue;
            const srcVals: string[] = [];
            for (let r = source.minRow; r <= source.maxRow; r += 1) {
              srcVals.push(getRawCellByIndex(store, viewRowIndices[r], col.id));
            }
            const hasFormula = srcVals.some((v) => isFormulaInput(v));
            const generated = hasFormula
              ? Array.from({ length: fillLen }, (_, i) => {
                  const srcIdx = i % srcVals.length;
                  const srcVal = srcVals[srcIdx];
                  const dRow = (source.maxRow + 1 + i) - (source.minRow + srcIdx);
                  return isFormulaInput(srcVal)
                    ? shiftFormulaReferences(srcVal, dRow, 0)
                    : srcVal;
                })
              : computeFillSequence(srcVals, fillLen);
            for (let i = 0; i < fillLen; i += 1) {
              const rowId = store.rowIds[viewRowIndices[source.maxRow + 1 + i]];
              if (rowId) updates.push({ rowId, colId: col.id, value: generated[i] });
            }
          }
          onSelectRange({
            anchorRowIdx: source.minRow,
            anchorColIdx: source.minCol,
            focusRowIdx: targetRow,
            focusColIdx: source.maxCol,
          });
        } else if (targetRow < source.minRow) {
          const fillLen = source.minRow - targetRow;
          for (let c = source.minCol; c <= source.maxCol; c += 1) {
            const col = store.columns[c];
            if (!col || (canEditCell && !canEditCell(col))) continue;
            const srcVals: string[] = [];
            for (let r = source.maxRow; r >= source.minRow; r -= 1) {
              srcVals.push(getRawCellByIndex(store, viewRowIndices[r], col.id));
            }
            const hasFormula = srcVals.some((v) => isFormulaInput(v));
            const generated = hasFormula
              ? Array.from({ length: fillLen }, (_, i) => {
                  const srcIdx = i % srcVals.length;
                  const srcVal = srcVals[srcIdx];
                  const dRow = (source.minRow - 1 - i) - (source.maxRow - srcIdx);
                  return isFormulaInput(srcVal)
                    ? shiftFormulaReferences(srcVal, dRow, 0)
                    : srcVal;
                })
              : computeFillSequence(srcVals, fillLen);
            for (let i = 0; i < fillLen; i += 1) {
              const rowId = store.rowIds[viewRowIndices[source.minRow - 1 - i]];
              if (rowId) updates.push({ rowId, colId: col.id, value: generated[i] });
            }
          }
          onSelectRange({
            anchorRowIdx: source.maxRow,
            anchorColIdx: source.minCol,
            focusRowIdx: targetRow,
            focusColIdx: source.maxCol,
          });
        } else if (targetCol > source.maxCol) {
          const fillLen = targetCol - source.maxCol;
          for (let r = source.minRow; r <= source.maxRow; r += 1) {
            const rawIdx = viewRowIndices[r];
            const rowId = store.rowIds[rawIdx];
            if (!rowId) continue;
            const srcVals: string[] = [];
            for (let c = source.minCol; c <= source.maxCol; c += 1) {
              srcVals.push(getRawCellByIndex(store, rawIdx, store.columns[c].id));
            }
            const hasFormula = srcVals.some((v) => isFormulaInput(v));
            const generated = hasFormula
              ? Array.from({ length: fillLen }, (_, i) => {
                  const srcIdx = i % srcVals.length;
                  const srcVal = srcVals[srcIdx];
                  const dCol = (source.maxCol + 1 + i) - (source.minCol + srcIdx);
                  return isFormulaInput(srcVal)
                    ? shiftFormulaReferences(srcVal, 0, dCol)
                    : srcVal;
                })
              : computeFillSequence(srcVals, fillLen);
            for (let i = 0; i < fillLen; i += 1) {
              const col = store.columns[source.maxCol + 1 + i];
              if (col && (!canEditCell || canEditCell(col))) {
                updates.push({ rowId, colId: col.id, value: generated[i] });
              }
            }
          }
          onSelectRange({
            anchorRowIdx: source.minRow,
            anchorColIdx: source.minCol,
            focusRowIdx: source.maxRow,
            focusColIdx: targetCol,
          });
        } else if (targetCol < source.minCol) {
          const fillLen = source.minCol - targetCol;
          for (let r = source.minRow; r <= source.maxRow; r += 1) {
            const rawIdx = viewRowIndices[r];
            const rowId = store.rowIds[rawIdx];
            if (!rowId) continue;
            const srcVals: string[] = [];
            for (let c = source.maxCol; c >= source.minCol; c -= 1) {
              srcVals.push(getRawCellByIndex(store, rawIdx, store.columns[c].id));
            }
            const hasFormula = srcVals.some((v) => isFormulaInput(v));
            const generated = hasFormula
              ? Array.from({ length: fillLen }, (_, i) => {
                  const srcIdx = i % srcVals.length;
                  const srcVal = srcVals[srcIdx];
                  const dCol = (source.minCol - 1 - i) - (source.maxCol - srcIdx);
                  return isFormulaInput(srcVal)
                    ? shiftFormulaReferences(srcVal, 0, dCol)
                    : srcVal;
                })
              : computeFillSequence(srcVals, fillLen);
            for (let i = 0; i < fillLen; i += 1) {
              const col = store.columns[source.minCol - 1 - i];
              if (col && (!canEditCell || canEditCell(col))) {
                updates.push({ rowId, colId: col.id, value: generated[i] });
              }
            }
          }
          onSelectRange({
            anchorRowIdx: source.minRow,
            anchorColIdx: source.maxCol,
            focusRowIdx: source.maxRow,
            focusColIdx: targetCol,
          });
        }

        if (updates.length > 0) {
          onBatchCellUpdates(updates, 'Filled cell range');
        }
      }

      if (dragColStartRef.current) {
        const start = dragColStartRef.current;
        const curr = draggingColRef.current;
        dragColStartRef.current = null;
        setDraggingCol(null);
        if (start.active && curr) {
          onReorderColumn(start.fromIndex, curr.gapIndex);
        }
      }

      if (dragRowStartRef.current) {
        const start = dragRowStartRef.current;
        const curr = draggingRowRef.current;
        dragRowStartRef.current = null;
        setDraggingRow(null);
        if (start.active && curr) {
          onReorderRow(start.fromIndex, curr.gapIndex);
        }
      }

      isSelectingRef.current = false;
    };

    window.addEventListener('mousemove', onMoveWithAutoScroll);
    window.addEventListener('mouseup', onUp);
    return () => {
      stopAutoScroll();
      window.removeEventListener('mousemove', onMoveWithAutoScroll);
      window.removeEventListener('mouseup', onUp);
    };
  }, [
    layout,
    viewportSize,
    scrollPos.scrollLeft,
    logicalScrollTop,
    rowCount,
    store,
    viewRowIndices,
    getLocalCoords,
    onResizeColumn,
    onResizeRowHeight,
    onBatchCellUpdates,
    onReorderColumn,
    onReorderRow,
    onSelectRange,
    canEditCell,
  ]);

  // ---------------------------------------------------------------------------
  // Clipboard Copy / Cut / Paste (Excel & Google Sheets compatible: HTML + TSV)
  // ---------------------------------------------------------------------------
  const buildSelectedMatrix = useCallback((): string[][] => {
    if (!normalizedRange) return [];
    const matrix: string[][] = [];
    for (let r = normalizedRange.minRow; r <= normalizedRange.maxRow; r += 1) {
      const rawIdx = viewRowIndices[r];
      const rowVals: string[] = [];
      for (let c = normalizedRange.minCol; c <= normalizedRange.maxCol; c += 1) {
        const colId = store.columns[c]?.id;
        rowVals.push(colId ? getRawCellByIndex(store, rawIdx, colId) : '');
      }
      matrix.push(rowVals);
    }
    return matrix;
  }, [normalizedRange, store, viewRowIndices]);

  const handleCopy = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (editingCell || editingColumn || !normalizedRange) return;
      const matrix = buildSelectedMatrix();
      if (matrix.length === 0) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', formatTsvMatrix(matrix));
      e.clipboardData.setData('text/html', formatHtmlTable(matrix));
      setClipboardRange({ bounds: { ...normalizedRange }, mode: 'copy' });
    },
    [editingCell, editingColumn, normalizedRange, buildSelectedMatrix]
  );

  const handleCut = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (editingCell || editingColumn || !normalizedRange) return;
      const matrix = buildSelectedMatrix();
      if (matrix.length === 0) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', formatTsvMatrix(matrix));
      e.clipboardData.setData('text/html', formatHtmlTable(matrix));
      setClipboardRange({ bounds: { ...normalizedRange }, mode: 'cut' });

      const updates: CellBatchUpdate[] = [];
      for (let r = normalizedRange.minRow; r <= normalizedRange.maxRow; r += 1) {
        const rowId = store.rowIds[viewRowIndices[r]];
        if (!rowId) continue;
        for (let c = normalizedRange.minCol; c <= normalizedRange.maxCol; c += 1) {
          const col = store.columns[c];
          if (!col) continue;
          if (canEditCell && !canEditCell(col)) continue;
          updates.push({ rowId, colId: col.id, value: '' });
        }
      }
      if (updates.length > 0) {
        onBatchCellUpdates(updates, 'Cut selected cells');
      }
    },
    [
      editingCell,
      editingColumn,
      normalizedRange,
      buildSelectedMatrix,
      store,
      viewRowIndices,
      canEditCell,
      onBatchCellUpdates,
    ]
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (editingCell || editingColumn || !normalizedRange) return;
      const plainText = e.clipboardData.getData('text/plain');
      const htmlText = e.clipboardData.getData('text/html');
      if (!plainText && !htmlText) return;
      const matrix = parseClipboardMatrix(plainText, htmlText);
      if (matrix.length === 0) return;
      e.preventDefault();

      const startR = normalizedRange.minRow;
      const startC = normalizedRange.minCol;
      const updates: CellBatchUpdate[] = [];

      // Classic Excel/Sheets behavior: pasting a single cell onto a multi-cell range fills the entire selection.
      const isSingleCellPaste = matrix.length === 1 && matrix[0].length === 1;
      const targetMultiCell = normalizedRange.rowCount > 1 || normalizedRange.colCount > 1;
      let maxEndR = startR;
      let maxEndC = startC;

      if (isSingleCellPaste && targetMultiCell) {
        const singleRaw = matrix[0][0];
        for (let r = normalizedRange.minRow; r <= normalizedRange.maxRow; r += 1) {
          const rowId = store.rowIds[viewRowIndices[r]];
          if (!rowId) continue;
          for (let c = normalizedRange.minCol; c <= normalizedRange.maxCol; c += 1) {
            const col = store.columns[c];
            if (!col) continue;
            if (canEditCell && !canEditCell(col)) continue;
            updates.push({
              rowId,
              colId: col.id,
              value: normalizePastedValue(singleRaw, col.type),
            });
          }
        }
        maxEndR = normalizedRange.maxRow;
        maxEndC = normalizedRange.maxCol;
      } else {
        for (let dr = 0; dr < matrix.length; dr += 1) {
          const vr = startR + dr;
          if (vr >= rowCount) break;
          const rowId = store.rowIds[viewRowIndices[vr]];
          if (!rowId) continue;
          if (vr > maxEndR) maxEndR = vr;
          for (let dc = 0; dc < matrix[dr].length; dc += 1) {
            const c = startC + dc;
            if (c >= store.columns.length) break;
            if (c > maxEndC) maxEndC = c;
            const col = store.columns[c];
            if (!col) continue;
            if (canEditCell && !canEditCell(col)) continue;
            updates.push({
              rowId,
              colId: col.id,
              value: normalizePastedValue(matrix[dr][dc], col.type),
            });
          }
        }
      }

      if (updates.length > 0) {
        onBatchCellUpdates(updates, 'Pasted cells');
        onSelectRange({
          anchorRowIdx: startR,
          anchorColIdx: startC,
          focusRowIdx: maxEndR,
          focusColIdx: maxEndC,
        });
      }
      setClipboardRange((prev) => (prev?.mode === 'cut' ? null : prev));
    },
    [
      editingCell,
      editingColumn,
      normalizedRange,
      rowCount,
      store,
      viewRowIndices,
      canEditCell,
      onBatchCellUpdates,
      onSelectRange,
    ]
  );

  // ---------------------------------------------------------------------------
  // Scoped DOM Overlays (active editor, hovered header controls, hovered row/tag controls)
  // ---------------------------------------------------------------------------
  const editingCellRect = useMemo<{
    rect: CellScreenRect;
    row: PipelineRow;
    col: PipelineColumn;
    viewRowIdx: number;
    colIdx: number;
  } | null>(() => {
    if (!editingCell) return null;
    const rawIdx = store.rowIndexById.get(editingCell.rowId);
    const colIdx = store.columnIndexById.get(editingCell.colId);
    if (rawIdx === undefined || colIdx === undefined) return null;
    const viewRowIdx = viewRowIndices.indexOf(rawIdx);
    if (viewRowIdx < 0) return null;
    const rect = getCellViewportRect(
      layout,
      viewRowIdx,
      colIdx,
      scrollPos.scrollLeft,
      logicalScrollTop
    );
    const row = getRowDtoByViewIndex(viewRowIdx);
    const col = store.columns[colIdx];
    if (!rect || !row || !col) return null;
    return { rect, row, col, viewRowIdx, colIdx };
  }, [
    editingCell,
    store,
    viewRowIndices,
    layout,
    scrollPos.scrollLeft,
    logicalScrollTop,
    getRowDtoByViewIndex,
  ]);

  const editingColumnRect = useMemo<{
    rect: CellScreenRect;
    col: PipelineColumn;
  } | null>(() => {
    if (!editingColumn) return null;
    const colIdx = store.columnIndexById.get(editingColumn.colId);
    if (colIdx === undefined) return null;
    const rect = getCellViewportRect(layout, -1, colIdx, scrollPos.scrollLeft, 0);
    const col = store.columns[colIdx];
    if (!rect || !col) return null;
    return { rect, col };
  }, [editingColumn, store, layout, scrollPos.scrollLeft]);

  const hoveredHeaderOverlay = useMemo(() => {
    if (hoveredHeaderColIdx === null || editingColumn || resizingCol || draggingCol) {
      return null;
    }
    const col = store.columns[hoveredHeaderColIdx];
    if (!col) return null;
    const rect = getCellViewportRect(layout, -1, hoveredHeaderColIdx, scrollPos.scrollLeft, 0);
    if (!rect) return null;
    return { col, colIdx: hoveredHeaderColIdx, rect };
  }, [hoveredHeaderColIdx, editingColumn, resizingCol, draggingCol, store.columns, layout, scrollPos.scrollLeft]);

  const hoveredTagsOverlay = useMemo(() => {
    if (hoveredTagsRowIdx === null || draggingRow || editingCell) return null;
    const rawIdx = viewRowIndices[hoveredTagsRowIdx];
    const rowId = store.rowIds[rawIdx];
    if (!rowId) return null;
    const rect = getTagsCellViewportRect(
      layout,
      hoveredTagsRowIdx,
      scrollPos.scrollLeft,
      logicalScrollTop
    );
    if (!rect) return null;
    return { rowId, rowIndex: hoveredTagsRowIdx, rawIdx, tags: getRowTags(store, rowId), rect };
  }, [hoveredTagsRowIdx, draggingRow, editingCell, viewRowIndices, store, layout, scrollPos.scrollLeft, logicalScrollTop]);

  const hoveredCommentTooltip = useMemo(() => {
    if (!hoveredCell) return undefined;
    const rawIdx = viewRowIndices[hoveredCell.rowIndex];
    const rowId = store.rowIds[rawIdx];
    if (!rowId) return undefined;
    const parts: string[] = [];
    const formulaErr = getFormulaError?.(rowId, hoveredCell.colId);
    if (formulaErr) {
      parts.push(`Formula error: ${formulaErr}`);
    }
    const col = store.columns.find((c) => c.id === hoveredCell.colId);
    if (col?.validation) {
      const raw = getDisplayCellByIndex(store, rawIdx, col.id);
      const res = validateCellValue(raw, col);
      if (!res.valid && res.message) {
        parts.push(`Validation: ${res.message}`);
      }
    }
    const comments = getCellComments(store, rowId, hoveredCell.colId);
    if (comments.length > 0) {
      const last = comments[comments.length - 1];
      parts.push(`${last.author}: ${last.text}`);
    }
    return parts.length > 0 ? parts.join(' — ') : undefined;
  }, [hoveredCell, viewRowIndices, store, getFormulaError]);

  // Accessible status readout announced via aria-live when navigating
  const ariaAnnouncement = useMemo(() => {
    if (!normalizedRange || rowCount === 0) {
      return `${sheetName}, ${rowCount} rows, ${store.columns.length} columns.`;
    }
    const rawIdx = viewRowIndices[normalizedRange.anchorRowIdx];
    const col = store.columns[normalizedRange.anchorColIdx];
    if (rawIdx === undefined || !col) return '';
    const addr = `${colIndexToLetter(normalizedRange.anchorColIdx)}${rawIdx + 1}`;
    const val = getDisplayCellByIndex(store, rawIdx, col.id) || 'empty';
    const rowId = store.rowIds[rawIdx];
    const commentCount = rowId ? getCellComments(store, rowId, col.id).length : 0;
    const commentText =
      commentCount > 0
        ? `, ${commentCount} comment${commentCount === 1 ? '' : 's'}`
        : '';
    const spanText =
      normalizedRange.rowCount > 1 || normalizedRange.colCount > 1
        ? `, range ${normalizedRange.rowCount} rows by ${normalizedRange.colCount} columns`
        : '';
    return `${addr}, ${col.label}: ${val}${commentText}${spanText}`;
  }, [normalizedRange, rowCount, sheetName, store, viewRowIndices, colIndexToLetter]);

  const totalScrollWidth = layout.gutterWidth + layout.contentWidth + layout.actionWidth;
  const totalScrollHeight = layout.headerHeight + layout.domBodyHeight;

  return (
    <div className="relative">
      {/* Scrollable Viewport Container with Accessible Grid Role */}
      <div
        ref={scrollContainerRef}
        role="grid"
        aria-label={`${sheetName} spreadsheet`}
        aria-rowcount={rowCount + 1}
        aria-colcount={store.columns.length + 3}
        tabIndex={0}
        onScroll={handleScroll}
        onMouseMove={handleCanvasMouseMove}
        onMouseLeave={handleCanvasMouseLeave}
        onMouseDown={handleCanvasMouseDown}
        onDoubleClick={handleCanvasDoubleClick}
        onContextMenu={handleCanvasContextMenu}
        onCopy={handleCopy}
        onCut={handleCut}
        onPaste={handlePaste}
        title={hoveredCommentTooltip}
        style={{ cursor }}
        className={`relative w-full ${maxHeightClassName} overflow-auto rounded-tl-[11px] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500/40 select-none bg-white dark:bg-slate-900`}
      >
        {/* Full-dataset logical scroll spacer (safely capped for 1M+ rows) */}
        <div
          aria-hidden="true"
          style={{
            width: `${totalScrollWidth}px`,
            height: `${totalScrollHeight}px`,
            minWidth: '100%',
            position: 'relative',
          }}
        >
          {/* Sticky Viewport-Sized High-DPI Canvas */}
          <div
            className="sticky top-0 left-0 overflow-hidden"
            style={{
              width: `${viewportSize.width}px`,
              height: `${viewportSize.height}px`,
            }}
          >
            <canvas
              ref={canvasRef}
              style={{
                width: `${viewportSize.width}px`,
                height: `${viewportSize.height}px`,
                display: 'block',
              }}
            />

            {/* Empty Dataset / Filter Overlay */}
            {rowCount === 0 && (
              <div
                style={{ top: `${layout.headerHeight}px` }}
                className="absolute inset-x-0 bottom-0 flex items-center justify-center bg-white/95 dark:bg-slate-900/95 px-4"
              >
                {emptyFilterMessage ? (
                  <div className="flex flex-col items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                    <span>{emptyFilterMessage}</span>
                    {onClearFilters && (
                      <button
                        type="button"
                        onClick={onClearFilters}
                        className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        Clear filters
                      </button>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => onInsertRowAt()}
                    className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>No data yet — click to add your first row</span>
                  </button>
                )}
              </div>
            )}

            {/* Scoped DOM Overlay: Hovered Column Header Actions (Rename, Filter, Insert +) */}
            {hoveredHeaderOverlay && (
              <div
                style={{
                  left: `${hoveredHeaderOverlay.rect.x}px`,
                  top: 0,
                  width: `${hoveredHeaderOverlay.rect.width}px`,
                  height: `${layout.headerHeight}px`,
                }}
                className="pointer-events-none absolute z-20"
              >
                <div
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  className="pointer-events-auto absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5 rounded-md bg-slate-100/95 dark:bg-slate-800/95 px-0.5 shadow-sm"
                >
                  <button
                    type="button"
                    onClick={() => onStartEditColumn(hoveredHeaderOverlay.col)}
                    title={`Rename ${hoveredHeaderOverlay.col.label}`}
                    aria-label={`Rename ${hoveredHeaderOverlay.col.label}`}
                    className="h-6 w-6 rounded flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/80 dark:hover:bg-slate-700/80 cursor-pointer"
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) =>
                      onOpenColumnFilter(hoveredHeaderOverlay.col, e.currentTarget)
                    }
                    title={
                      activeFilterColIds.has(hoveredHeaderOverlay.col.id)
                        ? `Filter active on ${hoveredHeaderOverlay.col.label}`
                        : `Create a filter on ${hoveredHeaderOverlay.col.label}`
                    }
                    aria-label={`Filter ${hoveredHeaderOverlay.col.label}`}
                    className={`h-6 w-6 rounded flex items-center justify-center cursor-pointer ${
                      activeFilterColIds.has(hoveredHeaderOverlay.col.id) ||
                      openFilterColId === hoveredHeaderOverlay.col.id
                        ? 'bg-blue-100 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400'
                        : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/80 dark:hover:bg-slate-700/80'
                    }`}
                  >
                    <Filter className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                {/* Insert column divider button */}
                <button
                  type="button"
                  disabled={insertingColumn}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onInsertColumnAt(hoveredHeaderOverlay.colIdx + 1);
                  }}
                  title={`Insert column after ${hoveredHeaderOverlay.col.label}`}
                  aria-label={`Insert column after ${hoveredHeaderOverlay.col.label}`}
                  className="pointer-events-auto absolute -right-2.5 top-1/2 -translate-y-1/2 h-5 w-5 rounded-full bg-blue-600 dark:bg-blue-500 text-white shadow-sm flex items-center justify-center hover:bg-blue-700 cursor-pointer"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Scoped DOM Overlay: Hovered Row Gutter Insert Button */}
            {hoveredRowIdx !== null && !draggingRow && !editingCell && rowCount > 0 && (
              <div
                style={{
                  left: 0,
                  top: `${layout.headerHeight + hoveredRowIdx * layout.rowHeight - logicalScrollTop}px`,
                  width: `${layout.gutterWidth}px`,
                  height: `${layout.rowHeight}px`,
                }}
                className="pointer-events-none absolute z-10"
              >
                {hoveredRowIdx === 0 && (
                  <button
                    type="button"
                    disabled={insertingRow}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onInsertRowAt(0);
                    }}
                    title="Insert row at top"
                    aria-label="Insert row at top"
                    className="pointer-events-auto absolute left-1/2 -translate-x-1/2 -top-2 h-4 w-4 rounded-full bg-blue-600 text-white shadow-sm flex items-center justify-center hover:bg-blue-700 cursor-pointer"
                  >
                    <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={insertingRow}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onInsertRowAt(hoveredRowIdx + 1);
                  }}
                  title={`Insert row after row ${viewRowIndices[hoveredRowIdx] + 1}`}
                  aria-label={`Insert row after row ${viewRowIndices[hoveredRowIdx] + 1}`}
                  className="pointer-events-auto absolute left-1/2 -translate-x-1/2 -bottom-2 h-4 w-4 rounded-full bg-blue-600 text-white shadow-sm flex items-center justify-center hover:bg-blue-700 cursor-pointer"
                >
                  <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Scoped DOM Overlay: Hovered Action Delete Button (a11y + hover affordance) */}
            {hoveredActionRowIdx !== null && rowCount > 0 && (
              <button
                type="button"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  const rowId = store.rowIds[viewRowIndices[hoveredActionRowIdx]];
                  if (rowId) onDeleteRow(rowId);
                }}
                aria-label={`Delete row ${viewRowIndices[hoveredActionRowIdx] + 1}`}
                title="Delete row"
                style={{
                  left: `${viewportSize.width - layout.actionWidth}px`,
                  top: `${layout.headerHeight + hoveredActionRowIdx * layout.rowHeight - logicalScrollTop}px`,
                  width: `${layout.actionWidth}px`,
                  height: `${layout.rowHeight}px`,
                }}
                className="absolute z-10 flex items-center justify-center text-red-600 dark:text-red-400 bg-red-50/90 dark:bg-red-950/60 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}

            {/* Scoped DOM Overlay: Hovered Tags Cell Quick-Remove & Add Control */}
            {hoveredTagsOverlay && (
              <div
                style={{
                  left: `${hoveredTagsOverlay.rect.x}px`,
                  top: `${hoveredTagsOverlay.rect.y}px`,
                  width: `${hoveredTagsOverlay.rect.width}px`,
                  height: `${hoveredTagsOverlay.rect.height}px`,
                }}
                onMouseDown={(e) => e.stopPropagation()}
                className="absolute z-10 flex items-center justify-end pr-2 gap-1 bg-transparent pointer-events-none"
              >
                {hoveredTagsOverlay.tags.length > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const lastTag = hoveredTagsOverlay.tags[hoveredTagsOverlay.tags.length - 1];
                      onRemoveRowTag(hoveredTagsOverlay.rowId, lastTag.id);
                    }}
                    title={`Remove ${hoveredTagsOverlay.tags[hoveredTagsOverlay.tags.length - 1].label} tag`}
                    aria-label={`Remove ${hoveredTagsOverlay.tags[hoveredTagsOverlay.tags.length - 1].label} tag`}
                    className="pointer-events-auto h-5 w-5 rounded bg-white/95 dark:bg-slate-800/95 border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600 flex items-center justify-center shadow-xs cursor-pointer"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const el = scrollContainerRef.current;
                    if (!el) return;
                    const box = el.getBoundingClientRect();
                    onOpenRowTagPopover(hoveredTagsOverlay.rowId, {
                      top: box.top + hoveredTagsOverlay.rect.y,
                      bottom:
                        box.top +
                        hoveredTagsOverlay.rect.y +
                        hoveredTagsOverlay.rect.height,
                      left: box.left + hoveredTagsOverlay.rect.x,
                    });
                  }}
                  title="Add or manage tags"
                  aria-label={`Manage tags for row ${hoveredTagsOverlay.rawIdx + 1}`}
                  className="pointer-events-auto h-5 px-1.5 rounded bg-white/95 dark:bg-slate-800/95 border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-200 hover:text-blue-600 dark:hover:text-blue-400 flex items-center gap-0.5 shadow-xs cursor-pointer"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  <span>Tag</span>
                </button>
              </div>
            )}

            {/* Scoped DOM Overlay: Active Inline Column Heading Editor */}
            {editingColumn && editingColumnRect && (
              <div
                style={{
                  left: `${editingColumnRect.rect.x}px`,
                  top: `${editingColumnRect.rect.y}px`,
                  width: `${editingColumnRect.rect.width}px`,
                  height: `${editingColumnRect.rect.height}px`,
                }}
                onMouseDown={(e) => e.stopPropagation()}
                className="absolute z-30 ring-2 ring-inset ring-blue-500 bg-white dark:bg-slate-950 flex items-center px-2.5"
              >
                <input
                  autoFocus
                  type="text"
                  value={editingColumn.label}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) =>
                    onChangeEditingColumn({
                      colId: editingColumn.colId,
                      label: e.target.value,
                    })
                  }
                  onBlur={() =>
                    onCommitColumnLabel(editingColumnRect.col, editingColumn.label)
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      onCommitColumnLabel(editingColumnRect.col, editingColumn.label);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      onCancelEditColumn();
                    }
                  }}
                  aria-label={`Edit ${editingColumnRect.col.label} heading`}
                  className="w-full min-w-0 bg-transparent text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none"
                />
              </div>
            )}

            {/* Scoped DOM Overlay: Active Inline Cell Editor */}
            {editingCell && editingCellRect && (
              <div
                style={{
                  left: `${editingCellRect.rect.x}px`,
                  top: `${editingCellRect.rect.y}px`,
                  width: `${editingCellRect.rect.width}px`,
                  height: `${editingCellRect.rect.height}px`,
                }}
                onMouseDown={(e) => e.stopPropagation()}
                className="absolute z-30 ring-2 ring-inset ring-blue-600 dark:ring-blue-400 bg-white dark:bg-slate-950 flex items-center"
              >
                {editingCellRect.col.options && editingCellRect.col.options.length > 0 ? (
                  <select
                    autoFocus
                    value={editingCell.value}
                    onChange={(e) => {
                      skipBlurCommitRef.current = true;
                      onCommitCell(
                        editingCellRect.row.id,
                        editingCellRect.col.id,
                        e.target.value
                      );
                      onMoveSelectionAfterEdit(
                        editingCellRect.viewRowIdx,
                        editingCellRect.colIdx,
                        'down'
                      );
                      focusGrid();
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Tab') {
                        e.preventDefault();
                        skipBlurCommitRef.current = true;
                        onCommitCell(
                          editingCellRect.row.id,
                          editingCellRect.col.id,
                          editingCell.value
                        );
                        onMoveSelectionAfterEdit(
                          editingCellRect.viewRowIdx,
                          editingCellRect.colIdx,
                          e.shiftKey ? 'left' : 'right'
                        );
                        focusGrid();
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                        skipBlurCommitRef.current = true;
                        onCommitCell(
                          editingCellRect.row.id,
                          editingCellRect.col.id,
                          editingCell.value
                        );
                        onMoveSelectionAfterEdit(
                          editingCellRect.viewRowIdx,
                          editingCellRect.colIdx,
                          e.shiftKey ? 'up' : 'down'
                        );
                        focusGrid();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        skipBlurCommitRef.current = true;
                        onCancelEditCell();
                        focusGrid();
                      }
                    }}
                    onBlur={() => {
                      if (skipBlurCommitRef.current) {
                        skipBlurCommitRef.current = false;
                        return;
                      }
                      onCancelEditCell();
                    }}
                    aria-label={`Edit ${editingCellRect.col.label}`}
                    className="w-full h-full px-2.5 text-xs sm:text-sm bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none"
                  >
                    <option value="">— Empty —</option>
                    {!editingCellRect.col.options.includes(editingCell.value) &&
                      editingCell.value && (
                        <option value={editingCell.value}>{editingCell.value}</option>
                      )}
                    {editingCellRect.col.options.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : normalizeColumnType(editingCellRect.col.type) === 'longText' ? (
                  <textarea
                    autoFocus
                    value={editingCell.value}
                    onChange={(e) =>
                      onChangeEditingCell({ ...editingCell, value: e.target.value })
                    }
                    onBlur={() => {
                      if (skipBlurCommitRef.current) {
                        skipBlurCommitRef.current = false;
                        return;
                      }
                      onCommitCell(
                        editingCellRect.row.id,
                        editingCellRect.col.id,
                        editingCell.value
                      );
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        skipBlurCommitRef.current = true;
                        onCancelEditCell();
                        focusGrid();
                      } else if (e.key === 'Tab') {
                        e.preventDefault();
                        skipBlurCommitRef.current = true;
                        onCommitCell(
                          editingCellRect.row.id,
                          editingCellRect.col.id,
                          editingCell.value
                        );
                        onMoveSelectionAfterEdit(
                          editingCellRect.viewRowIdx,
                          editingCellRect.colIdx,
                          e.shiftKey ? 'left' : 'right'
                        );
                        focusGrid();
                      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
                        e.preventDefault();
                        skipBlurCommitRef.current = true;
                        onCommitCell(
                          editingCellRect.row.id,
                          editingCellRect.col.id,
                          editingCell.value
                        );
                        onMoveSelectionAfterEdit(
                          editingCellRect.viewRowIdx,
                          editingCellRect.colIdx,
                          'down'
                        );
                        focusGrid();
                      }
                    }}
                    aria-label={`Edit ${editingCellRect.col.label}`}
                    rows={3}
                    className="w-full min-h-[76px] self-start px-2.5 py-1.5 text-xs sm:text-sm bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 ring-2 ring-blue-600 dark:ring-blue-400 rounded-sm shadow-lg resize-y focus:outline-none"
                  />
                ) : (
                  <input
                    autoFocus
                    type={(() => {
                      const t = normalizeColumnType(editingCellRect.col.type);
                      if (t === 'date') return 'date';
                      if (t === 'datetime') return 'datetime-local';
                      if (t === 'email') return 'email';
                      if (t === 'phone') return 'tel';
                      if (t === 'url') return 'url';
                      return 'text';
                    })()}
                    value={editingCell.value}
                    onChange={(e) =>
                      onChangeEditingCell({ ...editingCell, value: e.target.value })
                    }
                    onBlur={() => {
                      if (skipBlurCommitRef.current) {
                        skipBlurCommitRef.current = false;
                        return;
                      }
                      onCommitCell(
                        editingCellRect.row.id,
                        editingCellRect.col.id,
                        editingCell.value
                      );
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        skipBlurCommitRef.current = true;
                      }
                      onCellKeyDown(
                        e,
                        editingCellRect.row,
                        editingCellRect.col.id,
                        editingCell.value,
                        editingCellRect.viewRowIdx,
                        editingCellRect.colIdx,
                        editingCell.quickEdit
                      );
                    }}
                    aria-label={`Edit ${editingCellRect.col.label}`}
                    className={`w-full h-full px-2.5 text-xs sm:text-sm bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none ${(() => {
                      const t = normalizeColumnType(editingCellRect.col.type);
                      return t === 'currency' ||
                        t === 'number' ||
                        t === 'percentage' ||
                        t === 'date' ||
                        t === 'datetime'
                        ? 'font-mono tabular-nums'
                        : '';
                    })()}`}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Screen-reader live status region announcing active cell & selection changes */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {ariaAnnouncement}
      </div>
    </div>
  );
});
