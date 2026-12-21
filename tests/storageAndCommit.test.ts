import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildCommitPayload,
  compactPendingOperations,
  createDirtyTracker,
  getPendingOpCount,
  isTrackerDirty,
  markSaveFailed,
  markSaveSucceeded,
  markSaving,
  recordDirtyOp,
  recordDirtyRedo,
  recordDirtyUndo,
} from '../src/pipeline/dirtyTracker.ts';
import type { PipelineSheet } from '../src/types/management.ts';
import {
  createStorageEngine,
  isValidSheetId,
  resolveSheetFilePath,
  SCHEMA_VERSION_V4,
  SCHEMA_VERSION_V5,
  StorageConflictError,
  StorageValidationError,
  verifySheetEquality,
  writeFileAtomicAsync,
} from '../server/storage.ts';
import {
  createTempStateDir,
  hashFileSha256,
  PRODUCTION_STATE_FILE,
  readJsonFile,
  writeDeterministicV4FixtureToTemp,
} from './helpers/tempState.ts';

interface RawV4State {
  schemaVersion: number;
  pipelineOrder: string[];
  pipelineSheets: Record<string, PipelineSheet>;
}

interface RawV5State {
  schemaVersion: number;
  pipelineOrder: string[];
  pipelineMeta: Record<string, { id: string; rowCount: number; columnCount: number; version: number }>;
  pipelineSheets?: unknown;
  migratedFromBackup?: string;
}

describe('Step 6: storage engine, atomic persistence, migration & dirty tracker', () => {
  it('blocks invalid and path-traversal sheet IDs strictly inside sheetsDir', () => {
    assert.equal(isValidSheetId('sales'), true);
    assert.equal(isValidSheetId('lead_abc-123.v2'), true);
    assert.equal(isValidSheetId(''), false);
    assert.equal(isValidSheetId('../console-state'), false);
    assert.equal(isValidSheetId('..\\console-state'), false);
    assert.equal(isValidSheetId('sub/sheet'), false);
    assert.equal(isValidSheetId('..'), false);
    assert.equal(isValidSheetId('/etc/passwd'), false);

    const workspace = createTempStateDir('ledgerops-path-');
    try {
      const sheetsDir = path.join(workspace.dir, 'sheets');
      const okPath = resolveSheetFilePath(sheetsDir, 'sales');
      assert.equal(okPath.startsWith(path.resolve(sheetsDir) + path.sep), true);
      assert.throws(() => resolveSheetFilePath(sheetsDir, '../escape'), StorageValidationError);
      assert.throws(() => resolveSheetFilePath(sheetsDir, 'a/b'), StorageValidationError);
    } finally {
      workspace.cleanup();
    }
  });

  it('performs atomic writes without leftover temp files and surfaces write errors', async () => {
    const workspace = createTempStateDir('ledgerops-atomic-');
    try {
      const target = path.join(workspace.dir, 'sheets', 'sales.json');
      await writeFileAtomicAsync(target, '{"ok":true}');
      assert.equal(await fsp.readFile(target, 'utf8'), '{"ok":true}');
      const files = await fsp.readdir(path.dirname(target));
      assert.deepEqual(files, ['sales.json']);

      // Writing over a directory must throw rather than silently swallowing errors
      const dirAsTarget = path.join(workspace.dir, 'dir-target');
      await fsp.mkdir(dirAsTarget, { recursive: true });
      await assert.rejects(() => writeFileAtomicAsync(dirAsTarget, '{"bad":true}'));
      const parentEntries = await fsp.readdir(workspace.dir);
      assert.equal(
        parentEntries.some((name) => name.endsWith('.tmp')),
        false,
        'Temp file must be cleaned up after a failed atomic write'
      );
    } finally {
      workspace.cleanup();
    }
  });

  it('serializes concurrent delta commits and enforces optimistic version locking (409)', async () => {
    const workspace = createTempStateDir('ledgerops-commit-');
    try {
      const engine = createStorageEngine(workspace.dir);
      const initial: PipelineSheet = {
        id: 'sales',
        name: 'Sales',
        description: 'Deal sheet',
        version: 1,
        columns: [
          { id: 'name', label: 'Name', type: 'text' },
          { id: 'amount', label: 'Amount', type: 'currency' },
        ],
        rows: [
          { id: 'r1', cells: { name: 'Alpha', amount: '100' } },
          { id: 'r2', cells: { name: 'Beta', amount: '200' } },
        ],
      };

      await engine.writeSheetAtomic(initial);

      // Valid commit v1 -> v2
      const committed = await engine.commitSheetOperations(initial, 1, [
        {
          type: 'setCells',
          changes: [{ rowId: 'r1', colId: 'amount', before: '100', after: '500' }],
        },
        {
          type: 'setRowTags',
          rowId: 'r1',
          before: [],
          after: [{ id: 't1', label: 'Priority', color: '#ef4444' }],
        },
      ]);
      assert.equal(committed.version, 2);
      assert.ok(committed.updatedAt);
      assert.equal(committed.rows[0].cells.amount, '500');
      assert.equal(committed.rows[0].tags?.[0].label, 'Priority');

      // Verify persisted on disk
      const diskSheet = await engine.readSheet('sales');
      assert.ok(diskSheet);
      assert.equal(diskSheet.version, 2);
      assert.equal(diskSheet.rows[0].cells.amount, '500');

      // Stale commit using baseVersion=1 must reject with 409 StorageConflictError
      await assert.rejects(
        () =>
          engine.commitSheetOperations(initial, 1, [
            {
              type: 'setCells',
              changes: [{ rowId: 'r1', colId: 'amount', before: '100', after: '999' }],
            },
          ]),
        (err: unknown) => {
          assert.ok(err instanceof StorageConflictError);
          assert.equal(err.statusCode, 409);
          assert.equal(err.expectedVersion, 1);
          assert.equal(err.currentVersion, 2);
          return true;
        }
      );

      // Ensure failed conflict did not overwrite v2 on disk
      const untouched = await engine.readSheet('sales');
      assert.equal(untouched?.version, 2);
      assert.equal(untouched?.rows[0].cells.amount, '500');
    } finally {
      workspace.cleanup();
    }
  });

  it('migrates an isolated deterministic 12-sheet schemaVersion 4 fixture to v5 with verified backup, read-back, and rollback', async () => {
    const prodExists = fs.existsSync(PRODUCTION_STATE_FILE);
    const prodHashBefore = prodExists ? hashFileSha256(PRODUCTION_STATE_FILE) : null;
    const workspace = createTempStateDir('ledgerops-migrate-');
    try {
      const { sourceHash } = writeDeterministicV4FixtureToTemp(workspace);
      const originalV4 = readJsonFile<RawV4State>(workspace.stateFile);
      assert.equal(originalV4.schemaVersion, SCHEMA_VERSION_V4);
      assert.equal(Object.keys(originalV4.pipelineSheets).length, 12);

      const engine = createStorageEngine(workspace.dir);
      const result = await engine.migrateStateV4ToV5();

      assert.equal(result.migrated, true);
      assert.equal(result.sheetCount, 12);
      assert.equal(result.reports.length, 12);
      assert.equal(result.backupSha256, sourceHash);
      assert.ok(result.backupPath && fs.existsSync(result.backupPath));
      assert.equal(hashFileSha256(result.backupPath), sourceHash);

      // Verify main file is schemaVersion 5 with metadata index and no embedded rows
      const v5State = readJsonFile<RawV5State>(workspace.stateFile);
      assert.equal(v5State.schemaVersion, SCHEMA_VERSION_V5);
      assert.equal(v5State.pipelineSheets, undefined);
      assert.equal(Object.keys(v5State.pipelineMeta).length, 12);

      // Read back every single sheet from disk and verify exact lossless equality
      for (const [sheetId, originalSheet] of Object.entries(originalV4.pipelineSheets)) {
        const diskSheet = await engine.readSheet(sheetId);
        assert.ok(diskSheet, `Migrated sheet file missing for "${sheetId}"`);
        verifySheetEquality(originalSheet, diskSheet, { ignoreVersion: true });
      }

      // Idempotent second call
      const second = await engine.migrateStateV4ToV5();
      assert.equal(second.migrated, false);
      assert.equal(second.alreadyV5, true);

      // Explicit rollback must restore exact byte-for-byte v4 file
      const rollback = await engine.rollbackV5ToV4(result.backupPath);
      assert.equal(rollback.restoredSha256, sourceHash);
      assert.equal(rollback.sheetCount, 12);
      assert.equal(hashFileSha256(workspace.stateFile), sourceHash);
    } finally {
      workspace.cleanup();
    }

    if (prodExists && prodHashBefore) {
      assert.equal(hashFileSha256(PRODUCTION_STATE_FILE), prodHashBefore);
    }
  });

  it('automatically rolls back and cleans up partial files if migration fails mid-way', async () => {
    const prodExists = fs.existsSync(PRODUCTION_STATE_FILE);
    const prodHashBefore = prodExists ? hashFileSha256(PRODUCTION_STATE_FILE) : null;
    const workspace = createTempStateDir('ledgerops-migrate-fail-');
    try {
      const { sourceHash } = writeDeterministicV4FixtureToTemp(workspace);
      const engine = createStorageEngine(workspace.dir);

      await assert.rejects(
        () => engine.migrateStateV4ToV5({ injectFailureAfterSheet: 5 }),
        /Injected migration failure/
      );

      // Main file must remain byte-for-byte identical schemaVersion 4
      assert.equal(hashFileSha256(workspace.stateFile), sourceHash);
      const afterFail = readJsonFile<RawV4State>(workspace.stateFile);
      assert.equal(afterFail.schemaVersion, SCHEMA_VERSION_V4);
      assert.equal(Object.keys(afterFail.pipelineSheets).length, 12);

      // No partial sheet files left behind
      const sheetsExists = fs.existsSync(engine.sheetsDir);
      if (sheetsExists) {
        assert.deepEqual(fs.readdirSync(engine.sheetsDir), []);
      }
    } finally {
      workspace.cleanup();
    }

    if (prodExists && prodHashBefore) {
      assert.equal(hashFileSha256(PRODUCTION_STATE_FILE), prodHashBefore);
    }
  });

  it('preserves rich tags, comments, wrapping, and column metadata across v4->v5 migration', async () => {
    const workspace = createTempStateDir('ledgerops-rich-migrate-');
    try {
      const richSheet: PipelineSheet = {
        id: 'rich',
        name: 'Rich Sheet',
        description: 'Rich metadata preservation test',
        color: '#2563eb',
        icon: 'briefcase',
        tag: 'Finance',
        pinned: true,
        tags: [{ id: 't-sheet', label: 'Q4', color: '#16a34a' }],
        columns: [
          { id: 'name', label: 'Name', type: 'text', width: 220, frozen: true, align: 'left' },
          { id: 'amt', label: 'Amount', type: 'currency', width: 150, permission: 'readonly' },
        ],
        rows: [
          {
            id: 'r1',
            cells: { name: 'Northwind', amt: '$50,000' },
            tags: [{ id: 't-row', label: 'VIP', color: '#ef4444' }],
            comments: {
              amt: [
                {
                  id: 'c1',
                  text: 'Verified by finance',
                  author: 'Daniel Brooks',
                  createdAt: '2026-12-19 10:00',
                },
              ],
            },
            wrapping: { name: 'wrap' },
          },
        ],
      };

      await writeFileAtomicAsync(
        workspace.stateFile,
        JSON.stringify({
          schemaVersion: SCHEMA_VERSION_V4,
          pipelineOrder: ['rich'],
          pipelineSheets: { rich: richSheet },
          accounts: [],
          scripts: [],
        })
      );

      const engine = createStorageEngine(workspace.dir);
      const res = await engine.migrateStateV4ToV5();
      assert.equal(res.reports[0].tagCount, 2);
      assert.equal(res.reports[0].commentCount, 1);
      assert.equal(res.reports[0].wrappingCount, 1);

      const readBack = await engine.readSheet('rich');
      assert.ok(readBack);
      verifySheetEquality(richSheet, readBack, { ignoreVersion: true });
    } finally {
      workspace.cleanup();
    }
  });

  it('tracks dirty state, undo/redo cancellation, compaction, and in-flight saves accurately', () => {
    let tracker = createDirtyTracker('sales', 3, '2026-12-19T10:00:00.000Z');
    assert.equal(isTrackerDirty(tracker), false);

    // Edit 1 (historyId=1)
    tracker = recordDirtyOp(
      tracker,
      { type: 'setCells', changes: [{ rowId: 'r1', colId: 'name', before: 'A', after: 'B' }] },
      'Edited cell',
      1
    );
    assert.equal(isTrackerDirty(tracker), true);
    assert.equal(getPendingOpCount(tracker), 1);

    // Undo Edit 1 -> cancels cleanly back to saved state!
    tracker = recordDirtyUndo(
      tracker,
      1,
      { type: 'setCells', changes: [{ rowId: 'r1', colId: 'name', before: 'A', after: 'B' }] },
      'Edited cell'
    );
    assert.equal(isTrackerDirty(tracker), false);
    assert.equal(getPendingOpCount(tracker), 0);

    // Undo past saved state (historyId=10 from before save) -> dirty with inverse
    const preSaveOp = {
      type: 'setCells' as const,
      changes: [{ rowId: 'r2', colId: 'name', before: 'Old', after: 'Saved' }],
    };
    tracker = recordDirtyUndo(tracker, 10, preSaveOp, 'Earlier edit');
    assert.equal(isTrackerDirty(tracker), true);
    // Redo cancels inverse cleanly back to saved state!
    tracker = recordDirtyRedo(tracker, 10, preSaveOp, 'Earlier edit');
    assert.equal(isTrackerDirty(tracker), false);

    // Two consecutive edits to the same cell compact into one delta
    tracker = recordDirtyOp(
      tracker,
      { type: 'setCells', changes: [{ rowId: 'r1', colId: 'name', before: 'A', after: 'B' }] },
      'Edit 1',
      2
    );
    tracker = recordDirtyOp(
      tracker,
      { type: 'setCells', changes: [{ rowId: 'r1', colId: 'name', before: 'B', after: 'C' }] },
      'Edit 2',
      3
    );
    const payload = buildCommitPayload(tracker);
    assert.equal(payload.baseVersion, 3);
    assert.equal(payload.operations.length, 1);
    assert.deepEqual(payload.operations[0], {
      type: 'setCells',
      changes: [{ rowId: 'r1', colId: 'name', before: 'A', after: 'C' }],
    });

    // No-op round-trip compacts to empty
    const compactedNoop = compactPendingOperations([
      { type: 'setCells', changes: [{ rowId: 'r1', colId: 'name', before: 'A', after: 'B' }] },
      { type: 'setCells', changes: [{ rowId: 'r1', colId: 'name', before: 'B', after: 'A' }] },
    ]);
    assert.equal(compactedNoop.length, 0);

    // In-flight edit made during Save stays queued after markSaveSucceeded
    const committedCount = getPendingOpCount(tracker); // 2
    tracker = markSaving(tracker);
    tracker = recordDirtyOp(
      tracker,
      { type: 'setCells', changes: [{ rowId: 'r2', colId: 'name', before: 'X', after: 'Y' }] },
      'Edit while saving',
      4
    );
    tracker = markSaveSucceeded(tracker, committedCount, 4, '2026-12-19T10:05:00.000Z');
    assert.equal(tracker.baseVersion, 4);
    assert.equal(tracker.saving, false);
    assert.equal(isTrackerDirty(tracker), true);
    assert.equal(getPendingOpCount(tracker), 1);

    // Error / conflict retains pending edits
    tracker = markSaveFailed(tracker, 'Version mismatch', true);
    assert.equal(tracker.conflict, true);
    assert.equal(tracker.saveError, 'Version mismatch');
    assert.equal(isTrackerDirty(tracker), true);
  });
});
