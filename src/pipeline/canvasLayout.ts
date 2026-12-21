import type { PipelineColumn } from '../types/management.ts';

export const HEADER_HEIGHT = 40;
export const ROW_HEIGHT = 38;
export const ROW_GUTTER_WIDTH = 48;
export const TAGS_COL_WIDTH = 210;
export const ACTION_COL_WIDTH = 48;
export const MIN_COL_WIDTH = 72;
export const MAX_COL_WIDTH = 640;
export const MIN_ROW_HEIGHT = 28;
export const MAX_ROW_HEIGHT = 96;
export const RESIZE_HIT_HALF_WIDTH = 5;
export const ROW_RESIZE_HIT_HALF_HEIGHT = 4;
export const FILL_HANDLE_HIT_SIZE = 10;
/**
 * Safe DOM spacer height ceiling below browser layout limits (~17.8M px in Firefox, ~33.5M px in Chrome).
 * Beyond this height, scroll positions map linearly onto the full logical dataset height.
 */
export const MAX_SCROLL_DOM_HEIGHT = 10_000_000;

export type VisualColumnKind = 'data' | 'tags';

export interface VisualColumnSlot {
  kind: VisualColumnKind;
  /** Index inside `sheet.columns` for data columns; -1 for the injected Tags column. */
  dataColIndex: number;
  /** Column ID for data columns; '__tags__' for the injected Tags column. */
  colId: string;
  /** Left offset in scrollable content coordinates (starting right after row gutter). */
  x: number;
  width: number;
  right: number;
}

export interface GridLayoutMetrics {
  headerHeight: number;
  rowHeight: number;
  gutterWidth: number;
  actionWidth: number;
  visualColumns: VisualColumnSlot[];
  /** Map from data column index -> visual column slot index. */
  dataColToVisualIndex: Int32Array;
  /** Total width of all scrollable columns (excluding fixed left gutter and right action col). */
  contentWidth: number;
  /** Number of leading visual columns frozen beside the left row gutter. */
  frozenVisualColCount: number;
  /** Total pixel width of frozen leading visual columns. */
  frozenWidth: number;
  /** Full logical height of all rows (excluding sticky header). */
  logicalBodyHeight: number;
  /** DOM spacer height capped safely under browser layout ceilings. */
  domBodyHeight: number;
  /** Total row count represented by this layout. */
  rowCount: number;
  /** True when the scroll container scales scrollTop to cover all logical rows. */
  isScrollScaled: boolean;
}

export function getDefaultColumnWidth(col: PipelineColumn): number {
  if (typeof col.width === 'number' && Number.isFinite(col.width)) {
    return clampColumnWidth(col.width);
  }
  if (col.id === 'name') return 250;
  if (col.type === 'contact') return 245;
  if (col.type === 'stage' || col.type === 'tag') return 165;
  if (col.type === 'currency' || col.type === 'number' || col.type === 'date') {
    return 145;
  }
  return 175;
}

export function clampColumnWidth(width: number): number {
  if (!Number.isFinite(width)) return 175;
  return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(width)));
}

export function clampRowHeight(height: number): number {
  if (!Number.isFinite(height)) return ROW_HEIGHT;
  return Math.max(MIN_ROW_HEIGHT, Math.min(MAX_ROW_HEIGHT, Math.round(height)));
}

/**
 * Computes column prefix sums, injected Tags column placement, frozen column widths,
 * and safe scroll dimensions.
 * The Tags column is inserted immediately after column 0 to preserve existing LedgerOps UX.
 */
export function computeGridLayout(
  columns: readonly PipelineColumn[],
  rowCount: number,
  options?: {
    columnWidths?: Readonly<Record<string, number>>;
    showTagsColumn?: boolean;
    rowHeight?: number;
    headerHeight?: number;
    frozenColumnCount?: number;
  }
): GridLayoutMetrics {
  const headerHeight = options?.headerHeight ?? HEADER_HEIGHT;
  const rowHeight = clampRowHeight(options?.rowHeight ?? ROW_HEIGHT);
  const showTags = options?.showTagsColumn ?? true;
  const widthOverrides = options?.columnWidths;
  const requestedFrozenDataCols = Math.max(
    0,
    Math.min(columns.length, Math.trunc(options?.frozenColumnCount ?? 0))
  );

  const visualColumns: VisualColumnSlot[] = [];
  const dataColToVisualIndex = new Int32Array(columns.length);
  dataColToVisualIndex.fill(-1);

  let x = 0;
  for (let i = 0; i < columns.length; i += 1) {
    const col = columns[i];
    const override = widthOverrides?.[col.id];
    const width =
      override !== undefined ? clampColumnWidth(override) : getDefaultColumnWidth(col);

    dataColToVisualIndex[i] = visualColumns.length;
    visualColumns.push({
      kind: 'data',
      dataColIndex: i,
      colId: col.id,
      x,
      width,
      right: x + width,
    });
    x += width;

    if (showTags && i === 0) {
      visualColumns.push({
        kind: 'tags',
        dataColIndex: -1,
        colId: '__tags__',
        x,
        width: TAGS_COL_WIDTH,
        right: x + TAGS_COL_WIDTH,
      });
      x += TAGS_COL_WIDTH;
    }
  }

  let frozenVisualColCount = 0;
  let frozenWidth = 0;
  if (requestedFrozenDataCols > 0 && columns.length > 0) {
    const lastFrozenDataIdx = requestedFrozenDataCols - 1;
    frozenVisualColCount = dataColToVisualIndex[lastFrozenDataIdx] + 1;
    if (frozenVisualColCount > 0 && frozenVisualColCount <= visualColumns.length) {
      frozenWidth = visualColumns[frozenVisualColCount - 1].right;
    }
  }

  const safeRowCount = Math.max(0, Math.trunc(rowCount));
  const logicalBodyHeight = safeRowCount * rowHeight;
  const isScrollScaled = logicalBodyHeight > MAX_SCROLL_DOM_HEIGHT;
  const domBodyHeight = isScrollScaled ? MAX_SCROLL_DOM_HEIGHT : logicalBodyHeight;

  return {
    headerHeight,
    rowHeight,
    gutterWidth: ROW_GUTTER_WIDTH,
    actionWidth: ACTION_COL_WIDTH,
    visualColumns,
    dataColToVisualIndex,
    contentWidth: x,
    frozenVisualColCount,
    frozenWidth,
    logicalBodyHeight,
    domBodyHeight,
    rowCount: safeRowCount,
    isScrollScaled,
  };
}

/**
 * Computes the viewport-relative X coordinate of a visual column slot, keeping frozen
 * leading columns pinned directly beside the left row gutter.
 */
export function getVisualColumnScreenX(
  layout: GridLayoutMetrics,
  visualColIndex: number,
  slot: VisualColumnSlot,
  scrollLeft: number
): number {
  if (visualColIndex < layout.frozenVisualColCount) {
    return layout.gutterWidth + slot.x;
  }
  return layout.gutterWidth + slot.x - scrollLeft;
}

/**
 * Converts a DOM scrollTop value into the corresponding logical Y offset inside the full dataset.
 */
export function domScrollTopToLogicalY(
  layout: GridLayoutMetrics,
  domScrollTop: number,
  viewportBodyHeight: number
): number {
  const safeTop = Math.max(0, domScrollTop);
  if (!layout.isScrollScaled) return safeTop;
  const maxDomScroll = Math.max(1, layout.domBodyHeight - viewportBodyHeight);
  const maxLogicalScroll = Math.max(0, layout.logicalBodyHeight - viewportBodyHeight);
  const ratio = Math.min(1, safeTop / maxDomScroll);
  return ratio * maxLogicalScroll;
}

/**
 * Converts a logical Y offset inside the full dataset back into a DOM scrollTop value.
 */
export function logicalYToDomScrollTop(
  layout: GridLayoutMetrics,
  logicalY: number,
  viewportBodyHeight: number
): number {
  const maxLogicalScroll = Math.max(0, layout.logicalBodyHeight - viewportBodyHeight);
  const clamped = Math.max(0, Math.min(maxLogicalScroll, logicalY));
  if (!layout.isScrollScaled || maxLogicalScroll === 0) return clamped;
  const maxDomScroll = Math.max(0, layout.domBodyHeight - viewportBodyHeight);
  return (clamped / maxLogicalScroll) * maxDomScroll;
}

export interface VisibleRange {
  startRow: number;
  endRow: number; // inclusive
  startVisualCol: number;
  endVisualCol: number; // inclusive
}

/**
 * Computes the inclusive row and visual column ranges intersecting the current viewport.
 */
export function getVisibleRange(
  layout: GridLayoutMetrics,
  scrollLeft: number,
  logicalScrollTop: number,
  viewportWidth: number,
  viewportHeight: number,
  overscanRows = 2
): VisibleRange {
  const bodyViewportH = Math.max(0, viewportHeight - layout.headerHeight);
  const dataViewportW = Math.max(
    0,
    viewportWidth - layout.gutterWidth - layout.actionWidth
  );

  let startRow = 0;
  let endRow = -1;
  if (layout.rowCount > 0 && bodyViewportH > 0) {
    startRow = Math.max(
      0,
      Math.floor(logicalScrollTop / layout.rowHeight) - overscanRows
    );
    endRow = Math.min(
      layout.rowCount - 1,
      Math.ceil((logicalScrollTop + bodyViewportH) / layout.rowHeight) + overscanRows
    );
  }

  let startVisualCol = 0;
  let endVisualCol = -1;
  if (layout.visualColumns.length > 0 && dataViewportW > 0) {
    const viewLeft = Math.max(0, scrollLeft);
    const viewRight = viewLeft + dataViewportW;
    startVisualCol = findVisualColumnIndexAtX(layout, viewLeft);
    if (startVisualCol < 0) startVisualCol = 0;
    endVisualCol = layout.visualColumns.length - 1;
    for (let i = startVisualCol; i < layout.visualColumns.length; i += 1) {
      if (layout.visualColumns[i].x > viewRight) {
        endVisualCol = Math.max(startVisualCol, i - 1);
        break;
      }
    }
  }

  return { startRow, endRow, startVisualCol, endVisualCol };
}

/**
 * Binary-searches the visual column slot containing content-relative `contentX`.
 * Returns -1 if out of bounds.
 */
export function findVisualColumnIndexAtX(
  layout: GridLayoutMetrics,
  contentX: number
): number {
  const cols = layout.visualColumns;
  if (cols.length === 0 || contentX < 0 || contentX >= layout.contentWidth) {
    return -1;
  }
  let lo = 0;
  let hi = cols.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const slot = cols[mid];
    if (contentX < slot.x) {
      hi = mid - 1;
    } else if (contentX >= slot.right) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}

export interface CellScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Returns the viewport-relative rectangle for a data cell (or header cell when rowIdx === -1).
 */
export function getCellViewportRect(
  layout: GridLayoutMetrics,
  rowIdx: number,
  dataColIdx: number,
  scrollLeft: number,
  logicalScrollTop: number
): CellScreenRect | null {
  if (dataColIdx < 0 || dataColIdx >= layout.dataColToVisualIndex.length) {
    return null;
  }
  const vIdx = layout.dataColToVisualIndex[dataColIdx];
  if (vIdx < 0) return null;
  const slot = layout.visualColumns[vIdx];
  const x = getVisualColumnScreenX(layout, vIdx, slot, scrollLeft);
  if (rowIdx === -1) {
    return { x, y: 0, width: slot.width, height: layout.headerHeight };
  }
  const y = layout.headerHeight + rowIdx * layout.rowHeight - logicalScrollTop;
  return { x, y, width: slot.width, height: layout.rowHeight };
}

/**
 * Returns the viewport-relative rectangle for the Tags cell of a row.
 */
export function getTagsCellViewportRect(
  layout: GridLayoutMetrics,
  rowIdx: number,
  scrollLeft: number,
  logicalScrollTop: number
): CellScreenRect | null {
  const tagsVIdx = layout.visualColumns.findIndex((s) => s.kind === 'tags');
  if (tagsVIdx < 0) return null;
  const tagsSlot = layout.visualColumns[tagsVIdx];
  const x = getVisualColumnScreenX(layout, tagsVIdx, tagsSlot, scrollLeft);
  const y = layout.headerHeight + rowIdx * layout.rowHeight - logicalScrollTop;
  return { x, y, width: tagsSlot.width, height: layout.rowHeight };
}

export type GridHitResult =
  | { zone: 'none' }
  | { zone: 'corner' }
  | { zone: 'col-resize'; dataColIndex: number; colId: string }
  | { zone: 'row-resize'; rowIndex: number }
  | { zone: 'col-header'; dataColIndex: number; colId: string; visualColIndex: number }
  | { zone: 'tags-header'; visualColIndex: number }
  | { zone: 'action-header' }
  | { zone: 'row-gutter'; rowIndex: number }
  | { zone: 'action-cell'; rowIndex: number }
  | { zone: 'tags-cell'; rowIndex: number; visualColIndex: number }
  | {
      zone: 'cell';
      rowIndex: number;
      dataColIndex: number;
      colId: string;
      visualColIndex: number;
    }
  | { zone: 'fill-handle'; rowIndex: number; dataColIndex: number };

export interface NormalizedSelectionBounds {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
}

/**
 * Hit-tests viewport-relative pointer coordinates (px from top-left of the grid canvas).
 */
export function hitTestGrid(
  layout: GridLayoutMetrics,
  localX: number,
  localY: number,
  viewportWidth: number,
  scrollLeft: number,
  logicalScrollTop: number,
  selection?: NormalizedSelectionBounds | null
): GridHitResult {
  if (localX < 0 || localY < 0 || localX > viewportWidth) {
    return { zone: 'none' };
  }

  const inHeader = localY < layout.headerHeight;
  const inLeftGutter = localX < layout.gutterWidth;
  const inRightAction = localX >= viewportWidth - layout.actionWidth;

  const frozenRightX = layout.gutterWidth + layout.frozenWidth;

  if (inHeader) {
    if (inLeftGutter) return { zone: 'corner' };
    if (inRightAction) return { zone: 'action-header' };

    // Frozen column zone first (does not shift with scrollLeft).
    if (layout.frozenVisualColCount > 0 && localX < frozenRightX) {
      const frozenContentX = localX - layout.gutterWidth;
      for (let i = 0; i < layout.frozenVisualColCount; i += 1) {
        const slot = layout.visualColumns[i];
        if (!slot || slot.kind !== 'data') continue;
        if (Math.abs(frozenContentX - slot.right) <= RESIZE_HIT_HALF_WIDTH) {
          return {
            zone: 'col-resize',
            dataColIndex: slot.dataColIndex,
            colId: slot.colId,
          };
        }
      }
      const vIdx = findVisualColumnIndexAtX(layout, frozenContentX);
      if (vIdx >= 0 && vIdx < layout.frozenVisualColCount) {
        const slot = layout.visualColumns[vIdx];
        if (slot.kind === 'tags') return { zone: 'tags-header', visualColIndex: vIdx };
        return {
          zone: 'col-header',
          dataColIndex: slot.dataColIndex,
          colId: slot.colId,
          visualColIndex: vIdx,
        };
      }
    }

    const contentX = localX - layout.gutterWidth + scrollLeft;

    // Check column resize boundaries first (right edge of every scrollable data column).
    for (let i = layout.frozenVisualColCount; i < layout.visualColumns.length; i += 1) {
      const slot = layout.visualColumns[i];
      if (!slot || slot.kind !== 'data') continue;
      if (Math.abs(contentX - slot.right) <= RESIZE_HIT_HALF_WIDTH) {
        return {
          zone: 'col-resize',
          dataColIndex: slot.dataColIndex,
          colId: slot.colId,
        };
      }
    }

    const vIdx = findVisualColumnIndexAtX(layout, contentX);
    if (vIdx < 0 || vIdx < layout.frozenVisualColCount) return { zone: 'none' };
    const slot = layout.visualColumns[vIdx];
    if (slot.kind === 'tags') {
      return { zone: 'tags-header', visualColIndex: vIdx };
    }
    return {
      zone: 'col-header',
      dataColIndex: slot.dataColIndex,
      colId: slot.colId,
      visualColIndex: vIdx,
    };
  }

  // Body area
  const logicalY = localY - layout.headerHeight + logicalScrollTop;
  if (logicalY < 0 || logicalY >= layout.logicalBodyHeight) {
    return { zone: 'none' };
  }
  const rowIndex = Math.floor(logicalY / layout.rowHeight);
  if (rowIndex < 0 || rowIndex >= layout.rowCount) {
    return { zone: 'none' };
  }

  // Check fill handle at bottom-right corner of the active selection range.
  if (selection && !inLeftGutter && !inRightAction) {
    const cornerRect = getCellViewportRect(
      layout,
      selection.maxRow,
      selection.maxCol,
      scrollLeft,
      logicalScrollTop
    );
    if (cornerRect) {
      const hx = cornerRect.x + cornerRect.width;
      const hy = cornerRect.y + cornerRect.height;
      if (
        Math.abs(localX - hx) <= FILL_HANDLE_HIT_SIZE &&
        Math.abs(localY - hy) <= FILL_HANDLE_HIT_SIZE
      ) {
        return {
          zone: 'fill-handle',
          rowIndex: selection.maxRow,
          dataColIndex: selection.maxCol,
        };
      }
    }
  }

  if (inLeftGutter) {
    const offsetInRow = logicalY - rowIndex * layout.rowHeight;
    if (layout.rowHeight - offsetInRow <= ROW_RESIZE_HIT_HALF_HEIGHT) {
      return { zone: 'row-resize', rowIndex };
    }
    if (rowIndex > 0 && offsetInRow <= ROW_RESIZE_HIT_HALF_HEIGHT) {
      return { zone: 'row-resize', rowIndex: rowIndex - 1 };
    }
    return { zone: 'row-gutter', rowIndex };
  }
  if (inRightAction) return { zone: 'action-cell', rowIndex };

  // Frozen column zone in body
  if (layout.frozenVisualColCount > 0 && localX < frozenRightX) {
    const frozenContentX = localX - layout.gutterWidth;
    const vIdx = findVisualColumnIndexAtX(layout, frozenContentX);
    if (vIdx >= 0 && vIdx < layout.frozenVisualColCount) {
      const slot = layout.visualColumns[vIdx];
      if (slot.kind === 'tags') {
        return { zone: 'tags-cell', rowIndex, visualColIndex: vIdx };
      }
      return {
        zone: 'cell',
        rowIndex,
        dataColIndex: slot.dataColIndex,
        colId: slot.colId,
        visualColIndex: vIdx,
      };
    }
    return { zone: 'none' };
  }

  const contentX = localX - layout.gutterWidth + scrollLeft;
  const vIdx = findVisualColumnIndexAtX(layout, contentX);
  if (vIdx < 0 || vIdx < layout.frozenVisualColCount) return { zone: 'none' };
  const slot = layout.visualColumns[vIdx];
  if (slot.kind === 'tags') {
    return { zone: 'tags-cell', rowIndex, visualColIndex: vIdx };
  }
  return {
    zone: 'cell',
    rowIndex,
    dataColIndex: slot.dataColIndex,
    colId: slot.colId,
    visualColIndex: vIdx,
  };
}

/**
 * Serializes a 2D matrix of cell strings into RFC-4180-compatible TSV for clipboard copy/cut.
 */
export function formatTsvMatrix(matrix: readonly (readonly string[])[]): string {
  return matrix
    .map((row) =>
      row
        .map((val) => {
          if (val.includes('\t') || val.includes('\n') || val.includes('"')) {
            return `"${val.replace(/"/g, '""')}"`;
          }
          return val;
        })
        .join('\t')
    )
    .join('\n');
}

/**
 * Parses clipboard TSV text (supporting quoted multiline cells and CRLF/LF endings)
 * into a 2D matrix of strings.
 */
export function parseTsvMatrix(tsv: string): string[][] {
  if (!tsv) return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < tsv.length; i += 1) {
    const ch = tsv[i];
    if (inQuotes) {
      if (ch === '"') {
        if (tsv[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === '\t') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (tsv[i + 1] === '\n') i += 1;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  // Push trailing field/row unless the input ended cleanly with a newline.
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

/**
 * Escapes HTML special characters for safe clipboard `text/html` export.
 */
function escapeHtmlForClipboard(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Serializes a 2D matrix of cell strings into an HTML `<table>` for Excel & Google Sheets clipboard compatibility.
 * Multiline values become `<br>` tags and empty cells are preserved explicitly.
 */
export function formatHtmlTable(matrix: readonly (readonly string[])[]): string {
  const rowsHtml = matrix
    .map((row) => {
      const cellsHtml = row
        .map((val) => {
          const escaped = escapeHtmlForClipboard(val).replace(/\r\n|\r|\n/g, '<br>');
          return `<td>${escaped}</td>`;
        })
        .join('');
      return `<tr>${cellsHtml}</tr>`;
    })
    .join('');
  return `<table><tbody>${rowsHtml}</tbody></table>`;
}

/**
 * Decodes common HTML character entities safely without touching the live DOM.
 */
function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

/**
 * Extracts a 2D string matrix from clipboard HTML (`text/html`) produced by Excel, Google Sheets,
 * or LedgerOps Console. Uses `DOMParser` (isolated inert document) when available and a safe
 * pure-string fallback parser in non-DOM environments.
 */
export function parseHtmlTableMatrix(html: string): string[][] {
  if (!html || !/<table[\s>]/i.test(html)) return [];

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const table = doc.querySelector('table');
    if (!table) return [];
    const trNodes = Array.from(table.querySelectorAll('tr'));
    const matrix: string[][] = [];
    for (const tr of trNodes) {
      const cellNodes = Array.from(tr.children).filter(
        (el) => el.tagName === 'TD' || el.tagName === 'TH'
      );
      if (cellNodes.length === 0) continue;
      const row: string[] = [];
      for (const cell of cellNodes) {
        // Clone so we can convert <br> and block endings to literal newlines safely.
        const clone = cell.cloneNode(true) as Element;
        const brs = clone.querySelectorAll('br');
        brs.forEach((br) => br.replaceWith('\n'));
        const blocks = clone.querySelectorAll('p, div');
        blocks.forEach((blk, idx) => {
          if (idx > 0) blk.before('\n');
        });
        const text = (clone.textContent ?? '').replace(/\r\n|\r/g, '\n');
        const colSpanRaw = Number.parseInt(cell.getAttribute('colspan') ?? '1', 10);
        const colSpan = Number.isFinite(colSpanRaw) && colSpanRaw > 1 ? Math.min(colSpanRaw, 64) : 1;
        row.push(text);
        for (let s = 1; s < colSpan; s += 1) row.push('');
      }
      matrix.push(row);
    }
    return matrix;
  }

  // Safe pure-string fallback parser (used in Node unit tests and headless runtimes).
  const tableMatch = html.match(/<table\b[^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) return [];
  const tableBody = tableMatch[1];
  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const matrix: string[][] = [];
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRegex.exec(tableBody)) !== null) {
    const trContent = trMatch[1];
    const cellRegex = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    const row: string[] = [];
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(trContent)) !== null) {
      const attrs = cellMatch[2] ?? '';
      let raw = cellMatch[3] ?? '';
      raw = raw.replace(/<br\s*\/?>/gi, '\n');
      raw = raw.replace(/<\/(p|div)>/gi, '\n');
      raw = raw.replace(/<[^>]+>/g, '');
      raw = decodeHtmlEntities(raw).replace(/\r\n|\r/g, '\n');
      // Trim only a single trailing newline introduced by closing block tag inside a cell.
      if (raw.endsWith('\n') && !/<br\s*\/?>\s*$/i.test(cellMatch[3])) {
        raw = raw.slice(0, -1);
      }
      const spanMatch = attrs.match(/colspan\s*=\s*["']?(\d+)/i);
      const colSpan = spanMatch ? Math.min(Math.max(1, Number.parseInt(spanMatch[1], 10)), 64) : 1;
      row.push(raw);
      for (let s = 1; s < colSpan; s += 1) row.push('');
    }
    if (row.length > 0) matrix.push(row);
  }
  return matrix;
}

/**
 * Normalizes a pasted cell value while preserving quotes, multiline text, and special characters.
 * Replaces Excel/Sheets non-breaking spaces and CRLF endings cleanly.
 */
export function normalizePastedValue(
  raw: string,
  colType?: PipelineColumn['type']
): string {
  const cleaned = raw.replace(/\r\n|\r/g, '\n').replace(/\u00a0/g, ' ');
  if (colType === 'date') {
    const trimmed = cleaned.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const slashMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (slashMatch) {
      const mm = slashMatch[1].padStart(2, '0');
      const dd = slashMatch[2].padStart(2, '0');
      return `${slashMatch[3]}-${mm}-${dd}`;
    }
    return trimmed;
  }
  if (colType === 'number' || colType === 'currency') {
    const trimmed = cleaned.trim();
    if (trimmed === '') return '';
    // Keep clean numeric strings if pasted with surrounding whitespace/currency symbol/commas.
    const unwrapped = trimmed.replace(/[$,]/g, '');
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(unwrapped)) {
      return unwrapped;
    }
    return trimmed;
  }
  return cleaned;
}

/**
 * Parses clipboard payloads from Excel, Google Sheets, or LedgerOps Console.
 * Prefers `text/html` tables when present (which faithfully preserve multiline cells and empty cells),
 * falling back to RFC-4180 TSV parsing of `text/plain`.
 */
export function parseClipboardMatrix(plainText: string, htmlText?: string): string[][] {
  if (htmlText && /<table[\s>]/i.test(htmlText)) {
    const htmlMatrix = parseHtmlTableMatrix(htmlText);
    if (htmlMatrix.length > 0) {
      return htmlMatrix;
    }
  }
  return parseTsvMatrix(plainText);
}

/**
 * Parses an ISO calendar date string (`YYYY-MM-DD`) into UTC epoch days.
 */
function parseIsoDateDays(value: string): { year: number; month: number; day: number; utcMs: number } | null {
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, utcMs: d.getTime() };
}

function formatUtcDateIso(ms: number): string {
  const d = new Date(ms);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addMonthsClampedIso(
  year: number,
  month: number,
  day: number,
  deltaMonths: number
): string {
  const total = year * 12 + (month - 1) + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  const nextDay = Math.min(day, lastDay);
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth + 1).padStart(2, '0')}-${String(nextDay).padStart(2, '0')}`;
}

/**
 * Computes fill values when dragging the fill handle from a source sequence.
 * Supports:
 * - Pure numeric linear sequences (`1, 2 -> 3, 4`, `10, 20, 30 -> 40, 50`, `1.5, 2.0 -> 2.5, 3.0`)
 * - ISO date sequences (`2026-01-01 -> +1 day`, or multi-date daily/weekly/monthly step)
 * - Numeric prefix/suffix series (`$100, $200 -> $300`, `10%, 20% -> 30%`, `Item 1, Item 2 -> Item 3`)
 * - Otherwise repeats source values cyclically.
 */
export function computeFillSequence(
  sourceValues: readonly string[],
  targetLength: number
): string[] {
  if (sourceValues.length === 0 || targetLength <= 0) return [];

  // 1. ISO date extrapolation (single date -> +1 day; 2+ dates -> detected month or day step).
  const parsedDates = sourceValues.map((v) => parseIsoDateDays(v));
  if (parsedDates.every((d) => d !== null)) {
    const dates = parsedDates as NonNullable<ReturnType<typeof parseIsoDateDays>>[];
    if (dates.length === 1) {
      const DAY_MS = 86_400_000;
      const out: string[] = new Array(targetLength);
      for (let i = 0; i < targetLength; i += 1) {
        out[i] = formatUtcDateIso(dates[0].utcMs + DAY_MS * (i + 1));
      }
      return out;
    }

    // Check consistent month-step first (e.g. 2026-01-01, 2026-02-01 -> 2026-03-01,
    // or end-of-month 2026-01-31, 2026-02-28 -> 2026-03-31).
    const isLastDayOfMonth = (d: { year: number; month: number; day: number }) =>
      d.day === new Date(Date.UTC(d.year, d.month, 0)).getUTCDate();
    const monthDiff =
      (dates[1].year - dates[0].year) * 12 + (dates[1].month - dates[0].month);
    const sameDay = dates.every((d) => d.day === dates[0].day);
    const allMonthEnds = dates.every((d) => isLastDayOfMonth(d));
    if (monthDiff !== 0 && (sameDay || allMonthEnds)) {
      let linearMonths = true;
      for (let i = 2; i < dates.length; i += 1) {
        const diff =
          (dates[i].year - dates[i - 1].year) * 12 +
          (dates[i].month - dates[i - 1].month);
        if (diff !== monthDiff) {
          linearMonths = false;
          break;
        }
      }
      if (linearMonths) {
        const anchorDay = allMonthEnds ? 31 : dates[0].day;
        const last = dates[dates.length - 1];
        const out: string[] = new Array(targetLength);
        for (let i = 0; i < targetLength; i += 1) {
          out[i] = addMonthsClampedIso(
            last.year,
            last.month,
            anchorDay,
            monthDiff * (i + 1)
          );
        }
        return out;
      }
    }

    // Check consistent day-step (e.g. daily, weekly, biweekly).
    const DAY_MS = 86_400_000;
    const stepDays = Math.round((dates[1].utcMs - dates[0].utcMs) / DAY_MS);
    if (stepDays !== 0) {
      let linearDays = true;
      for (let i = 2; i < dates.length; i += 1) {
        if (Math.round((dates[i].utcMs - dates[i - 1].utcMs) / DAY_MS) !== stepDays) {
          linearDays = false;
          break;
        }
      }
      if (linearDays) {
        const lastMs = dates[dates.length - 1].utcMs;
        const out: string[] = new Array(targetLength);
        for (let i = 0; i < targetLength; i += 1) {
          out[i] = formatUtcDateIso(lastMs + stepDays * (i + 1) * DAY_MS);
        }
        return out;
      }
    }
  }

  // 2. Pure numeric linear sequence (e.g. 1, 2 -> 3, 4).
  if (sourceValues.length >= 2) {
    const nums = sourceValues.map((v) => {
      const trimmed = v.trim();
      if (!trimmed || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(trimmed)) return Number.NaN;
      return Number(trimmed);
    });
    if (nums.every((n) => Number.isFinite(n))) {
      const step = nums[1] - nums[0];
      let linear = true;
      for (let i = 2; i < nums.length; i += 1) {
        if (Math.abs(nums[i] - nums[i - 1] - step) > 1e-9) {
          linear = false;
          break;
        }
      }
      if (linear) {
        const last = nums[nums.length - 1];
        const decimals = Math.max(
          ...sourceValues.map((v) => {
            const dot = v.trim().indexOf('.');
            return dot >= 0 ? v.trim().length - dot - 1 : 0;
          })
        );
        const out: string[] = new Array(targetLength);
        for (let i = 0; i < targetLength; i += 1) {
          const val = last + step * (i + 1);
          out[i] = decimals > 0 ? val.toFixed(decimals) : String(Math.round(val));
        }
        return out;
      }
    }

    // 3. Matching prefix/suffix numeric sequence (e.g. "$100", "$200" or "Item 1", "Item 2" or "10%", "20%").
    const patternParts = sourceValues.map((v) => {
      const trimmed = v.trim();
      const match = trimmed.match(/^([^\d+-]*?)([+-]?\d+(?:\.\d+)?)([^\d]*)$/);
      if (!match) return null;
      return { prefix: match[1], numStr: match[2], num: Number(match[2]), suffix: match[3] };
    });
    if (patternParts.every((p) => p !== null)) {
      const parts = patternParts as NonNullable<(typeof patternParts)[number]>[];
      const prefix = parts[0].prefix;
      const suffix = parts[0].suffix;
      const sameAffix = parts.every((p) => p.prefix === prefix && p.suffix === suffix);
      if (sameAffix && (prefix.length > 0 || suffix.length > 0)) {
        const step = parts[1].num - parts[0].num;
        let linear = true;
        for (let i = 2; i < parts.length; i += 1) {
          if (Math.abs(parts[i].num - parts[i - 1].num - step) > 1e-9) {
            linear = false;
            break;
          }
        }
        if (linear && step !== 0) {
          const decimals = Math.max(
            ...parts.map((p) => {
              const dot = p.numStr.indexOf('.');
              return dot >= 0 ? p.numStr.length - dot - 1 : 0;
            })
          );
          const last = parts[parts.length - 1].num;
          const out: string[] = new Array(targetLength);
          for (let i = 0; i < targetLength; i += 1) {
            const val = last + step * (i + 1);
            const numText = decimals > 0 ? val.toFixed(decimals) : String(Math.round(val));
            out[i] = `${prefix}${numText}${suffix}`;
          }
          return out;
        }
      }
    }
  }

  const out: string[] = new Array(targetLength);
  for (let i = 0; i < targetLength; i += 1) {
    out[i] = sourceValues[i % sourceValues.length];
  }
  return out;
}
