import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  HEADER_HEIGHT,
  MAX_SCROLL_DOM_HEIGHT,
  ROW_GUTTER_WIDTH,
  ROW_HEIGHT,
  TAGS_COL_WIDTH,
  ACTION_COL_WIDTH,
  computeFillSequence,
  computeGridLayout,
  domScrollTopToLogicalY,
  findVisualColumnIndexAtX,
  formatHtmlTable,
  formatTsvMatrix,
  getCellViewportRect,
  getVisibleRange,
  hitTestGrid,
  logicalYToDomScrollTop,
  normalizePastedValue,
  parseClipboardMatrix,
  parseHtmlTableMatrix,
  parseTsvMatrix,
} from '../src/pipeline/canvasLayout.ts';
import type { PipelineColumn } from '../src/types/management.ts';

const SAMPLE_COLUMNS: PipelineColumn[] = [
  { id: 'name', label: 'Name', type: 'text' },
  { id: 'stage', label: 'Stage', type: 'stage', options: ['New', 'Won'] },
  { id: 'dealSize', label: 'Deal Size', type: 'currency', width: 160 },
];

describe('pipeline/canvasLayout', () => {
  it('computes column prefix sums with injected Tags column immediately after column 0', () => {
    const layout = computeGridLayout(SAMPLE_COLUMNS, 100);
    assert.equal(layout.visualColumns.length, 4);
    assert.equal(layout.visualColumns[0].colId, 'name');
    assert.equal(layout.visualColumns[0].width, 250);
    assert.equal(layout.visualColumns[1].kind, 'tags');
    assert.equal(layout.visualColumns[1].width, TAGS_COL_WIDTH);
    assert.equal(layout.visualColumns[2].colId, 'stage');
    assert.equal(layout.visualColumns[2].width, 165);
    assert.equal(layout.visualColumns[3].colId, 'dealSize');
    assert.equal(layout.visualColumns[3].width, 160);

    assert.equal(layout.dataColToVisualIndex[0], 0);
    assert.equal(layout.dataColToVisualIndex[1], 2);
    assert.equal(layout.dataColToVisualIndex[2], 3);
    assert.equal(layout.contentWidth, 250 + TAGS_COL_WIDTH + 165 + 160);
    assert.equal(layout.isScrollScaled, false);
    assert.equal(layout.domBodyHeight, 100 * ROW_HEIGHT);
  });

  it('respects width overrides and clamping', () => {
    const layout = computeGridLayout(SAMPLE_COLUMNS, 10, {
      columnWidths: { name: 20, stage: 9999 },
    });
    assert.equal(layout.visualColumns[0].width, 72); // min clamped
    assert.equal(layout.visualColumns[2].width, 640); // max clamped
  });

  it('binary-searches visual columns accurately across boundaries', () => {
    const layout = computeGridLayout(SAMPLE_COLUMNS, 10);
    assert.equal(findVisualColumnIndexAtX(layout, -1), -1);
    assert.equal(findVisualColumnIndexAtX(layout, 0), 0);
    assert.equal(findVisualColumnIndexAtX(layout, 249), 0);
    assert.equal(findVisualColumnIndexAtX(layout, 250), 1); // tags
    assert.equal(findVisualColumnIndexAtX(layout, 250 + TAGS_COL_WIDTH), 2); // stage
    assert.equal(findVisualColumnIndexAtX(layout, layout.contentWidth), -1);
  });

  it('computes visible row/column ranges and maps 100k & 1M row scrolling safely', () => {
    // 100,000 rows: 3.8M px (unscaled)
    const layout100k = computeGridLayout(SAMPLE_COLUMNS, 100_000);
    assert.equal(layout100k.isScrollScaled, false);
    assert.equal(layout100k.logicalBodyHeight, 100_000 * ROW_HEIGHT);
    const vis = getVisibleRange(layout100k, 0, 50_000 * ROW_HEIGHT, 1000, 480, 2);
    assert.equal(vis.startRow, 49_998);
    assert.ok(vis.endRow > 50_010 && vis.endRow < 50_020);
    assert.ok(vis.endRow - vis.startRow < 25);

    // 1,000,000 rows: 38M px (safely scaled under browser DOM height ceiling)
    const layout1m = computeGridLayout(SAMPLE_COLUMNS, 1_000_000);
    assert.equal(layout1m.isScrollScaled, true);
    assert.equal(layout1m.domBodyHeight, MAX_SCROLL_DOM_HEIGHT);
    const viewportBodyH = 500;
    const maxDomScroll = layout1m.domBodyHeight - viewportBodyH;
    const endLogicalY = domScrollTopToLogicalY(layout1m, maxDomScroll, viewportBodyH);
    assert.equal(
      Math.round(endLogicalY),
      layout1m.logicalBodyHeight - viewportBodyH
    );
    const roundTripDom = logicalYToDomScrollTop(layout1m, endLogicalY / 2, viewportBodyH);
    const roundTripLogical = domScrollTopToLogicalY(layout1m, roundTripDom, viewportBodyH);
    assert.ok(Math.abs(roundTripLogical - endLogicalY / 2) < 1);
  });

  it('hit-tests headers, resize handles, gutter, tags, cells, actions, and fill handle', () => {
    const layout = computeGridLayout(SAMPLE_COLUMNS, 20);
    const viewportW = 1000;

    // Corner
    assert.equal(hitTestGrid(layout, 10, 10, viewportW, 0, 0).zone, 'corner');
    // Column header (Name)
    const hName = hitTestGrid(layout, ROW_GUTTER_WIDTH + 40, 20, viewportW, 0, 0);
    assert.deepEqual(hName, {
      zone: 'col-header',
      dataColIndex: 0,
      colId: 'name',
      visualColIndex: 0,
    });
    // Column resize handle (right edge of Name = 48 + 250 = 298)
    const hResize = hitTestGrid(layout, ROW_GUTTER_WIDTH + 250, 20, viewportW, 0, 0);
    assert.deepEqual(hResize, {
      zone: 'col-resize',
      dataColIndex: 0,
      colId: 'name',
    });
    // Tags header
    assert.equal(
      hitTestGrid(layout, ROW_GUTTER_WIDTH + 265, 20, viewportW, 0, 0).zone,
      'tags-header'
    );
    // Row gutter row 2
    assert.deepEqual(
      hitTestGrid(layout, 20, HEADER_HEIGHT + 2 * ROW_HEIGHT + 5, viewportW, 0, 0),
      { zone: 'row-gutter', rowIndex: 2 }
    );
    // Action cell row 1
    assert.deepEqual(
      hitTestGrid(
        layout,
        viewportW - ACTION_COL_WIDTH + 10,
        HEADER_HEIGHT + ROW_HEIGHT + 5,
        viewportW,
        0,
        0
      ),
      { zone: 'action-cell', rowIndex: 1 }
    );
    // Tags cell row 0
    assert.equal(
      hitTestGrid(layout, ROW_GUTTER_WIDTH + 280, HEADER_HEIGHT + 10, viewportW, 0, 0)
        .zone,
      'tags-cell'
    );
    // Fill handle on bottom-right corner of cell (row 1, col 0)
    const cellRect = getCellViewportRect(layout, 1, 0, 0, 0)!;
    const hFill = hitTestGrid(
      layout,
      cellRect.x + cellRect.width,
      cellRect.y + cellRect.height,
      viewportW,
      0,
      0,
      { minRow: 1, maxRow: 1, minCol: 0, maxCol: 0 }
    );
    assert.deepEqual(hFill, { zone: 'fill-handle', rowIndex: 1, dataColIndex: 0 });
  });

  it('round-trips TSV and HTML clipboard matrices with multiline, empty cells, and special chars', () => {
    const matrix = [
      ['Northwind', '12000', 'Line 1\nLine 2'],
      ['Acme "Pro" & Co', '', 'Tab\tCell'],
    ];
    const tsv = formatTsvMatrix(matrix);
    assert.deepEqual(parseTsvMatrix(tsv), matrix);
    // Handles CRLF trailing newline from Excel
    assert.deepEqual(parseTsvMatrix('A\tB\r\nC\tD\r\n'), [
      ['A', 'B'],
      ['C', 'D'],
    ]);

    const html = formatHtmlTable(matrix);
    assert.deepEqual(parseHtmlTableMatrix(html), matrix);
    // Prefers HTML table over plain text when present
    assert.deepEqual(parseClipboardMatrix('fallback', html), matrix);
    // Falls back to TSV when HTML has no table
    assert.deepEqual(parseClipboardMatrix('A\tB\r\nC\tD', '<span>plain</span>'), [
      ['A', 'B'],
      ['C', 'D'],
    ]);
    // Normalizes Excel/Sheets NBSP, currency formatting, and slash dates
    assert.equal(normalizePastedValue(' $1,250.50\u00a0', 'currency'), '1250.50');
    assert.equal(normalizePastedValue('1/5/2026', 'date'), '2026-01-05');
    assert.equal(normalizePastedValue('Line 1\r\nLine 2', 'text'), 'Line 1\nLine 2');
  });

  it('extrapolates numeric, date, and pattern sequences and repeats plain text cyclically', () => {
    assert.deepEqual(computeFillSequence(['1', '2'], 4), ['3', '4', '5', '6']);
    assert.deepEqual(computeFillSequence(['10', '20', '30'], 2), ['40', '50']);
    assert.deepEqual(computeFillSequence(['1.5', '2.0'], 2), ['2.5', '3.0']);
    assert.deepEqual(computeFillSequence(['3', '2'], 2), ['1', '0']);
    // ISO date single-cell (+1 day), weekly (+7 days), and monthly (+1 month)
    assert.deepEqual(computeFillSequence(['2026-01-01'], 2), [
      '2026-01-02',
      '2026-01-03',
    ]);
    assert.deepEqual(computeFillSequence(['2026-01-01', '2026-01-08'], 2), [
      '2026-01-15',
      '2026-01-22',
    ]);
    assert.deepEqual(computeFillSequence(['2026-01-31', '2026-02-28'], 1), [
      '2026-03-31',
    ]);
    assert.deepEqual(computeFillSequence(['2026-01-15', '2026-02-15'], 2), [
      '2026-03-15',
      '2026-04-15',
    ]);
    // Pattern prefix/suffix sequences (Excel / Sheets style)
    assert.deepEqual(computeFillSequence(['Q1', 'Q2'], 3), ['Q3', 'Q4', 'Q5']);
    assert.deepEqual(computeFillSequence(['Item 1', 'Item 2'], 2), [
      'Item 3',
      'Item 4',
    ]);
    assert.deepEqual(computeFillSequence(['$100', '$200'], 2), ['$300', '$400']);
    // Plain text repeats cyclically
    assert.deepEqual(computeFillSequence(['Proposal'], 3), [
      'Proposal',
      'Proposal',
      'Proposal',
    ]);
    assert.deepEqual(computeFillSequence(['Proposal', 'Negotiation'], 3), [
      'Proposal',
      'Negotiation',
      'Proposal',
    ]);
  });

  it('hit-tests row resize boundaries in the gutter', () => {
    const layout = computeGridLayout(SAMPLE_COLUMNS, 20);
    const viewportW = 1000;
    const hitBottom = hitTestGrid(
      layout,
      20,
      HEADER_HEIGHT + ROW_HEIGHT - 2,
      viewportW,
      0,
      0
    );
    assert.deepEqual(hitBottom, { zone: 'row-resize', rowIndex: 0 });
  });
});
