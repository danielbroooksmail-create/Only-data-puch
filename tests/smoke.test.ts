import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { PipelineSheet } from '../src/types/management.ts';
import {
  createSyntheticPipelineSheet,
  createTempStateDir,
  hashFileSha256,
  PRODUCTION_STATE_FILE,
  readJsonFile,
  writeDeterministicV4FixtureToTemp,
} from './helpers/tempState.ts';

interface ConsoleStateFixture {
  schemaVersion: number;
  pipelineOrder: string[];
  pipelineSheets: Record<string, PipelineSheet>;
}

describe('Automated test infrastructure', () => {
  it('creates an isolated temporary workspace outside .data and cleans it up', () => {
    const workspace = createTempStateDir();
    const repoDataDir = path.resolve(process.cwd(), '.data');

    assert.equal(fs.existsSync(workspace.dir), true);
    assert.equal(
      path.resolve(workspace.dir).startsWith(repoDataDir + path.sep),
      false,
      'Temp workspace must never reside inside repository .data directory'
    );

    workspace.cleanup();
    assert.equal(fs.existsSync(workspace.dir), false);
  });

  it('uses an isolated deterministic schemaVersion 4 fixture and verifies all 12 pipeline sheets without modifying production data', () => {
    const prodExists = fs.existsSync(PRODUCTION_STATE_FILE);
    const beforeHash = prodExists ? hashFileSha256(PRODUCTION_STATE_FILE) : null;
    const workspace = createTempStateDir();

    try {
      const { sourceHash } = writeDeterministicV4FixtureToTemp(workspace);
      assert.equal(hashFileSha256(workspace.stateFile), sourceHash);

      const snapshot = readJsonFile<ConsoleStateFixture>(workspace.stateFile);
      assert.equal(snapshot.schemaVersion, 4);

      const sheetIds = Object.keys(snapshot.pipelineSheets);
      assert.equal(sheetIds.length, 12);
      assert.equal(snapshot.pipelineOrder.length, 12);

      const expectedIds = [
        'sales',
        'projects',
        'partnerships',
        'candidates',
        'job-applications',
        'investors',
        'fundraising',
        'orders',
        'real-estate',
        'support-tickets',
        'lead_mxqe4saz',
        'lead_mxqedrom',
      ];
      for (const expectedId of expectedIds) {
        const sheet = snapshot.pipelineSheets[expectedId];
        assert.ok(sheet, `Missing expected pipeline sheet "${expectedId}"`);
        assert.ok(sheet.name.trim().length > 0, `Sheet "${expectedId}" must have a name`);
        assert.ok(sheet.columns.length > 0, `Sheet "${expectedId}" must have columns`);
        assert.ok(Array.isArray(sheet.rows), `Sheet "${expectedId}" must have a rows array`);
      }

      // Confirm pinned status on default favorites
      assert.equal(snapshot.pipelineSheets.sales.pinned, true);
      assert.equal(snapshot.pipelineSheets.projects.pinned, true);

      // Mutate temp copy only to prove isolation
      snapshot.pipelineSheets.sales.rows.push({
        id: 'isolated_test_row',
        cells: { name: 'Isolated Test Row' },
      });
      fs.writeFileSync(workspace.stateFile, JSON.stringify(snapshot), 'utf-8');

      const mutatedCopy = readJsonFile<ConsoleStateFixture>(workspace.stateFile);
      assert.equal(
        mutatedCopy.pipelineSheets.sales.rows.some((r) => r.id === 'isolated_test_row'),
        true
      );
    } finally {
      workspace.cleanup();
    }

    if (prodExists && beforeHash) {
      const afterHash = hashFileSha256(PRODUCTION_STATE_FILE);
      assert.equal(afterHash, beforeHash, 'Production state file must remain untouched');
    }
  });

  it('builds synthetic pipeline sheets for future scale and unit tests', () => {
    const sheet = createSyntheticPipelineSheet(50, { extraColumns: 2 });
    assert.equal(sheet.columns.length, 5);
    assert.equal(sheet.rows.length, 50);
    assert.equal(sheet.rows[0].id, 'syn_row_1');
    assert.equal(sheet.rows[49].cells.col_2, 'Value 50-2');
  });
});
