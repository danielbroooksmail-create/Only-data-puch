import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PipelineColumn, PipelineRow, PipelineSheet } from '../../src/types/management.ts';

export const PRODUCTION_STATE_FILE = path.resolve(
  process.cwd(),
  '.data',
  'console-state.json'
);

export interface TempStateWorkspace {
  dir: string;
  stateFile: string;
  cleanup: () => void;
}

export function createTempStateDir(prefix = 'ledgerops-test-'): TempStateWorkspace {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const stateFile = path.join(dir, 'console-state.json');

  const cleanup = () => {
    const resolvedDir = path.resolve(dir);
    const resolvedTmp = path.resolve(os.tmpdir()) + path.sep;
    if (!resolvedDir.startsWith(resolvedTmp)) {
      throw new Error(`Refusing to delete directory outside tmpdir: ${resolvedDir}`);
    }
    fs.rmSync(resolvedDir, { recursive: true, force: true });
  };

  return { dir, stateFile, cleanup };
}

export function hashFileSha256(filePath: string): string {
  const data = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function copyStateFixtureToTemp(
  workspace: TempStateWorkspace,
  sourceFile = PRODUCTION_STATE_FILE
): { sourceHash: string; raw: string } {
  const raw = fs.readFileSync(sourceFile, 'utf-8');
  const sourceHash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  fs.writeFileSync(workspace.stateFile, raw, 'utf-8');
  return { sourceHash, raw };
}

export function readJsonFile<T>(filePath: string): T {
  const raw = fs.readFileSync(filePath, 'utf-8');
  return JSON.parse(raw) as T;
}

export function createSyntheticPipelineSheet(
  rowCount: number,
  options?: { id?: string; name?: string; extraColumns?: number }
): PipelineSheet {
  const id = options?.id ?? 'synthetic-test-sheet';
  const name = options?.name ?? 'Synthetic Pipeline';
  const columns: PipelineColumn[] = [
    { id: 'name', label: 'Name', type: 'text' },
    {
      id: 'stage',
      label: 'Stage',
      type: 'stage',
      options: ['Qualification', 'Proposal', 'Negotiation', 'Closed Won', 'At Risk'],
    },
    { id: 'dealSize', label: 'Deal Size', type: 'currency' },
  ];

  const extraColumns = Math.max(0, options?.extraColumns ?? 0);
  for (let c = 0; c < extraColumns; c += 1) {
    columns.push({ id: `col_${c + 1}`, label: `Column ${c + 1}`, type: 'text' });
  }

  const rows: PipelineRow[] = new Array(rowCount);
  for (let i = 0; i < rowCount; i += 1) {
    const cells: Record<string, string> = {
      name: `Record ${i + 1}`,
      stage: columns[1].options![i % columns[1].options!.length],
      dealSize: String(((i % 100) + 1) * 1000),
    };
    for (let c = 0; c < extraColumns; c += 1) {
      cells[`col_${c + 1}`] = `Value ${i + 1}-${c + 1}`;
    }
    rows[i] = { id: `syn_row_${i + 1}`, cells };
  }

  return {
    id,
    name,
    description: 'Synthetic pipeline fixture for isolated automated tests.',
    columns,
    rows,
  };
}

export const DETERMINISTIC_V4_FIXTURE_SHEET_IDS = [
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
] as const;

export interface DeterministicV4StateFixture {
  schemaVersion: 4;
  pipelineOrder: string[];
  pipelineSheets: Record<string, PipelineSheet>;
}

/**
 * Builds a deterministic, isolated schemaVersion 4 state fixture with 12 sheets
 * (the 10 default seeded pipelines plus 2 custom lead pipelines) so tests are
 * 100% repeatable in clean environments without depending on developer `.data/`.
 */
export function createDeterministicV4StateFixture(): DeterministicV4StateFixture {
  const pipelineSheets: Record<string, PipelineSheet> = {};
  const pipelineOrder: string[] = [...DETERMINISTIC_V4_FIXTURE_SHEET_IDS];

  for (let i = 0; i < pipelineOrder.length; i += 1) {
    const id = pipelineOrder[i];
    const isCustomLead = id.startsWith('lead_');
    const rowCount = isCustomLead ? 4 : 6;
    const sheet = createSyntheticPipelineSheet(rowCount, {
      id,
      name: isCustomLead
        ? `Custom Lead Pipeline ${i - 9}`
        : id
            .split('-')
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
            .join(' '),
      extraColumns: i % 2 === 0 ? 1 : 0,
    });
    sheet.version = 1;
    sheet.pinned = id === 'sales' || id === 'projects';
    sheet.tags = isCustomLead
      ? [
          { id: `${id}_tag_custom`, label: 'Custom', color: '#2563eb' },
          { id: `${id}_tag_lead`, label: 'Lead Gen', color: '#0f766e' },
        ]
      : [{ id: `${id}_tag_default`, label: 'Default', color: '#475569' }];
    pipelineSheets[id] = sheet;
  }

  return {
    schemaVersion: 4,
    pipelineOrder,
    pipelineSheets,
  };
}

export function writeDeterministicV4FixtureToTemp(
  workspace: TempStateWorkspace
): { sourceHash: string; raw: string; fixture: DeterministicV4StateFixture } {
  const fixture = createDeterministicV4StateFixture();
  const raw = JSON.stringify(fixture, null, 2);
  const sourceHash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  fs.writeFileSync(workspace.stateFile, raw, 'utf-8');
  return { sourceHash, raw, fixture };
}
