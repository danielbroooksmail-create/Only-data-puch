import type {
  CellComment,
  CellWrapMode,
  ColumnAlign,
  ColumnPermissionMode,
  LeadTag,
  PipelineCategoryId,
  PipelineColumn,
  PipelineRow,
  PipelineSheet,
  SheetColumnType,
} from '../types/management.ts';

export type {
  CellComment,
  CellWrapMode,
  ColumnAlign,
  ColumnPermissionMode,
  LeadTag,
  PipelineCategoryId,
  PipelineColumn,
  PipelineRow,
  PipelineSheet,
  SheetColumnType,
};

/**
 * Column definition inside the in-memory store.
 * Matches PipelineColumn with optional layout, alignment, and permission metadata.
 */
export interface PipelineColumnMeta extends PipelineColumn {}

/**
 * Scalable columnar in-memory spreadsheet store holding 100% of rows in memory.
 *
 * - Raw cell values are stored column-major (`rawColumns: colId -> string[]`) aligned with `rowIds`,
 *   avoiding per-row plain object allocations and accelerating scans, filters, sorts, and aggregates.
 * - Computed values (reserved for formulas) live separately in a sparse `colId -> (rowId -> string)` map.
 * - Row tags, cell comments, cell wrapping, and any unmapped cell keys live in sparse side-tables
 *   keyed by `rowId` so empty metadata consumes zero memory and stays immune to row reordering.
 */
export interface SpreadsheetStore {
  id: PipelineCategoryId;
  name: string;
  description: string;
  color?: string;
  icon?: string;
  tag?: string;
  tags?: LeadTag[];
  pinned?: boolean;
  version: number;
  updatedAt?: string;

  /** Ordered column definitions. */
  columns: PipelineColumnMeta[];
  /** O(1) lookup from column ID to index in `columns`. */
  columnIndexById: Map<string, number>;

  /** Ordered row IDs aligned with every array in `rawColumns`. */
  rowIds: string[];
  /** O(1) lookup from row ID to 0-based index in `rowIds`. */
  rowIndexById: Map<string, number>;

  /** Column-major raw string values: colId -> dense array aligned with `rowIds`. */
  rawColumns: Map<string, string[]>;
  /** Sparse computed overrides: colId -> (rowId -> computed display value). */
  computedColumns: Map<string, Map<string, string>>;

  /** Sparse per-row tags (only rows with at least one tag are stored). */
  tagsByRowId: Map<string, LeadTag[]>;
  /** Sparse per-cell comments: rowId -> (colId -> CellComment[]). */
  commentsByRowId: Map<string, Map<string, CellComment[]>>;
  /** Sparse per-cell wrapping modes: rowId -> (colId -> CellWrapMode). */
  wrappingByRowId: Map<string, Map<string, CellWrapMode>>;
  /** Sparse preservation bucket for cell keys not declared in `columns`. */
  extraCellsByRowId: Map<string, Map<string, string>>;

  /** Monotonic revision counter bumped on every in-place mutation. */
  revision: number;
}

export type SortDirection = 'asc' | 'desc';

/** Special sort/filter target representing the injected Tags column. */
export const TAGS_COLUMN_KEY = '__tags__';

export interface SheetSortSpec {
  colId: string;
  direction: SortDirection;
}

export type ColumnFilterOperator =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'notContains'
  | 'empty'
  | 'notEmpty'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte';

export interface ColumnFilterRule {
  colId: string;
  operator: ColumnFilterOperator;
  value?: string;
}

export interface SheetViewQuery {
  /** Case-insensitive global substring search across columns and row tags. */
  search?: string;
  /** Filter rows to those containing a tag whose id or label matches (case-insensitive). */
  tagFilter?: string;
  /** Per-column filter rules combined with logical AND. */
  columnFilters?: readonly ColumnFilterRule[];
  /** Optional sort specification (column ID or TAGS_COLUMN_KEY). */
  sort?: SheetSortSpec | null;
  /** Whether search scans columns marked `hidden: true`. Defaults to true. */
  includeHiddenColumns?: boolean;
}

export interface ViewProjection {
  /** Underlying 0-based row indices in display order. */
  viewRowIndices: Int32Array;
  /** Total number of rows currently loaded in memory. */
  totalRowCount: number;
  /** Number of rows matching the active search/filter criteria. */
  matchedRowCount: number;
  /** Normalized search string used to build this projection. */
  activeSearch: string;
  /** Sort specification applied to this projection. */
  sort: SheetSortSpec | null;
}

export interface RemovedRowRecord {
  index: number;
  row: PipelineRow;
}

export interface RemovedColumnRecord {
  index: number;
  column: PipelineColumnMeta;
  values: string[];
  computed: Map<string, string> | undefined;
  comments: Map<string, CellComment[]> | undefined;
  wrapping: Map<string, CellWrapMode> | undefined;
}
