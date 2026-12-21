import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { describe, it } from 'node:test';
import type { PipelineSheet } from '../src/types/management.ts';
import {
  buildRowByIdMap,
  buildRowIndexMap,
  getDisplayRowNumber,
} from '../src/utils/rowIndex.ts';
import {
  createSyntheticPipelineSheet,
  createTempStateDir,
  readJsonFile,
  writeDeterministicV4FixtureToTemp,
} from './helpers/tempState.ts';

interface ConsoleStateFixture {
  pipelineSheets: Record<string, PipelineSheet>;
}

describe('O(1) row-index lookup helpers', () => {
  it('handles empty row lists cleanly', () => {
    const indexMap = buildRowIndexMap([]);
    const rowMap = buildRowByIdMap([]);
    assert.equal(indexMap.size, 0);
    assert.equal(rowMap.size, 0);
    assert.equal(getDisplayRowNumber(indexMap, 'missing', 3), 4);
  });

  it('matches exact underlying row indices across all 12 fixture sheets', () => {
    const workspace = createTempStateDir();
    try {
      writeDeterministicV4FixtureToTemp(workspace);
      const snapshot = readJsonFile<ConsoleStateFixture>(workspace.stateFile);

      for (const sheet of Object.values(snapshot.pipelineSheets)) {
        const indexMap = buildRowIndexMap(sheet.rows);
        const rowMap = buildRowByIdMap(sheet.rows);
        assert.equal(indexMap.size, sheet.rows.length);
        assert.equal(rowMap.size, sheet.rows.length);

        sheet.rows.forEach((row, expectedIdx) => {
          assert.equal(indexMap.get(row.id), expectedIdx);
          assert.equal(rowMap.get(row.id), row);
          assert.equal(getDisplayRowNumber(indexMap, row.id, 999), expectedIdx + 1);
        });
      }
    } finally {
      workspace.cleanup();
    }
  });

  it('preserves underlying sheet row numbers for filtered and reordered subsets', () => {
    const sheet = createSyntheticPipelineSheet(10);
    const indexMap = buildRowIndexMap(sheet.rows);
    const filteredAndReversed = [sheet.rows[8], sheet.rows[3], sheet.rows[0]];

    assert.equal(getDisplayRowNumber(indexMap, filteredAndReversed[0].id, 0), 9);
    assert.equal(getDisplayRowNumber(indexMap, filteredAndReversed[1].id, 1), 4);
    assert.equal(getDisplayRowNumber(indexMap, filteredAndReversed[2].id, 2), 1);
    assert.equal(getDisplayRowNumber(indexMap, 'unknown_id', 2), 3);
  });

  it('resolves 100,000 row numbers rapidly in O(N) total time', () => {
    const rowCount = 100_000;
    const sheet = createSyntheticPipelineSheet(rowCount);

    const start = performance.now();
    const indexMap = buildRowIndexMap(sheet.rows);
    let checksum = 0;
    for (let i = 0; i < rowCount; i += 1) {
      checksum += getDisplayRowNumber(indexMap, sheet.rows[i].id, i);
    }
    const elapsedMs = performance.now() - start;

    assert.equal(indexMap.size, rowCount);
    assert.equal(getDisplayRowNumber(indexMap, 'syn_row_1', 0), 1);
    assert.equal(getDisplayRowNumber(indexMap, 'syn_row_50000', 0), 50_000);
    assert.equal(getDisplayRowNumber(indexMap, 'syn_row_100000', 0), 100_000);
    assert.equal(checksum, (rowCount * (rowCount + 1)) / 2);
    assert.ok(elapsedMs < 1500, `Expected < 1500ms for 100k lookups, got ${elapsedMs.toFixed(1)}ms`);
  });
});
