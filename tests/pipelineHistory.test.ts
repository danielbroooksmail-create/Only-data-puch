import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyOperationToSheet,
  applyOperationToStore,
  createHistoryStack,
  diffSheetsToOperation,
  estimateOperationBytes,
  invertOperation,
  popRedo,
  popUndo,
  recordOperation,
  type SheetOperation,
} from '../src/pipeline/history.ts';
import {
  getCellComments,
  getCellWrapping,
  getColumnCount,
  getComputedCell,
  getRawCell,
  getRowCount,
  getRowTags,
  sheetDtoToStore,
  storeToSheetDto,
} from '../src/pipeline/model.ts';
import type { PipelineSheet } from '../src/types/management.ts';
import { createSyntheticPipelineSheet } from './helpers/tempState.ts';

function makeBaseSheet(): PipelineSheet {
  return {
    id: 'hist-test',
    name: 'History Test',
    description: 'Testing operation-based undo/redo',
    columns: [
      { id: 'name', label: 'Name', type: 'text' },
      { id: 'stage', label: 'Stage', type: 'stage', options: ['New', 'Won'] },
      { id: 'amount', label: 'Amount', type: 'currency' },
    ],
    rows: [
      {
        id: 'r1',
        cells: { name: 'Alpha', stage: 'New', amount: '1000' },
        tags: [{ id: 't1', label: 'Hot', color: '#ef4444' }],
      },
      {
        id: 'r2',
        cells: { name: 'Beta', stage: 'Won', amount: '5000' },
        comments: {
          amount: [
            { id: 'c1', text: 'Confirmed', author: 'Alex', createdAt: '2026-01-01' },
          ],
        },
        wrapping: { name: 'wrap' },
      },
      {
        id: 'r3',
        cells: { name: 'Gamma', stage: 'New', amount: '2500' },
      },
    ],
  };
}

describe('pipeline/history (operation-based undo/redo)', () => {
  it('manages undo/redo stacks, skips empty ops, clears redo, and caps length', () => {
    let stack = createHistoryStack(3);
    assert.equal(popUndo(stack).entry, null);
    assert.equal(popRedo(stack).entry, null);

    // Empty operations are ignored
    stack = recordOperation(stack, { type: 'setCells', changes: [] }, 'noop');
    assert.equal(stack.undo.length, 0);

    stack = recordOperation(stack, {
      type: 'setCells',
      changes: [{ rowId: 'r1', colId: 'name', before: 'A', after: 'B' }],
    });
    stack = recordOperation(stack, {
      type: 'setCells',
      changes: [{ rowId: 'r1', colId: 'name', before: 'B', after: 'C' }],
    });
    stack = recordOperation(stack, {
      type: 'setCells',
      changes: [{ rowId: 'r1', colId: 'name', before: 'C', after: 'D' }],
    });
    stack = recordOperation(stack, {
      type: 'setCells',
      changes: [{ rowId: 'r1', colId: 'name', before: 'D', after: 'E' }],
    });
    assert.equal(stack.undo.length, 3);
    assert.equal((stack.undo[0].op as { changes: Array<{ after: string }> }).changes[0].after, 'C');

    // Undo pushes to redo; new edit clears redo
    const u1 = popUndo(stack);
    stack = u1.stack;
    assert.equal(stack.redo.length, 1);
    const r1 = popRedo(stack);
    stack = r1.stack;
    assert.equal(stack.redo.length, 0);

    const u2 = popUndo(stack);
    stack = u2.stack;
    assert.equal(stack.redo.length, 1);
    stack = recordOperation(stack, {
      type: 'setCells',
      changes: [{ rowId: 'r1', colId: 'name', before: 'D', after: 'Z' }],
    });
    assert.equal(stack.redo.length, 0);
  });

  it('round-trips every operation type forward and inverted on both PipelineSheet and SpreadsheetStore', () => {
    const initial = makeBaseSheet();
    const store = sheetDtoToStore(initial);
    store.computedColumns.set('amount', new Map([['r2', '5000.00']]));
    let sheet = structuredClone(initial);

    const ops: SheetOperation[] = [
      {
        type: 'setCells',
        changes: [
          { rowId: 'r1', colId: 'name', before: 'Alpha', after: 'Alpha Prime' },
          { rowId: 'r3', colId: 'amount', before: '2500', after: '3200' },
        ],
      },
      {
        type: 'setRowTags',
        rowId: 'r1',
        before: [{ id: 't1', label: 'Hot', color: '#ef4444' }],
        after: [
          { id: 't1', label: 'Hot', color: '#ef4444' },
          { id: 't2', label: 'VIP', color: '#2563eb' },
        ],
      },
      {
        type: 'setCellComments',
        rowId: 'r2',
        colId: 'amount',
        before: [
          { id: 'c1', text: 'Confirmed', author: 'Alex', createdAt: '2026-01-01' },
        ],
        after: [
          { id: 'c1', text: 'Confirmed', author: 'Alex', createdAt: '2026-01-01' },
          { id: 'c2', text: 'Invoiced', author: 'Sam', createdAt: '2026-01-02' },
        ],
      },
      {
        type: 'setCellWrapping',
        changes: [
          { rowId: 'r2', colId: 'name', before: 'wrap', after: 'overflow' },
          { rowId: 'r1', colId: 'name', before: undefined, after: 'clip' },
        ],
      },
      {
        type: 'insertRows',
        entries: [
          {
            index: 1,
            row: {
              id: 'r_inserted',
              cells: { name: 'Inserted', stage: 'New', amount: '900' },
            },
          },
        ],
      },
      { type: 'moveRow', rowId: 'r_inserted', fromIndex: 1, toIndex: 3 },
      {
        type: 'deleteRows',
        entries: [
          {
            index: 0,
            row: {
              id: 'r1',
              cells: { name: 'Alpha Prime', stage: 'New', amount: '1000' },
              tags: [
                { id: 't1', label: 'Hot', color: '#ef4444' },
                { id: 't2', label: 'VIP', color: '#2563eb' },
              ],
              wrapping: { name: 'clip' },
            },
          },
        ],
      },
      {
        type: 'insertColumn',
        index: 1,
        column: { id: 'owner', label: 'Owner', type: 'text', width: 180 },
        values: [{ rowId: 'r2', value: 'Elena' }],
      },
      {
        type: 'updateColumn',
        colId: 'owner',
        before: { id: 'owner', label: 'Owner', type: 'text', width: 180 },
        after: { id: 'owner', label: 'Account Owner', type: 'text', width: 220, frozen: true },
      },
      { type: 'moveColumn', colId: 'owner', fromIndex: 1, toIndex: 3 },
      {
        type: 'deleteColumn',
        index: 2,
        column: { id: 'amount', label: 'Amount', type: 'currency' },
        values: [
          { rowId: 'r2', value: '5000' },
          { rowId: 'r3', value: '3200' },
          { rowId: 'r_inserted', value: '900' },
        ],
        computed: [{ rowId: 'r2', value: '5000.00' }],
        comments: [
          {
            rowId: 'r2',
            list: [
              { id: 'c1', text: 'Confirmed', author: 'Alex', createdAt: '2026-01-01' },
              { id: 'c2', text: 'Invoiced', author: 'Sam', createdAt: '2026-01-02' },
            ],
          },
        ],
      },
    ];

    // Apply every operation forward
    for (const op of ops) {
      applyOperationToStore(store, op);
      sheet = applyOperationToSheet(sheet, op);
    }

    assert.equal(getRowCount(store), 3);
    assert.equal(getColumnCount(store), 3);
    assert.equal(getRawCell(store, 'r2', 'owner'), 'Elena');
    assert.equal(getRawCell(store, 'r2', 'amount'), '');
    assert.equal(sheet.rows.length, 3);
    assert.equal(sheet.columns.length, 3);

    // Undo every operation in reverse order and confirm exact restoration
    for (let i = ops.length - 1; i >= 0; i -= 1) {
      const inv = invertOperation(ops[i]);
      applyOperationToStore(store, inv);
      sheet = applyOperationToSheet(sheet, inv);
    }

    assert.deepEqual(sheet, initial);
    const restoredFromStore = storeToSheetDto(store);
    assert.deepEqual(restoredFromStore.columns, initial.columns);
    assert.deepEqual(restoredFromStore.rows, initial.rows);
    assert.equal(getComputedCell(store, 'r2', 'amount'), '5000.00');
    assert.equal(getCellComments(store, 'r2', 'amount').length, 1);
    assert.equal(getCellWrapping(store, 'r2', 'name'), 'wrap');
    assert.equal(getRowTags(store, 'r1').length, 1);
  });

  it('diffs modified sheets into minimal delta operations and reverses batch transforms', () => {
    const before = makeBaseSheet();
    const after: PipelineSheet = {
      ...before,
      columns: [
        { ...before.columns[0], label: 'Deal Name' },
        before.columns[2],
        before.columns[1],
      ],
      rows: [
        before.rows[2],
        {
          ...before.rows[0],
          cells: { ...before.rows[0].cells, amount: '9999' },
        },
        {
          id: 'r4',
          cells: { name: 'Delta', stage: 'New', amount: '400' },
        },
      ],
    };

    const op = diffSheetsToOperation(before, after, 'Complex edit');
    assert.ok(op);
    assert.equal(op.type, 'batch');

    const forward = applyOperationToSheet(before, op);
    assert.deepEqual(forward.columns, after.columns);
    assert.deepEqual(forward.rows, after.rows);

    const undone = applyOperationToSheet(forward, invertOperation(op));
    assert.deepEqual(undone.columns, before.columns);
    assert.deepEqual(undone.rows, before.rows);
  });

  it('keeps single-cell and moveRow deltas tiny (< 300 bytes) on 100,000-row sheets', () => {
    const sheet = createSyntheticPipelineSheet(100_000, { extraColumns: 4 });
    const store = sheetDtoToStore(sheet);

    const cellOp: SheetOperation = {
      type: 'setCells',
      changes: [
        {
          rowId: 'syn_row_50000',
          colId: 'name',
          before: 'Record 50000',
          after: 'Updated 50000',
        },
      ],
    };
    const moveOp: SheetOperation = {
      type: 'moveRow',
      rowId: 'syn_row_50000',
      fromIndex: 49_999,
      toIndex: 100,
    };

    const cellBytes = estimateOperationBytes(cellOp);
    const moveBytes = estimateOperationBytes(moveOp);
    assert.ok(cellBytes < 250, `Expected cell delta < 250 bytes, got ${cellBytes}`);
    assert.ok(moveBytes < 250, `Expected moveRow delta < 250 bytes, got ${moveBytes}`);

    // Pointer-skipping diff across 100,000 rows where only 1 row changed
    const nextRows = sheet.rows.slice();
    nextRows[49_999] = {
      ...nextRows[49_999],
      cells: { ...nextRows[49_999].cells, name: 'Updated 50000' },
    };
    const t0 = performance.now();
    const diffOp = diffSheetsToOperation(
      sheet,
      { columns: sheet.columns, rows: nextRows },
      'Edit single cell'
    );
    const diffMs = performance.now() - t0;
    assert.ok(diffOp);
    assert.equal(diffOp.type, 'setCells');
    assert.ok(estimateOperationBytes(diffOp) < 250);
    assert.ok(diffMs < 500, `Expected 100k pointer-skip diff < 500ms, got ${diffMs.toFixed(1)}ms`);

    // Apply forward + undo on 100k store
    applyOperationToStore(store, cellOp);
    assert.equal(getRawCell(store, 'syn_row_50000', 'name'), 'Updated 50000');
    applyOperationToStore(store, invertOperation(cellOp));
    assert.equal(getRawCell(store, 'syn_row_50000', 'name'), 'Record 50000');
  });
});
