import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {
  CellComment,
  CellWrapMode,
  LeadTag,
  PipelineColumn,
  PipelineRow,
  PipelineSheet,
} from '../src/types/management.ts';
import {
  applyOperationToSheet,
  type SheetOperation,
} from '../src/pipeline/history.ts';

export const SCHEMA_VERSION_V4 = 4;
export const SCHEMA_VERSION_V5 = 5;

const SAFE_SHEET_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export class StorageValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'StorageValidationError';
    this.statusCode = statusCode;
  }
}

export class StorageConflictError extends Error {
  readonly statusCode = 409;
  readonly currentVersion: number;
  readonly expectedVersion: number;

  constructor(sheetId: string, expectedVersion: number, currentVersion: number) {
    super(
      `Conflict saving "${sheetId}": your base version is v${expectedVersion}, but the latest saved version is v${currentVersion}. Reload to get the latest version or review your changes.`
    );
    this.name = 'StorageConflictError';
    this.expectedVersion = expectedVersion;
    this.currentVersion = currentVersion;
  }
}

export interface SheetMetadataIndexEntry {
  id: string;
  name: string;
  description: string;
  color?: string;
  icon?: string;
  tag?: string;
  tags?: LeadTag[];
  pinned?: boolean;
  version: number;
  updatedAt: string;
  rowCount: number;
  columnCount: number;
}

export interface MigrationVerificationReport {
  sheetId: string;
  rowCount: number;
  columnCount: number;
  tagCount: number;
  commentCount: number;
  wrappingCount: number;
  verified: boolean;
}

export interface MigrationResult {
  migrated: boolean;
  alreadyV5?: boolean;
  backupPath?: string;
  backupSha256?: string;
  sheetCount: number;
  reports: MigrationVerificationReport[];
}

export function isValidSheetId(sheetId: string): boolean {
  if (typeof sheetId !== 'string') return false;
  if (!SAFE_SHEET_ID_RE.test(sheetId)) return false;
  if (sheetId.includes('..') || sheetId.includes('/') || sheetId.includes('\\')) {
    return false;
  }
  return true;
}

/**
 * Resolves a per-sheet JSON path strictly inside sheetsDir with a trailing path.sep check.
 */
export function resolveSheetFilePath(sheetsDir: string, sheetId: string): string {
  if (!isValidSheetId(sheetId)) {
    throw new StorageValidationError(`Invalid pipeline sheet ID: "${sheetId}".`, 400);
  }
  const baseDir = path.resolve(sheetsDir);
  const resolved = path.resolve(baseDir, `${sheetId}.json`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new StorageValidationError(`Blocked unsafe sheet path for ID: "${sheetId}".`, 400);
  }
  return resolved;
}

export function resolveBackupFilePath(backupsDir: string, filename: string): string {
  const clean = path.basename(filename);
  if (!clean || clean !== filename || clean.includes('..')) {
    throw new StorageValidationError(`Invalid backup filename: "${filename}".`, 400);
  }
  const baseDir = path.resolve(backupsDir);
  const resolved = path.resolve(baseDir, clean);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new StorageValidationError(`Blocked unsafe backup path: "${filename}".`, 400);
  }
  return resolved;
}

export async function hashFileSha256Async(filePath: string): Promise<string> {
  const buf = await fsp.readFile(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Writes content atomically via sibling temp file -> fsync -> rename.
 * Always cleans up the temp file on failure and rethrows the original error.
 */
export async function writeFileAtomicAsync(
  targetPath: string,
  content: string
): Promise<void> {
  const dir = path.dirname(targetPath);
  await fsp.mkdir(dir, { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let handle: fsp.FileHandle | null = null;
  try {
    handle = await fsp.open(tempPath, 'w', 0o600);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await fsp.rename(tempPath, targetPath);
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => undefined);
    }
    await fsp.unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

/**
 * Synchronous atomic write helper for rare startup/legacy synchronous callers.
 * Cleans up temp file on error and always rethrows.
 */
export function writeFileAtomicSync(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tempPath, 'w', 0o600);
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tempPath, targetPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error while surfacing write error
      }
    }
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup error while surfacing write error
    }
    throw err;
  }
}

/**
 * Serializes async write operations per resource key so concurrent updates never race.
 */
export class SerializedWriteQueue {
  private readonly chains = new Map<string, Promise<unknown>>();

  enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(task);
    this.chains.set(key, run);
    run.finally(() => {
      if (this.chains.get(key) === run) {
        this.chains.delete(key);
      }
    }).catch(() => undefined);
    return run;
  }
}

function normalizeTags(tags?: LeadTag[]): LeadTag[] {
  return Array.isArray(tags) ? tags : [];
}

function countRowComments(row: PipelineRow): number {
  if (!row.comments) return 0;
  let total = 0;
  for (const list of Object.values(row.comments)) {
    total += Array.isArray(list) ? list.length : 0;
  }
  return total;
}

function countRowWrapping(row: PipelineRow): number {
  if (!row.wrapping) return 0;
  return Object.keys(row.wrapping).length;
}

function assertEqualJsonValue(
  label: string,
  expected: unknown,
  actual: unknown
): void {
  const eJson = JSON.stringify(expected);
  const aJson = JSON.stringify(actual);
  if (eJson !== aJson) {
    throw new Error(`Verification mismatch at ${label}.`);
  }
}

/**
 * Verifies deep lossless equality of a pipeline sheet (columns, rows, cells, tags, comments, wrapping, metadata).
 */
export function verifySheetEquality(
  expected: PipelineSheet,
  actual: PipelineSheet,
  options?: { ignoreVersion?: boolean }
): MigrationVerificationReport {
  if (expected.id !== actual.id) {
    throw new Error(`Sheet ID mismatch: expected "${expected.id}", got "${actual.id}".`);
  }
  if (expected.name !== actual.name) {
    throw new Error(`Sheet "${expected.id}" name mismatch.`);
  }
  if (expected.description !== actual.description) {
    throw new Error(`Sheet "${expected.id}" description mismatch.`);
  }
  if (expected.color !== actual.color) {
    throw new Error(`Sheet "${expected.id}" color mismatch.`);
  }
  if (expected.icon !== actual.icon) {
    throw new Error(`Sheet "${expected.id}" icon mismatch.`);
  }
  if (expected.tag !== actual.tag) {
    throw new Error(`Sheet "${expected.id}" tag mismatch.`);
  }
  if (Boolean(expected.pinned) !== Boolean(actual.pinned)) {
    throw new Error(`Sheet "${expected.id}" pinned flag mismatch.`);
  }
  if (!options?.ignoreVersion && expected.version !== undefined && expected.version !== actual.version) {
    throw new Error(
      `Sheet "${expected.id}" version mismatch: expected ${expected.version}, got ${actual.version}.`
    );
  }
  assertEqualJsonValue(
    `sheet(${expected.id}).tags`,
    normalizeTags(expected.tags),
    normalizeTags(actual.tags)
  );
  assertEqualJsonValue(
    `sheet(${expected.id}).columns`,
    expected.columns,
    actual.columns
  );

  if (expected.rows.length !== actual.rows.length) {
    throw new Error(
      `Sheet "${expected.id}" row count mismatch: expected ${expected.rows.length}, got ${actual.rows.length}.`
    );
  }

  let tagCount = normalizeTags(expected.tags).length;
  let commentCount = 0;
  let wrappingCount = 0;

  for (let i = 0; i < expected.rows.length; i += 1) {
    const eRow = expected.rows[i];
    const aRow = actual.rows[i];
    if (eRow.id !== aRow.id) {
      throw new Error(
        `Sheet "${expected.id}" row[${i}] ID mismatch: expected "${eRow.id}", got "${aRow.id}".`
      );
    }
    assertEqualJsonValue(`sheet(${expected.id}).rows[${i}].cells`, eRow.cells, aRow.cells);
    assertEqualJsonValue(
      `sheet(${expected.id}).rows[${i}].tags`,
      normalizeTags(eRow.tags),
      normalizeTags(aRow.tags)
    );
    assertEqualJsonValue(
      `sheet(${expected.id}).rows[${i}].comments`,
      eRow.comments ?? {},
      aRow.comments ?? {}
    );
    assertEqualJsonValue(
      `sheet(${expected.id}).rows[${i}].wrapping`,
      eRow.wrapping ?? {},
      aRow.wrapping ?? {}
    );
    tagCount += normalizeTags(eRow.tags).length;
    commentCount += countRowComments(eRow);
    wrappingCount += countRowWrapping(eRow);
  }

  return {
    sheetId: expected.id,
    rowCount: expected.rows.length,
    columnCount: expected.columns.length,
    tagCount,
    commentCount,
    wrappingCount,
    verified: true,
  };
}

export function buildSheetMetaEntry(sheet: PipelineSheet): SheetMetadataIndexEntry {
  return {
    id: sheet.id,
    name: sheet.name,
    description: sheet.description,
    ...(sheet.color ? { color: sheet.color } : {}),
    ...(sheet.icon ? { icon: sheet.icon } : {}),
    ...(sheet.tag ? { tag: sheet.tag } : {}),
    ...(sheet.tags?.length ? { tags: sheet.tags } : {}),
    ...(typeof sheet.pinned === 'boolean' ? { pinned: sheet.pinned } : {}),
    version: typeof sheet.version === 'number' && Number.isInteger(sheet.version) ? sheet.version : 1,
    updatedAt: sheet.updatedAt ?? new Date().toISOString(),
    rowCount: sheet.rows.length,
    columnCount: sheet.columns.length,
  };
}

const VALID_COLUMN_TYPES = new Set<PipelineColumn['type']>([
  'text',
  'longText',
  'number',
  'currency',
  'percentage',
  'date',
  'datetime',
  'select',
  'checkbox',
  'email',
  'phone',
  'url',
  // Legacy types preserved for backward compatibility with existing persisted sheets.
  'stage',
  'contact',
  'tag',
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Validates incoming commit operations before applying them to a sheet.
 */
export function validateSheetOperations(ops: unknown): SheetOperation[] {
  if (!Array.isArray(ops)) {
    throw new StorageValidationError('Operations payload must be an array.', 400);
  }
  const allowed = new Set<SheetOperation['type']>([
    'setCells',
    'insertRows',
    'deleteRows',
    'moveRow',
    'reorderRows',
    'setRowTags',
    'setCellComments',
    'setCellWrapping',
    'insertColumn',
    'updateColumn',
    'deleteColumn',
    'moveColumn',
    'reorderColumns',
    'batch',
  ]);
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (!isPlainObject(op) || typeof op.type !== 'string' || !allowed.has(op.type as SheetOperation['type'])) {
      throw new StorageValidationError(`Invalid operation at index ${i}.`, 400);
    }
    if (op.type === 'batch') {
      validateSheetOperations(op.ops);
    }
    if (op.type === 'setCells') {
      if (!Array.isArray(op.changes)) {
        throw new StorageValidationError('setCells operation requires a changes array.', 400);
      }
      for (const c of op.changes) {
        if (
          !isPlainObject(c) ||
          typeof c.rowId !== 'string' ||
          typeof c.colId !== 'string' ||
          typeof c.after !== 'string'
        ) {
          throw new StorageValidationError('Invalid cell delta entry in setCells.', 400);
        }
      }
    }
    if (op.type === 'insertColumn' && isPlainObject(op.column)) {
      if (typeof op.column.id !== 'string' || !op.column.id.trim()) {
        throw new StorageValidationError('insertColumn requires a non-empty column id.', 400);
      }
      if (typeof op.column.type === 'string' && !VALID_COLUMN_TYPES.has(op.column.type as PipelineColumn['type'])) {
        throw new StorageValidationError(`Unsupported column type "${op.column.type}".`, 400);
      }
    }
    if (op.type === 'setCellWrapping' && Array.isArray(op.changes)) {
      for (const c of op.changes) {
        if (
          !isPlainObject(c) ||
          typeof c.rowId !== 'string' ||
          typeof c.colId !== 'string' ||
          (c.after !== undefined && c.after !== 'overflow' && c.after !== 'wrap' && c.after !== 'clip')
        ) {
          throw new StorageValidationError('Invalid wrapping delta entry.', 400);
        }
      }
    }
  }
  return ops as SheetOperation[];
}

export interface StorageEngine {
  readonly dataDir: string;
  readonly stateFile: string;
  readonly sheetsDir: string;
  readonly backupsDir: string;
  readSheet(sheetId: string): Promise<PipelineSheet | null>;
  writeSheetAtomic(sheet: PipelineSheet): Promise<PipelineSheet>;
  deleteSheetFile(sheetId: string): Promise<void>;
  writeMainStateAtomic(state: Record<string, unknown>): Promise<void>;
  commitSheetOperations(
    currentSheet: PipelineSheet,
    baseVersion: number,
    operations: SheetOperation[],
    options?: { updateLegacyState?: (nextSheet: PipelineSheet) => void }
  ): Promise<PipelineSheet>;
  loadSheetOverlays(sheetIds: readonly string[]): Promise<Map<string, PipelineSheet>>;
  migrateStateV4ToV5(options?: {
    injectFailureAfterSheet?: number;
  }): Promise<MigrationResult>;
  rollbackV5ToV4(backupPath: string): Promise<{ restoredSha256: string; sheetCount: number }>;
}

export function createStorageEngine(dataDir: string): StorageEngine {
  const resolvedDataDir = path.resolve(dataDir);
  const stateFile = path.join(resolvedDataDir, 'console-state.json');
  const sheetsDir = path.join(resolvedDataDir, 'sheets');
  const backupsDir = path.join(resolvedDataDir, 'backups');
  const writeQueue = new SerializedWriteQueue();

  async function readSheet(sheetId: string): Promise<PipelineSheet | null> {
    const filePath = resolveSheetFilePath(sheetsDir, sheetId);
    try {
      const raw = await fsp.readFile(filePath, 'utf8');
      return JSON.parse(raw) as PipelineSheet;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async function writeSheetAtomic(sheet: PipelineSheet): Promise<PipelineSheet> {
    const filePath = resolveSheetFilePath(sheetsDir, sheet.id);
    const normalized: PipelineSheet = {
      ...sheet,
      version:
        typeof sheet.version === 'number' && Number.isInteger(sheet.version) && sheet.version >= 1
          ? sheet.version
          : 1,
      updatedAt: sheet.updatedAt ?? new Date().toISOString(),
    };
    return writeQueue.enqueue(`sheet:${sheet.id}`, async () => {
      await writeFileAtomicAsync(filePath, JSON.stringify(normalized, null, 2));
      return normalized;
    });
  }

  async function deleteSheetFile(sheetId: string): Promise<void> {
    const filePath = resolveSheetFilePath(sheetsDir, sheetId);
    return writeQueue.enqueue(`sheet:${sheetId}`, async () => {
      try {
        await fsp.unlink(filePath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw err;
        }
      }
    });
  }

  async function writeMainStateAtomic(state: Record<string, unknown>): Promise<void> {
    return writeQueue.enqueue('main-state', async () => {
      await writeFileAtomicAsync(stateFile, JSON.stringify(state, null, 2));
    });
  }

  async function commitSheetOperations(
    currentSheet: PipelineSheet,
    baseVersion: number,
    operations: SheetOperation[],
    options?: { updateLegacyState?: (nextSheet: PipelineSheet) => void }
  ): Promise<PipelineSheet> {
    const validatedOps = validateSheetOperations(operations);
    const filePath = resolveSheetFilePath(sheetsDir, currentSheet.id);

    return writeQueue.enqueue(`sheet:${currentSheet.id}`, async () => {
      // Read latest disk version if a per-sheet file exists, so version conflicts are always caught.
      let authoritative = currentSheet;
      try {
        const diskRaw = await fsp.readFile(filePath, 'utf8');
        authoritative = JSON.parse(diskRaw) as PipelineSheet;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw err;
        }
      }

      const currentVersion =
        typeof authoritative.version === 'number' &&
        Number.isInteger(authoritative.version) &&
        authoritative.version >= 1
          ? authoritative.version
          : 1;

      if (baseVersion !== currentVersion) {
        throw new StorageConflictError(authoritative.id, baseVersion, currentVersion);
      }

      let nextSheet: PipelineSheet = authoritative;
      for (let i = 0; i < validatedOps.length; i += 1) {
        nextSheet = applyOperationToSheet(nextSheet, validatedOps[i]);
      }

      // Normalize empty optional properties and bump optimistic version atomically.
      const stamped: PipelineSheet = {
        ...nextSheet,
        version: currentVersion + 1,
        updatedAt: new Date().toISOString(),
        rows: nextSheet.rows.map((r) => {
          const cleanRow: PipelineRow = {
            id: r.id,
            cells: r.cells,
          };
          if (r.tags && r.tags.length > 0) cleanRow.tags = r.tags;
          if (r.comments && Object.keys(r.comments).length > 0) {
            const cleanedComments: Record<string, CellComment[]> = {};
            for (const [k, list] of Object.entries(r.comments)) {
              if (Array.isArray(list) && list.length > 0) cleanedComments[k] = list;
            }
            if (Object.keys(cleanedComments).length > 0) cleanRow.comments = cleanedComments;
          }
          if (r.wrapping && Object.keys(r.wrapping).length > 0) {
            const cleanedWrap: Record<string, CellWrapMode> = {};
            for (const [k, mode] of Object.entries(r.wrapping)) {
              if (mode === 'overflow' || mode === 'wrap' || mode === 'clip') cleanedWrap[k] = mode;
            }
            if (Object.keys(cleanedWrap).length > 0) cleanRow.wrapping = cleanedWrap;
          }
          return cleanRow;
        }),
      };

      await writeFileAtomicAsync(filePath, JSON.stringify(stamped, null, 2));

      if (options?.updateLegacyState) {
        options.updateLegacyState(stamped);
      }

      return stamped;
    });
  }

  async function loadSheetOverlays(
    sheetIds: readonly string[]
  ): Promise<Map<string, PipelineSheet>> {
    const result = new Map<string, PipelineSheet>();
    for (const id of sheetIds) {
      if (!isValidSheetId(id)) continue;
      const sheet = await readSheet(id);
      if (sheet && sheet.id === id) {
        result.set(id, sheet);
      }
    }
    return result;
  }

  async function migrateStateV4ToV5(options?: {
    injectFailureAfterSheet?: number;
  }): Promise<MigrationResult> {
    return writeQueue.enqueue('main-state', async () => {
      const rawOriginal = await fsp.readFile(stateFile, 'utf8');
      const parsed = JSON.parse(rawOriginal) as Record<string, unknown>;

      if (parsed.schemaVersion === SCHEMA_VERSION_V5) {
        const meta = isPlainObject(parsed.pipelineMeta) ? parsed.pipelineMeta : {};
        return {
          migrated: false,
          alreadyV5: true,
          sheetCount: Object.keys(meta).length,
          reports: [],
        };
      }

      if (parsed.schemaVersion !== SCHEMA_VERSION_V4) {
        throw new Error(
          `Expected schemaVersion ${SCHEMA_VERSION_V4} before migration, found ${String(parsed.schemaVersion)}.`
        );
      }

      if (!isPlainObject(parsed.pipelineSheets)) {
        throw new Error('Original schemaVersion 4 state is missing pipelineSheets.');
      }

      const sourceSheets = parsed.pipelineSheets as Record<string, PipelineSheet>;
      const sheetIds = Object.keys(sourceSheets);
      if (sheetIds.length === 0) {
        throw new Error('Refusing to migrate an empty pipelineSheets map.');
      }

      // 1. Create verified backup before modifying anything
      const sourceHash = await hashFileSha256Async(stateFile);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupFilename = `console-state.v4.${stamp}.json`;
      const backupPath = resolveBackupFilePath(backupsDir, backupFilename);
      await writeFileAtomicAsync(backupPath, rawOriginal);
      const backupHash = await hashFileSha256Async(backupPath);
      if (backupHash !== sourceHash) {
        throw new Error('Backup SHA-256 verification failed; aborting migration.');
      }

      const createdSheetFiles: string[] = [];
      const reports: MigrationVerificationReport[] = [];
      const pipelineMeta: Record<string, SheetMetadataIndexEntry> = {};
      const nowIso = new Date().toISOString();

      try {
        // 2. Write every sheet atomically into sheets/<sheetId>.json and verify read-back
        for (let i = 0; i < sheetIds.length; i += 1) {
          const sheetId = sheetIds[i];
          const originalSheet = sourceSheets[sheetId];
          if (!originalSheet || originalSheet.id !== sheetId) {
            throw new Error(`Invalid sheet entry for key "${sheetId}".`);
          }
          if (
            options?.injectFailureAfterSheet !== undefined &&
            i === options.injectFailureAfterSheet
          ) {
            throw new Error(`Injected migration failure at sheet index ${i} ("${sheetId}").`);
          }

          const targetPath = resolveSheetFilePath(sheetsDir, sheetId);
          const sheetToWrite: PipelineSheet = {
            ...originalSheet,
            version:
              typeof originalSheet.version === 'number' && Number.isInteger(originalSheet.version)
                ? originalSheet.version
                : 1,
            updatedAt: originalSheet.updatedAt ?? nowIso,
          };

          await writeFileAtomicAsync(targetPath, JSON.stringify(sheetToWrite, null, 2));
          createdSheetFiles.push(targetPath);

          // 3. Read-back verification of every single row, column, tag, comment, wrapping, and metadata field
          const readBackRaw = await fsp.readFile(targetPath, 'utf8');
          const readBackSheet = JSON.parse(readBackRaw) as PipelineSheet;
          const report = verifySheetEquality(sheetToWrite, readBackSheet);
          reports.push(report);
          pipelineMeta[sheetId] = buildSheetMetaEntry(readBackSheet);
        }

        // 4. Write schemaVersion 5 main index file atomically
        const { pipelineSheets: _migratedSheets, ...restState } = parsed;
        const nextMainState: Record<string, unknown> = {
          ...restState,
          schemaVersion: SCHEMA_VERSION_V5,
          pipelineMeta,
          migratedFromBackup: backupFilename,
          migratedAt: nowIso,
        };
        await writeFileAtomicAsync(stateFile, JSON.stringify(nextMainState, null, 2));

        // 5. Read-back verification of main v5 file & sheet index completeness
        const verifyMainRaw = await fsp.readFile(stateFile, 'utf8');
        const verifyMain = JSON.parse(verifyMainRaw) as Record<string, unknown>;
        if (verifyMain.schemaVersion !== SCHEMA_VERSION_V5) {
          throw new Error('Read-back verification failed: schemaVersion is not 5.');
        }
        const verifyMeta = isPlainObject(verifyMain.pipelineMeta) ? verifyMain.pipelineMeta : {};
        for (const sheetId of sheetIds) {
          if (!verifyMeta[sheetId]) {
            throw new Error(`Read-back verification failed: missing pipelineMeta["${sheetId}"].`);
          }
        }

        return {
          migrated: true,
          backupPath,
          backupSha256: backupHash,
          sheetCount: sheetIds.length,
          reports,
        };
      } catch (err) {
        // Automatic rollback: restore original v4 state file and remove partial files
        for (const createdPath of createdSheetFiles) {
          await fsp.unlink(createdPath).catch(() => undefined);
        }
        const backupRaw = await fsp.readFile(backupPath, 'utf8');
        await writeFileAtomicAsync(stateFile, backupRaw);
        const restoredHash = await hashFileSha256Async(stateFile);
        if (restoredHash !== sourceHash) {
          throw new Error(
            `Migration failed AND rollback hash mismatch! Backup preserved at ${backupPath}. Original error: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
        throw err;
      }
    });
  }

  async function rollbackV5ToV4(
    backupPath: string
  ): Promise<{ restoredSha256: string; sheetCount: number }> {
    return writeQueue.enqueue('main-state', async () => {
      const resolvedBackup = path.resolve(backupPath);
      const baseBackups = path.resolve(backupsDir);
      if (!resolvedBackup.startsWith(baseBackups + path.sep)) {
        throw new StorageValidationError('Backup path must reside inside the backups directory.', 400);
      }

      const backupRaw = await fsp.readFile(resolvedBackup, 'utf8');
      const parsed = JSON.parse(backupRaw) as Record<string, unknown>;
      if (parsed.schemaVersion !== SCHEMA_VERSION_V4 || !isPlainObject(parsed.pipelineSheets)) {
        throw new Error('Backup file is not a valid schemaVersion 4 state snapshot.');
      }

      const backupHash = await hashFileSha256Async(resolvedBackup);
      await writeFileAtomicAsync(stateFile, backupRaw);
      const restoredHash = await hashFileSha256Async(stateFile);
      if (restoredHash !== backupHash) {
        throw new Error('Rollback SHA-256 verification failed.');
      }

      return {
        restoredSha256: restoredHash,
        sheetCount: Object.keys(parsed.pipelineSheets).length,
      };
    });
  }

  return {
    dataDir: resolvedDataDir,
    stateFile,
    sheetsDir,
    backupsDir,
    readSheet,
    writeSheetAtomic,
    deleteSheetFile,
    writeMainStateAtomic,
    commitSheetOperations,
    loadSheetOverlays,
    migrateStateV4ToV5,
    rollbackV5ToV4,
  };
}
