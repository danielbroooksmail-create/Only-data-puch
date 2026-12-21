import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  buildViewProjection,
  cloneStore,
  deleteColumn,
  deleteRowsById,
  getCellComments,
  getCellWrapping,
  getColumnById,
  getColumnCount,
  getComputedCell,
  getDisplayCell,
  getDisplayCellByIndex,
  getDistinctColumnValues,
  getRawCell,
  getRowCount,
  getRowDto,
  getRowIndex,
  getRowTags,
  insertColumn,
  insertRows,
  parseNumericValue,
  reorderColumns,
  reorderRows,
  setCellComments,
  setCellValue,
  setCellWrapping,
  setComputedCell,
  setRowTags,
  sheetDtoToStore,
  storeToSheetDto,
  sumColumnNumeric,
  updateColumnMeta,
} from '../src/pipeline/model.ts';
import { TAGS_COLUMN_KEY } from '../src/pipeline/types.ts';
import type { PipelineSheet } from '../src/types/management.ts';
import {
  PRODUCTION_STATE_FILE,
  createSyntheticPipelineSheet,
  createTempStateDir,
  hashFileSha256,
  readJsonFile,
  writeDeterministicV4FixtureToTemp,
} from './helpers/tempState.ts';

interface FixtureState {
  schemaVersion: number;
  pipelineSheets: Record<string, PipelineSheet>;
  pipelineOrder: string[];
}

describe('pipeline/model (scalable in-memory SpreadsheetStore)', () => {
  it('round-trips all 12 fixture sheets losslessly without touching production file', () => {
    const prodExists = fs.existsSync(PRODUCTION_STATE_FILE);
    const prodHashBefore = prodExists ? hashFileSha256(PRODUCTION_STATE_FILE) : null;
    const workspace = createTempStateDir('ledgerops-model-fixture-');
    try {
      writeDeterministicV4FixtureToTemp(workspace);
      const state = readJsonFile<FixtureState>(workspace.stateFile);
      const sheetIds = Object.keys(state.pipelineSheets);
      assert.equal(sheetIds.length, 12);

      for (const sheetId of sheetIds) {
        const original = state.pipelineSheets[sheetId];
        const store = sheetDtoToStore(original);
        assert.equal(getRowCount(store), original.rows.length);
        assert.equal(getColumnCount(store), original.columns.length);
        assert.equal(store.version, original.version ?? 1);

        const roundTripped = storeToSheetDto(store);
        assert.equal(roundTripped.id, original.id);
        assert.equal(roundTripped.name, original.name);
        assert.equal(roundTripped.description, original.description);
        assert.equal(roundTripped.pinned, original.pinned);
        assert.deepEqual(roundTripped.tags, original.tags);
        assert.deepEqual(roundTripped.columns, original.columns);
        assert.deepEqual(roundTripped.rows, original.rows);
      }

      if (prodExists && prodHashBefore) {
        assert.equal(hashFileSha256(PRODUCTION_STATE_FILE), prodHashBefore);
      }
    } finally {
      workspace.cleanup();
    }
  });

  it('preserves column metadata, sheet metadata, sparse tags/comments/wrapping, and extra cell keys', () => {
    const sheet: PipelineSheet = {
      id: 'rich-sheet',
      name: 'Rich Pipeline',
      description: 'Full metadata coverage',
      color: '#2563eb',
      icon: 'briefcase',
      tag: 'Finance',
      tags: [{ id: 't1', label: 'VIP', color: '#ef4444' }],
      pinned: true,
      version: 7,
      updatedAt: '2026-12-19T10:00:00.000Z',
      columns: [
        {
          id: 'name',
          label: 'Name',
          type: 'text',
          width: 240,
          frozen: true,
          align: 'left',
          permission: 'editable',
        },
        {
          id: 'amount',
          label: 'Amount',
          type: 'currency',
          width: 140,
          align: 'right',
          permission: 'readonly',
        },
        {
          id: 'secret',
          label: 'Margin',
          type: 'number',
          hidden: true,
          permission: 'hidden',
        },
      ],
      rows: [
        {
          id: 'r1',
          cells: {
            name: 'Northwind Deal',
            amount: '$12,500.50',
            secret: '42',
            legacyKey: 'preserved-value',
          },
          tags: [{ id: 't1', label: 'VIP', color: '#ef4444' }],
          comments: {
            amount: [
              {
                id: 'c1',
                text: 'Approved by CFO',
                author: 'Daniel Brooks',
                createdAt: '2026-12-19T09:00:00.000Z',
              },
            ],
          },
          wrapping: { name: 'wrap' },
        },
        {
          id: 'r2',
          cells: {
            name: 'Contoso Renewal',
            amount: '$4,000',
            secret: '30',
          },
        },
      ],
    };

    const store = sheetDtoToStore(sheet);
    assert.equal(store.tagsByRowId.size, 1);
    assert.equal(store.commentsByRowId.size, 1);
    assert.equal(store.wrappingByRowId.size, 1);
    assert.equal(store.extraCellsByRowId.size, 1);
    assert.equal(getRawCell(store, 'r1', 'legacyKey'), 'preserved-value');

    const roundTripped = storeToSheetDto(store);
    assert.deepEqual(roundTripped, sheet);

    // Clone isolation check
    const cloned = cloneStore(store);
    setCellValue(cloned, 'r1', 'name', 'Modified Clone');
    assert.equal(getRawCell(store, 'r1', 'name'), 'Northwind Deal');
    assert.equal(getRawCell(cloned, 'r1', 'name'), 'Modified Clone');
  });

  it('keeps computed values separate from raw input and supports clearing', () => {
    const store = sheetDtoToStore({
      id: 'formula-ready',
      name: 'Formula Ready',
      description: '',
      columns: [
        { id: 'item', label: 'Item', type: 'text' },
        { id: 'total', label: 'Total', type: 'currency' },
      ],
      rows: [
        { id: 'r1', cells: { item: 'Widgets', total: '=10*25' } },
        { id: 'r2', cells: { item: 'Gadgets', total: '150' } },
      ],
    });

    assert.equal(getComputedCell(store, 'r1', 'total'), undefined);
    setComputedCell(store, 'r1', 'total', '250');

    assert.equal(getRawCell(store, 'r1', 'total'), '=10*25');
    assert.equal(getComputedCell(store, 'r1', 'total'), '250');
    assert.equal(getDisplayCell(store, 'r1', 'total'), '250');
    assert.equal(getDisplayCellByIndex(store, 0, 'total'), '250');
    assert.equal(sumColumnNumeric(store, 'total'), 400);

    // Clear computed override -> display reverts to raw input
    setComputedCell(store, 'r1', 'total', undefined);
    assert.equal(store.computedColumns.size, 0);
    assert.equal(getDisplayCell(store, 'r1', 'total'), '=10*25');
  });

  it('supports sparse metadata edits and cleans up empty entries', () => {
    const store = sheetDtoToStore(createSyntheticPipelineSheet(3));
    const rev0 = store.revision;

    // No-op cell write should not bump revision
    setCellValue(store, 'syn_row_1', 'name', 'Record 1');
    assert.equal(store.revision, rev0);

    const prevName = setCellValue(store, 'syn_row_1', 'name', 'Updated Record 1');
    assert.equal(prevName, 'Record 1');
    assert.equal(store.revision, rev0 + 1);

    setRowTags(store, 'syn_row_1', [{ id: 'hot', label: 'Hot', color: '#f97316' }]);
    assert.equal(getRowTags(store, 'syn_row_1').length, 1);
    assert.equal(store.tagsByRowId.size, 1);
    setRowTags(store, 'syn_row_1', []);
    assert.equal(store.tagsByRowId.size, 0);

    setCellComments(store, 'syn_row_2', 'name', [
      { id: 'c1', text: 'Note', author: 'A', createdAt: '2026-01-01T00:00:00.000Z' },
    ]);
    assert.equal(getCellComments(store, 'syn_row_2', 'name').length, 1);
    setCellComments(store, 'syn_row_2', 'name', []);
    assert.equal(store.commentsByRowId.size, 0);

    setCellWrapping(store, 'syn_row_3', 'name', 'clip');
    assert.equal(getCellWrapping(store, 'syn_row_3', 'name'), 'clip');
    setCellWrapping(store, 'syn_row_3', 'name', undefined);
    assert.equal(store.wrappingByRowId.size, 0);
  });

  it('supports row and column structural edits while keeping indices aligned', () => {
    const store = sheetDtoToStore(createSyntheticPipelineSheet(4));

    // Insert row in middle, skip duplicate ID
    insertRows(store, 2, [
      {
        id: 'new_mid',
        cells: { name: 'Inserted', stage: 'Proposal', dealSize: '9999' },
        tags: [{ id: 'vip', label: 'VIP', color: '#ef4444' }],
      },
      {
        id: 'syn_row_1', // duplicate - should be skipped
        cells: { name: 'Duplicate', stage: 'Proposal', dealSize: '1' },
      },
    ]);
    assert.equal(getRowCount(store), 5);
    assert.equal(getRowIndex(store, 'new_mid'), 2);
    assert.equal(getRawCell(store, 'syn_row_1', 'name'), 'Record 1');

    // Reorder rows
    reorderRows(store, ['new_mid', 'syn_row_4']);
    assert.equal(store.rowIds[0], 'new_mid');
    assert.equal(store.rowIds[1], 'syn_row_4');
    assert.equal(getRowIndex(store, 'new_mid'), 0);
    assert.equal(getRowIndex(store, 'syn_row_4'), 1);
    assert.equal(getRowDto(store, 'new_mid')?.cells.name, 'Inserted');

    // Delete row and verify sparse cleanup
    const { removed } = deleteRowsById(store, new Set(['new_mid', 'missing']));
    assert.equal(removed.length, 1);
    assert.equal(removed[0].index, 0);
    assert.equal(removed[0].row.id, 'new_mid');
    assert.equal(store.tagsByRowId.size, 0);
    assert.equal(getRowCount(store), 4);
    assert.equal(getRowIndex(store, 'new_mid'), -1);

    // Column insert, meta update, reorder, delete
    insertColumn(
      store,
      1,
      { id: 'owner', label: 'Owner', type: 'text', width: 160 },
      new Map([['syn_row_4', 'Elena']])
    );
    assert.equal(getColumnCount(store), 4);
    assert.equal(getRawCell(store, 'syn_row_4', 'owner'), 'Elena');

    const prevCol = updateColumnMeta(store, 'owner', {
      label: 'Account Owner',
      width: undefined,
      frozen: true,
    });
    assert.equal(prevCol?.label, 'Owner');
    assert.equal(prevCol?.width, 160);
    const updatedCol = getColumnById(store, 'owner');
    assert.equal(updatedCol?.label, 'Account Owner');
    assert.equal(updatedCol?.frozen, true);
    assert.equal('width' in updatedCol!, false);

    setCellComments(store, 'syn_row_4', 'owner', [
      { id: 'c1', text: 'Owner note', author: 'Test', createdAt: '2026-01-01T00:00:00.000Z' },
    ]);
    setCellWrapping(store, 'syn_row_4', 'owner', 'wrap');
    setComputedCell(store, 'syn_row_4', 'owner', 'Elena R.');

    reorderColumns(store, ['dealSize', 'owner']);
    assert.equal(store.columns[0].id, 'dealSize');
    assert.equal(store.columns[1].id, 'owner');

    const deletedCol = deleteColumn(store, 'owner');
    assert.ok(deletedCol);
    assert.equal(deletedCol.index, 1);
    assert.equal(deletedCol.comments?.size, 1);
    assert.equal(deletedCol.wrapping?.size, 1);
    assert.equal(deletedCol.computed?.size, 1);
    assert.equal(store.commentsByRowId.size, 0);
    assert.equal(store.wrappingByRowId.size, 0);
    assert.equal(store.computedColumns.size, 0);
    assert.equal(getColumnCount(store), 3);
  });

  it('filters, searches, sorts, and aggregates client-side across all data types', () => {
    assert.equal(parseNumericValue('$138,012.50'), 138012.5);
    assert.equal(parseNumericValue('(4,200)'), -4200);
    assert.equal(parseNumericValue('-€99.25'), -99.25);
    assert.equal(Number.isNaN(parseNumericValue('N/A')), true);
    assert.equal(Number.isNaN(parseNumericValue('')), true);

    const store = sheetDtoToStore({
      id: 'ops',
      name: 'Ops',
      description: '',
      columns: [
        { id: 'name', label: 'Name', type: 'text' },
        { id: 'amount', label: 'Amount', type: 'currency' },
        { id: 'closeDate', label: 'Close Date', type: 'date' },
        { id: 'secret', label: 'Secret', type: 'text', hidden: true },
      ],
      rows: [
        {
          id: 'r1',
          cells: { name: 'Alpha', amount: '$2,500', closeDate: '2026-05-01', secret: 'xyzzy' },
          tags: [{ id: 't-ent', label: 'Enterprise', color: '#2563eb' }],
        },
        {
          id: 'r2',
          cells: { name: 'Beta', amount: '$10,000', closeDate: '2026-02-15', secret: '' },
          tags: [{ id: 't-smb', label: 'SMB', color: '#16a34a' }],
        },
        {
          id: 'r3',
          cells: { name: 'Gamma', amount: '', closeDate: '2026-03-20', secret: 'none' },
        },
        {
          id: 'r4',
          cells: { name: 'Delta', amount: '$750', closeDate: '2026-01-10', secret: '' },
          tags: [{ id: 't-ent', label: 'Enterprise', color: '#2563eb' }],
        },
      ],
    });

    // Global search matches hidden column when includeHiddenColumns defaults true
    assert.equal(buildViewProjection(store, { search: 'xyzzy' }).matchedRowCount, 1);
    assert.equal(
      buildViewProjection(store, { search: 'xyzzy', includeHiddenColumns: false }).matchedRowCount,
      0
    );

    // Search matches tag label
    assert.equal(buildViewProjection(store, { search: 'enterprise' }).matchedRowCount, 2);

    // Tag filter by id
    const tagged = buildViewProjection(store, { tagFilter: 't-ent' });
    assert.deepEqual(Array.from(tagged.viewRowIndices), [0, 3]);

    // Currency sort descending pushes empty value (r3, idx 2) to the end
    const sortedAmount = buildViewProjection(store, {
      sort: { colId: 'amount', direction: 'desc' },
    });
    assert.deepEqual(Array.from(sortedAmount.viewRowIndices), [1, 0, 3, 2]);

    // Date sort ascending
    const sortedDate = buildViewProjection(store, {
      sort: { colId: 'closeDate', direction: 'asc' },
    });
    assert.deepEqual(Array.from(sortedDate.viewRowIndices), [3, 1, 2, 0]);

    // Tags sort ascending (empty row r3 pushed to the end)
    const sortedTags = buildViewProjection(store, {
      sort: { colId: TAGS_COLUMN_KEY, direction: 'asc' },
    });
    assert.deepEqual(Array.from(sortedTags.viewRowIndices), [0, 3, 1, 2]);

    // Combined column filters
    const filtered = buildViewProjection(store, {
      columnFilters: [
        { colId: 'amount', operator: 'gte', value: '1000' },
        { colId: 'closeDate', operator: 'lt', value: '2026-04-01' },
      ],
    });
    assert.deepEqual(Array.from(filtered.viewRowIndices), [1]);

    // Empty / notEmpty
    assert.equal(
      buildViewProjection(store, {
        columnFilters: [{ colId: 'amount', operator: 'empty' }],
      }).matchedRowCount,
      1
    );
    assert.equal(
      buildViewProjection(store, {
        columnFilters: [{ colId: 'amount', operator: 'notEmpty' }],
      }).matchedRowCount,
      3
    );

    // Numeric sum (all rows vs projected view)
    assert.equal(sumColumnNumeric(store, 'amount'), 13250);
    assert.equal(sumColumnNumeric(store, 'amount', tagged.viewRowIndices), 3250);

    // Distinct values
    assert.deepEqual(getDistinctColumnValues(store, 'name'), [
      'Alpha',
      'Beta',
      'Delta',
      'Gamma',
    ]);
  });

  it('handles 100,000 rows in memory with fast load, filter, sort, aggregate, edit, and compaction', () => {
    const ROW_COUNT = 100_000;
    const sheet = createSyntheticPipelineSheet(ROW_COUNT, { extraColumns: 5 });

    const tStart = performance.now();
    const store = sheetDtoToStore(sheet);
    const loadMs = performance.now() - tStart;

    assert.equal(getRowCount(store), ROW_COUNT);
    assert.equal(getColumnCount(store), 8);
    assert.ok(loadMs < 2000, `Expected 100k load < 2000ms, got ${loadMs.toFixed(1)}ms`);

    // Exact expected sum: dealSize cycles 1000..100000 in blocks of 100
    // Sum of 1..100 = 5050 -> * 1000 = 5,050,000 per 100 rows -> * 1000 blocks = 5,050,000,000
    const tSum = performance.now();
    const totalDealValue = sumColumnNumeric(store, 'dealSize');
    const sumMs = performance.now() - tSum;
    assert.equal(totalDealValue, 5_050_000_000);
    assert.ok(sumMs < 1500, `Expected 100k sum < 1500ms, got ${sumMs.toFixed(1)}ms`);

    // O(1) point edit in the middle of 100k rows
    const prev = setCellValue(store, 'syn_row_50000', 'name', 'Needle Target');
    assert.equal(prev, 'Record 50000');
    assert.equal(getRawCell(store, 'syn_row_50000', 'name'), 'Needle Target');

    // Full in-memory search
    const tSearch = performance.now();
    const searchProj = buildViewProjection(store, { search: 'needle target' });
    const searchMs = performance.now() - tSearch;
    assert.equal(searchProj.totalRowCount, ROW_COUNT);
    assert.equal(searchProj.matchedRowCount, 1);
    assert.equal(store.rowIds[searchProj.viewRowIndices[0]], 'syn_row_50000');
    assert.ok(searchMs < 2000, `Expected 100k search < 2000ms, got ${searchMs.toFixed(1)}ms`);

    // Full in-memory currency sort on 100k rows
    const tSort = performance.now();
    const sortProj = buildViewProjection(store, {
      sort: { colId: 'dealSize', direction: 'desc' },
    });
    const sortMs = performance.now() - tSort;
    assert.equal(sortProj.matchedRowCount, ROW_COUNT);
    assert.equal(getDisplayCellByIndex(store, sortProj.viewRowIndices[0], 'dealSize'), '100000');
    assert.equal(
      getDisplayCellByIndex(store, sortProj.viewRowIndices[ROW_COUNT - 1], 'dealSize'),
      '1000'
    );
    assert.ok(sortMs < 3000, `Expected 100k sort < 3000ms, got ${sortMs.toFixed(1)}ms`);

    // Single-pass compaction deleting 10,000 rows
    const toDelete = new Set<string>();
    for (let i = 1; i <= 10_000; i += 1) toDelete.add(`syn_row_${i}`);
    const tDel = performance.now();
    const { removed } = deleteRowsById(store, toDelete);
    const delMs = performance.now() - tDel;
    assert.equal(removed.length, 10_000);
    assert.equal(getRowCount(store), 90_000);
    assert.equal(getRowIndex(store, 'syn_row_10001'), 0);
    assert.ok(delMs < 2000, `Expected 10k compaction delete < 2000ms, got ${delMs.toFixed(1)}ms`);
  });
});
