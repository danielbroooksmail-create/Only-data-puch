import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  ChangeEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react';
import * as XLSX from 'xlsx';
import {
  AlignLeft,
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  ArrowUpZA,
  AtSign,
  BarChart3,
  Briefcase,
  Calendar,
  Check,
  ChevronDown,
  ChevronDownCircle,
  ChevronRight,
  ChevronUp,
  CircleDollarSign,
  CopyMinus,
  Download,
  EyeOff,
  Filter,
  Handshake,
  Home,
  Layers,
  LayoutGrid,
  List,
  Lock,
  Mail,
  MessageSquare,
  MessageSquarePlus,
  Package,
  Palette,
  Pencil,
  Plus,
  Redo2,
  RefreshCw,
  Copy,
  Pin,
  RotateCcw,
  Save,
  Search,
  Shield,
  Star,
  Tag,
  Trash2,
  TrendingUp,
  Undo2,
  Upload,
  UserCheck,
  UserPlus,
  WrapText,
  X,
} from 'lucide-react';
import { api, ApiError } from '../../api/client.ts';
import { GmailSyncModal } from '../GmailSyncModal.tsx';
import { PipelineAccessModal } from '../PipelineAccessModal.tsx';
import { showToast } from '../../utils/toast.ts';
import {
  buildRowByIdMap,
  buildRowIndexMap,
  getDisplayRowNumber,
} from '../../utils/rowIndex.ts';
import { sheetDtoToStore, getRowDtoAt, setCellValue } from '../../pipeline/model.ts';
import type { SpreadsheetStore } from '../../pipeline/types.ts';
import {
  buildAndEvaluateFormulas,
  getFormulaErrorTooltip,
  isFormulaInput,
  recalculateChangedCells,
  type FormulaEngineState,
} from '../../pipeline/formulaEngine.ts';
import {
  CanvasSpreadsheetGrid,
  type CanvasSpreadsheetGridHandle,
  type CellBatchUpdate,
} from '../../pipeline/CanvasSpreadsheetGrid.tsx';
import { FindReplaceDialog } from '../../pipeline/FindReplaceDialog.tsx';
import { SpreadsheetToolbar } from '../../pipeline/SpreadsheetToolbar.tsx';
import { ColumnSettingsModal } from '../../pipeline/ColumnSettingsModal.tsx';
import {
  DataToolsModal,
  type DataToolsTab,
} from '../../pipeline/DataToolsModal.tsx';
import {
  assessColumnTypeConversion,
  isCheckboxChecked,
  multiColumnSortRows,
  normalizeColumnType,
  type MultiSortRule,
} from '../../pipeline/columnEngine.ts';
import {
  computeSelectionStats,
  formatSpreadsheetCell,
  ROW_DENSITY_OPTIONS,
  type RowDensityId,
} from '../../pipeline/formatters.ts';
import {
  applyOperationToSheet,
  createHistoryStack,
  diffSheetsToOperation,
  invertOperation,
  popRedo,
  popUndo,
  recordOperation,
  type HistoryStack,
  type SheetOperation,
} from '../../pipeline/history.ts';
import {
  buildCommitPayload,
  createDirtyTracker,
  getPendingOpCount,
  isTrackerDirty,
  markSaveFailed,
  markSaveSucceeded,
  markSaving,
  recordDirtyOp,
  recordDirtyRedo,
  recordDirtyUndo,
  resetDirtyTracker,
  type DirtyTrackerState,
} from '../../pipeline/dirtyTracker.ts';
import { useScrollLock } from '../../utils/useScrollLock.ts';
import type {
  CellComment,
  CellWrapMode,
  ColumnPermissionMode,
  ConditionalFormatRule,
  LeadTag,
  PipelineCategoryId,
  PipelineColumn,
  PipelineRow,
  PipelineSheet,
  PipelineSheetSummary,
  SheetColumnType,
} from '../../types/management.ts';

function colIndexToLetter(index: number): string {
  let n = index;
  let result = '';
  while (n >= 0) {
    result = String.fromCharCode((n % 26) + 65) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

function formatCellAddress(rowIndex: number, colIndex: number): string {
  return `${colIndexToLetter(colIndex)}${rowIndex + 1}`;
}

interface PipelineDashboardProps {
  selectedSheetId: PipelineCategoryId | null;
  onSelectSheet: (sheetId: PipelineCategoryId | null, sheetName?: string) => void;
  openAddLeadSignal: number;
  desktopSidebarOpen: boolean;
  onDirtyStateChange?: (dirty: boolean) => void;
  headerActionsContainer?: HTMLElement | null;
  userRole?: 'Admin' | 'Editor' | 'Viewer';
  onNavigateSection?: (section: 'pipeline' | 'campaigns' | 'governance' | 'profile') => void;
}


const BUILT_IN_PIPELINE_IDS = new Set<string>([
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
]);

const CATEGORY_ICON_MAP: Record<
  string,
  {
    icon: typeof CircleDollarSign;
    colorClass: string;
    iconLabel: string;
    defaultTag: string;
  }
> = {
  sales: {
    icon: CircleDollarSign,
    colorClass: 'text-amber-600 dark:text-amber-400',
    iconLabel: 'Dollar / Sales',
    defaultTag: 'Revenue',
  },
  projects: {
    icon: BarChart3,
    colorClass: 'text-blue-600 dark:text-blue-400',
    iconLabel: 'Bar Chart / Projects',
    defaultTag: 'Operations',
  },
  partnerships: {
    icon: Handshake,
    colorClass: 'text-amber-600 dark:text-amber-400',
    iconLabel: 'Handshake / Partnerships',
    defaultTag: 'Partnerships',
  },
  candidates: {
    icon: UserCheck,
    colorClass: 'text-indigo-600 dark:text-indigo-400',
    iconLabel: 'User / Candidates',
    defaultTag: 'Recruiting',
  },
  'job-applications': {
    icon: Search,
    colorClass: 'text-sky-600 dark:text-sky-400',
    iconLabel: 'Search / Applications',
    defaultTag: 'Recruiting',
  },
  investors: {
    icon: Briefcase,
    colorClass: 'text-stone-600 dark:text-stone-400',
    iconLabel: 'Briefcase / Investors',
    defaultTag: 'Finance',
  },
  fundraising: {
    icon: TrendingUp,
    colorClass: 'text-violet-600 dark:text-violet-400',
    iconLabel: 'Trending / Fundraising',
    defaultTag: 'Finance',
  },
  orders: {
    icon: Package,
    colorClass: 'text-orange-600 dark:text-orange-400',
    iconLabel: 'Package / Orders',
    defaultTag: 'Operations',
  },
  'real-estate': {
    icon: Home,
    colorClass: 'text-emerald-600 dark:text-emerald-400',
    iconLabel: 'Home / Real Estate',
    defaultTag: 'Facilities',
  },
  'support-tickets': {
    icon: MessageSquare,
    colorClass: 'text-slate-600 dark:text-slate-400',
    iconLabel: 'Message / Support',
    defaultTag: 'Support',
  },
};

const TAG_COLOR_PRESETS = [
  { name: 'Blue', hex: '#2563eb' },
  { name: 'Emerald', hex: '#059669' },
  { name: 'Amber', hex: '#d97706' },
  { name: 'Rose', hex: '#e11d48' },
  { name: 'Violet', hex: '#7c3aed' },
  { name: 'Cyan', hex: '#0891b2' },
  { name: 'Orange', hex: '#ea580c' },
  { name: 'Slate', hex: '#475569' },
] as const;

function getTagBadgeStyles(color: string): {
  backgroundColor: string;
  borderColor: string;
  dotColor: string;
} {
  const hex = /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#2563eb';
  return {
    backgroundColor: parseHexToRgba(hex, 0.13) ?? 'rgba(37, 99, 235, 0.13)',
    borderColor: parseHexToRgba(hex, 0.36) ?? 'rgba(37, 99, 235, 0.36)',
    dotColor: hex,
  };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Unable to read image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Unable to read image file.'));
    reader.readAsDataURL(file);
  });
}

async function processUploadedIconFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please select an image file (PNG, SVG, JPG, or WebP).');
  }
  const rawDataUrl = await readFileAsDataUrl(file);
  if (file.type === 'image/svg+xml' && rawDataUrl.length <= 140_000) {
    return rawDataUrl;
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 128;
      const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const targetW = Math.max(1, Math.round((img.width || maxDim) * scale));
      const targetH = Math.max(1, Math.round((img.height || maxDim) * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(rawDataUrl);
        return;
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, targetW, targetH);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('Invalid or corrupted image file.'));
    img.src = rawDataUrl;
  });
}

const BOX_COLOR_PRESETS = [
  {
    id: 'default',
    label: 'Default',
    swatchClass:
      'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600',
    cardClass:
      'border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_2px_8px_-3px_rgba(15,23,42,0.05)] hover:border-slate-300 dark:hover:border-slate-600',
  },
  {
    id: 'blue',
    label: 'Blue',
    swatchClass: 'bg-blue-500 border-blue-600',
    cardClass:
      'border-blue-300 dark:border-blue-800 bg-blue-50/80 dark:bg-blue-950/35 hover:border-blue-400 dark:hover:border-blue-600',
  },
  {
    id: 'emerald',
    label: 'Emerald',
    swatchClass: 'bg-emerald-500 border-emerald-600',
    cardClass:
      'border-emerald-300 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/35 hover:border-emerald-400 dark:hover:border-emerald-600',
  },
  {
    id: 'amber',
    label: 'Amber',
    swatchClass: 'bg-amber-500 border-amber-600',
    cardClass:
      'border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/35 hover:border-amber-400 dark:hover:border-amber-600',
  },
  {
    id: 'rose',
    label: 'Rose',
    swatchClass: 'bg-rose-500 border-rose-600',
    cardClass:
      'border-rose-300 dark:border-rose-800 bg-rose-50/80 dark:bg-rose-950/35 hover:border-rose-400 dark:hover:border-rose-600',
  },
  {
    id: 'violet',
    label: 'Violet',
    swatchClass: 'bg-violet-500 border-violet-600',
    cardClass:
      'border-violet-300 dark:border-violet-800 bg-violet-50/80 dark:bg-violet-950/35 hover:border-violet-400 dark:hover:border-violet-600',
  },
  {
    id: 'cyan',
    label: 'Cyan',
    swatchClass: 'bg-cyan-500 border-cyan-600',
    cardClass:
      'border-cyan-300 dark:border-cyan-800 bg-cyan-50/80 dark:bg-cyan-950/35 hover:border-cyan-400 dark:hover:border-cyan-600',
  },
  {
    id: 'orange',
    label: 'Orange',
    swatchClass: 'bg-orange-500 border-orange-600',
    cardClass:
      'border-orange-300 dark:border-orange-800 bg-orange-50/80 dark:bg-orange-950/35 hover:border-orange-400 dark:hover:border-orange-600',
  },
  {
    id: 'slate',
    label: 'Slate',
    swatchClass: 'bg-slate-500 border-slate-600',
    cardClass:
      'border-slate-300 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800/70 hover:border-slate-400 dark:hover:border-slate-500',
  },
] as const;

function parseHexToRgba(hex: string, alpha: number): string | undefined {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return undefined;
  const intVal = Number.parseInt(match[1], 16);
  const r = (intVal >> 16) & 255;
  const g = (intVal >> 8) & 255;
  const b = intVal & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getBoxCardAppearance(color?: string): {
  cardClass: string;
  customStyle?: { backgroundColor: string; borderColor: string };
  swatchClass: string;
  customSwatchHex?: string;
} {
  const preset = BOX_COLOR_PRESETS.find((p) => p.id === (color || 'default'));
  if (preset) {
    return {
      cardClass: preset.cardClass,
      swatchClass: preset.swatchClass,
    };
  }
  if (color) {
    const bg = parseHexToRgba(color, 0.14);
    const border = parseHexToRgba(color, 0.5);
    if (bg && border) {
      return {
        cardClass: 'hover:brightness-[0.97] dark:hover:brightness-110',
        customStyle: { backgroundColor: bg, borderColor: border },
        swatchClass: 'border-slate-300 dark:border-slate-600',
        customSwatchHex: color,
      };
    }
  }
  return {
    cardClass: BOX_COLOR_PRESETS[0].cardClass,
    swatchClass: BOX_COLOR_PRESETS[0].swatchClass,
  };
}

function getColumnHeaderIcon(type: SheetColumnType) {
  const canonical = normalizeColumnType(type);
  switch (canonical) {
    case 'select':
      return ChevronDownCircle;
    case 'date':
    case 'datetime':
      return Calendar;
    case 'currency':
    case 'number':
    case 'percentage':
      return AlignLeft;
    case 'checkbox':
      return Check;
    case 'email':
      return AtSign;
    default:
      return null;
  }
}

function formatCellDisplay(
  value: string,
  typeOrCol: SheetColumnType | PipelineColumn
): string {
  return formatSpreadsheetCell(value, typeOrCol);
}

function getColumnWidthPx(col: PipelineColumn): number {
  if (col.id === 'name') return 250;
  const canonical = normalizeColumnType(col.type);
  if (col.type === 'contact' || canonical === 'longText') return 245;
  if (canonical === 'checkbox') return 96;
  if (col.type === 'stage' || col.type === 'tag' || canonical === 'select') return 165;
  if (canonical === 'datetime') return 175;
  if (canonical === 'currency' || canonical === 'number' || canonical === 'percentage' || canonical === 'date') {
    return 145;
  }
  return 175;
}

function renderHighlightedText(text: string, query: string) {
  const trimmed = query.trim();
  if (!trimmed) return text;
  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const parts: Array<{ text: string; match: boolean }> = [];
  let cursor = 0;

  while (cursor < text.length) {
    const foundAt = lowerText.indexOf(lowerQuery, cursor);
    if (foundAt === -1) {
      parts.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (foundAt > cursor) {
      parts.push({ text: text.slice(cursor, foundAt), match: false });
    }
    parts.push({
      text: text.slice(foundAt, foundAt + trimmed.length),
      match: true,
    });
    cursor = foundAt + trimmed.length;
  }

  return parts.map((part, idx) =>
    part.match ? (
      <mark
        key={idx}
        className="bg-amber-300/80 dark:bg-amber-500/40 text-inherit rounded-xs px-0.5"
      >
        {part.text}
      </mark>
    ) : (
      <span key={idx}>{part.text}</span>
    )
  );
}

function makeUniqueExcelTabName(
  rawName: string,
  usedLower: Set<string>
): string {
  const cleaned = rawName.replace(/[\\/?*[\]:]/g, '').trim() || 'Pipeline';
  let candidate = cleaned.slice(0, 31);
  let suffix = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    const suffixStr = ` (${suffix})`;
    candidate = `${cleaned.slice(0, 31 - suffixStr.length)}${suffixStr}`;
    suffix += 1;
  }
  usedLower.add(candidate.toLowerCase());
  return candidate;
}

function buildWorksheetWithAutoWidths(
  headers: string[],
  dataRows: string[][]
): XLSX.WorkSheet {
  const aoa = [headers, ...dataRows];
  const worksheet = XLSX.utils.aoa_to_sheet(aoa);
  const colWidths = headers.map((header, colIdx) => {
    let maxLen = header.length;
    for (const row of dataRows) {
      const cellLen = (row[colIdx] ?? '').length;
      if (cellLen > maxLen) {
        maxLen = cellLen;
      }
    }
    return { wch: Math.min(42, Math.max(12, maxLen + 3)) };
  });
  worksheet['!cols'] = colWidths;
  return worksheet;
}

function normalizeTabMatchKey(name: string): string {
  return name.replace(/[\\/?*[\]:]/g, '').trim().slice(0, 31).toLowerCase();
}

type BulkImportPendingState =
  | {
      kind: 'multi';
      fileName: string;
      sheets: Array<{
        name: string;
        headers: string[];
        rows: string[][];
        matchedBoxName: string | null;
      }>;
    }
  | {
      kind: 'single';
      fileName: string;
      sheetName: string;
      headers: string[];
      rows: string[][];
    };

export function PipelineDashboard({
  selectedSheetId,
  onSelectSheet,
  openAddLeadSignal,
  desktopSidebarOpen,
  onDirtyStateChange,
  headerActionsContainer,
  userRole = 'Admin',
  onNavigateSection,
}: PipelineDashboardProps) {
  const isAdmin = userRole === 'Admin';
  const canEdit = userRole !== 'Viewer';
  const [summaries, setSummaries] = useState<PipelineSheetSummary[]>([]);
  const [loadingSummaries, setLoadingSummaries] = useState(true);
  const [boxSearch, setBoxSearch] = useState('');
  const [boxTagFilter, setBoxTagFilter] = useState('');
  const [isBoxTagFilterOpen, setIsBoxTagFilterOpen] = useState(false);
  const boxTagFilterRef = useRef<HTMLDivElement | null>(null);
  const [boxViewMode, setBoxViewMode] = useState<'grid' | 'list'>('grid');
  const [boxSortBy, setBoxSortBy] = useState<'default' | 'records' | 'value' | 'name'>('default');
  const [isBoxSortOpen, setIsBoxSortOpen] = useState(false);
  const boxSortRef = useRef<HTMLDivElement | null>(null);
  const [isEditBoxesMode, setIsEditBoxesMode] = useState(false);
  const [pendingDeleteBox, setPendingDeleteBox] =
    useState<PipelineSheetSummary | null>(null);
  const [deletingBoxId, setDeletingBoxId] = useState<PipelineCategoryId | null>(
    null
  );
  const [activeSheet, setActiveSheet] = useState<PipelineSheet | null>(null);
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // All-pipelines Import / Export toolbar state
  const bulkImportInputRef = useRef<HTMLInputElement | null>(null);
  const allExportMenuRef = useRef<HTMLDivElement | null>(null);
  const [isAllExportMenuOpen, setIsAllExportMenuOpen] = useState(false);
  const [gmailSyncOpen, setGmailSyncOpen] = useState(false);
  const [accessModalPipeline, setAccessModalPipeline] =
    useState<PipelineSheetSummary | null>(null);
  const [exportingAll, setExportingAll] = useState(false);
  const [importingAll, setImportingAll] = useState(false);
  const [pendingBulkImport, setPendingBulkImport] =
    useState<BulkImportPendingState | null>(null);
  const [bulkImportTargetMode, setBulkImportTargetMode] = useState<
    'new' | 'existing'
  >('new');
  const [bulkImportNewBoxName, setBulkImportNewBoxName] = useState('');
  const [bulkImportTargetBoxId, setBulkImportTargetBoxId] = useState('');

  // Sheet search (Google Sheets Find style) & inline editing
  const [search, setSearch] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const headerScrollRef = useRef<HTMLDivElement | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const cellRefs = useRef<Map<string, HTMLTableCellElement>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const [editingCell, setEditingCell] = useState<{
    rowId: string;
    colId: string;
    value: string;
    quickEdit?: boolean;
  } | null>(null);
  const skipBlurCommitRef = useRef(false);

  // Edit / insert columns & rows
  const [insertingColumn, setInsertingColumn] = useState(false);
  const [insertingRow, setInsertingRow] = useState(false);
  const [editingColumn, setEditingColumn] = useState<{
    colId: string;
    label: string;
  } | null>(null);
  const [columnMenu, setColumnMenu] = useState<{
    colId: string;
    colLabel: string;
    x: number;
    y: number;
  } | null>(null);
  const [cellContextMenu, setCellContextMenu] = useState<{
    rowId: string;
    rowIndex: number;
    colId: string;
    colLabel: string;
    colIndex: number;
    x: number;
    y: number;
  } | null>(null);
  const [rowContextMenu, setRowContextMenu] = useState<{
    rowId: string;
    rowIndex: number;
    x: number;
    y: number;
  } | null>(null);
  const [findReplaceOpen, setFindReplaceOpen] = useState(false);
  const [replaceQuery, setReplaceQuery] = useState('');
  const [findMatchCase, setFindMatchCase] = useState(false);
  const [findMatchWholeCell, setFindMatchWholeCell] = useState(false);
  const [frozenColumnCount, setFrozenColumnCount] = useState(1);
  const [rowDensity, setRowDensity] = useState<RowDensityId>('standard');
  const [customRowHeight, setCustomRowHeight] = useState<number | null>(null);
  const [activeSortSpec, setActiveSortSpec] = useState<{
    colId: string;
    dir: 'asc' | 'desc';
  } | null>(null);

  // Operation-based Undo / Redo history & Manual-save dirty tracking state
  const [historyStack, setHistoryStack] = useState<HistoryStack>(() =>
    createHistoryStack(100)
  );
  const historyStackRef = useRef<HistoryStack>(historyStack);
  const [dirtyTracker, setDirtyTracker] = useState<DirtyTrackerState>(() =>
    createDirtyTracker(null, 1, null)
  );
  const dirtyTrackerRef = useRef<DirtyTrackerState>(dirtyTracker);
  const savedSheetSnapshotRef = useRef<PipelineSheet | null>(null);
  const [unsavedExitModalOpen, setUnsavedExitModalOpen] = useState(false);
  const activeSheetRef = useRef<PipelineSheet | null>(null);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const [importingSheet, setImportingSheet] = useState(false);
  const [pendingImport, setPendingImport] = useState<{
    fileName: string;
    headers: string[];
    rows: string[][];
  } | null>(null);

  // Box color picker & Add New Leads slide-over sheet
  const leadNameInputRef = useRef<HTMLInputElement | null>(null);
  const leadIconInputRef = useRef<HTMLInputElement | null>(null);
  const leadTagInputRef = useRef<HTMLInputElement | null>(null);
  const [colorPopoverSheetId, setColorPopoverSheetId] =
    useState<PipelineCategoryId | null>(null);
  const [isAddLeadModalOpen, setIsAddLeadModalOpen] = useState(false);
  const [leadName, setLeadName] = useState('');
  const [leadDescription, setLeadDescription] = useState('');
  const [leadTags, setLeadTags] = useState<LeadTag[]>([]);
  const [newLeadTagLabel, setNewLeadTagLabel] = useState('');
  const [newLeadTagColor, setNewLeadTagColor] = useState<string>('#2563eb');
  const [leadColor, setLeadColor] = useState<string>('default');
  const [leadIconDataUrl, setLeadIconDataUrl] = useState<string>('');
  const [leadIconFileName, setLeadIconFileName] = useState<string>('');
  const [leadFormError, setLeadFormError] = useState<string | null>(null);
  const [creatingLead, setCreatingLead] = useState(false);
  const [recentlyCreatedId, setRecentlyCreatedId] = useState<string | null>(null);

  // Edit existing pipeline box slide-over state
  const editBoxNameInputRef = useRef<HTMLInputElement | null>(null);
  const editBoxIconInputRef = useRef<HTMLInputElement | null>(null);
  const editBoxTagInputRef = useRef<HTMLInputElement | null>(null);
  const [editingBox, setEditingBox] = useState<PipelineSheetSummary | null>(null);
  const [editBoxName, setEditBoxName] = useState('');
  const [editBoxDescription, setEditBoxDescription] = useState('');
  const [editBoxColor, setEditBoxColor] = useState<string>('default');
  const [editBoxIcon, setEditBoxIcon] = useState<string>('');
  const [editBoxIconFileName, setEditBoxIconFileName] = useState<string>('');
  const [editBoxTags, setEditBoxTags] = useState<LeadTag[]>([]);
  const [newEditBoxTagLabel, setNewEditBoxTagLabel] = useState('');
  const [newEditBoxTagColor, setNewEditBoxTagColor] = useState<string>('#2563eb');
  const [editBoxError, setEditBoxError] = useState<string | null>(null);
  const [savingBoxEdit, setSavingBoxEdit] = useState(false);

  // Individual pipeline lead row tags state (View 2)
  const [rowTagFilter, setRowTagFilter] = useState<string>('');
  const [isRowTagFilterOpen, setIsRowTagFilterOpen] = useState(false);
  const rowTagFilterRef = useRef<HTMLDivElement | null>(null);
  const rowTagPopoverRef = useRef<HTMLDivElement | null>(null);
  const [rowTagPopover, setRowTagPopover] = useState<{
    rowId: string;
    top: number;
    left: number;
    openUp: boolean;
  } | null>(null);
  const [newRowTagLabel, setNewRowTagLabel] = useState('');
  const [newRowTagColor, setNewRowTagColor] = useState<string>('#2563eb');

  // Google-Sheets-style cell/range/column/row selection & drag-reorder (View 2)
  const lastSelectedRowIndexRef = useRef<number | null>(null);
  const lastSelectedColIndexRef = useRef<number | null>(null);
  const [selectedEmptyColIdx, setSelectedEmptyColIdx] = useState<number | null>(
    null
  );
  const bottomMenuBarRef = useRef<HTMLDivElement | null>(null);
  const colHeaderRefs = useRef<Map<string, HTMLTableCellElement>>(new Map());
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const dragColStartRef = useRef<{
    fromIndex: number;
    colId: string;
    startX: number;
    startY: number;
  } | null>(null);
  const didDragColRef = useRef(false);
  const [draggingCol, setDraggingCol] = useState<{
    fromIndex: number;
    gapIndex: number;
  } | null>(null);
  const draggingColRef = useRef<{
    fromIndex: number;
    gapIndex: number;
  } | null>(null);
  const dragRowStartRef = useRef<{
    fromIndex: number;
    rowId: string;
    startX: number;
    startY: number;
  } | null>(null);
  const didDragRowRef = useRef(false);
  const [draggingRow, setDraggingRow] = useState<{
    fromIndex: number;
    gapIndex: number;
  } | null>(null);
  const draggingRowRef = useRef<{
    fromIndex: number;
    gapIndex: number;
  } | null>(null);

  // Cell & range selection + bottom sheet action bar state
  const [selectedRange, setSelectedRange] = useState<{
    anchorRowIdx: number;
    anchorColIdx: number;
    focusRowIdx: number;
    focusColIdx: number;
  } | null>(null);
  const isDraggingCellsRef = useRef(false);
  const wasAlreadySingleCellRef = useRef<{ rowId: string; colId: string } | null>(null);
  const didDragCellsRef = useRef(false);
  const [bottomCellMenuPanel, setBottomCellMenuPanel] = useState<
    | 'comment'
    | 'dropdown'
    | 'wrapping'
    | 'sortSheet'
    | 'sortRange'
    | null
  >(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [dropdownDraftOptions, setDropdownDraftOptions] = useState<string[]>([]);
  const [newDropdownOptionInput, setNewDropdownOptionInput] = useState('');
  const [savingBottomAction, setSavingBottomAction] = useState(false);
  const [removeDuplicatesOpen, setRemoveDuplicatesOpen] = useState(false);
  const [dedupeColIds, setDedupeColIds] = useState<Set<string>>(
    () => new Set()
  );
  const [configuringColumn, setConfiguringColumn] = useState<PipelineColumn | null>(null);
  const [dataToolsTab, setDataToolsTab] = useState<DataToolsTab | null>(null);
  const [multiSortRules, setMultiSortRules] = useState<MultiSortRule[]>([]);
  const [conditionalRules, setConditionalRules] = useState<ConditionalFormatRule[]>([]);
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);

  useEffect(() => {
    setMultiSortRules([]);
    if (!selectedSheetId || typeof window === 'undefined') {
      setConditionalRules([]);
      return;
    }
    try {
      const raw = window.localStorage.getItem(
        `ledgerops.pipeline.conditionalRules.${selectedSheetId}`
      );
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setConditionalRules(parsed as ConditionalFormatRule[]);
          return;
        }
      }
    } catch {
      // Ignore malformed storage entries
    }
    setConditionalRules([]);
  }, [selectedSheetId]);

  // Column heading hover filters
  type ColumnFilterCondition =
    | 'none'
    | 'empty'
    | 'not_empty'
    | 'contains'
    | 'equals'
    | 'gt'
    | 'lt';
  interface ColumnFilterRule {
    selectedValues: string[] | null;
    condition: ColumnFilterCondition;
    conditionValue: string;
  }
  const [columnFilters, setColumnFilters] = useState<
    Record<string, ColumnFilterRule>
  >({});
  const [columnFilterPopover, setColumnFilterPopover] = useState<{
    colId: string;
    colLabel: string;
    top: number;
    left: number;
  } | null>(null);
  const columnFilterPopoverRef = useRef<HTMLDivElement | null>(null);
  const [colFilterSearch, setColFilterSearch] = useState('');
  const [colFilterDraftValues, setColFilterDraftValues] = useState<
    Set<string> | null
  >(null);
  const [colFilterDraftCondition, setColFilterDraftCondition] =
    useState<ColumnFilterCondition>('none');
  const [colFilterDraftConditionValue, setColFilterDraftConditionValue] =
    useState('');

  const [sheetSlideOpen, setSheetSlideOpen] = useState(false);
  const [sheetSettled, setSheetSettled] = useState(false);
  const [closeScrollOffset, setCloseScrollOffset] = useState(0);
  const settleTimerRef = useRef<number | null>(null);
  const closeRafRef = useRef<number | null>(null);
  const closeSheetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    activeSheetRef.current = activeSheet;
  }, [activeSheet]);

  const rowIndexById = useMemo(
    () => (activeSheet ? buildRowIndexMap(activeSheet.rows) : new Map<string, number>()),
    [activeSheet?.rows]
  );

  const rowById = useMemo(
    () => (activeSheet ? buildRowByIdMap(activeSheet.rows) : new Map<string, PipelineRow>()),
    [activeSheet?.rows]
  );

  const canvasGridRef = useRef<CanvasSpreadsheetGridHandle | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});

  const canEditCell = useCallback(
    (col: PipelineColumn) =>
      canEdit &&
      (isAdmin ||
        (col.permission !== 'readonly' &&
          col.permission !== 'hidden' &&
          !col.hidden)),
    [canEdit, isAdmin]
  );

  useEffect(() => {
    setColumnWidths({});
  }, [activeSheet?.id]);

  const cachedStoreRef = useRef<{
    sheetId: string;
    columnsRef: PipelineSheet['columns'];
    rowCount: number;
    store: SpreadsheetStore;
  } | null>(null);
  const formulaEngineRef = useRef<FormulaEngineState | null>(null);
  const pendingFormulaEditsRef = useRef<Array<{ rowId: string; colId: string; value: string }> | null>(null);

  const activeSheetStore = useMemo(() => {
    if (!activeSheet) {
      cachedStoreRef.current = null;
      formulaEngineRef.current = null;
      pendingFormulaEditsRef.current = null;
      return null;
    }

    const cached = cachedStoreRef.current;
    const pendingEdits = pendingFormulaEditsRef.current;
    pendingFormulaEditsRef.current = null;

    if (
      pendingEdits &&
      pendingEdits.length > 0 &&
      cached &&
      formulaEngineRef.current &&
      cached.sheetId === activeSheet.id &&
      cached.columnsRef === activeSheet.columns &&
      cached.rowCount === activeSheet.rows.length
    ) {
      // Incremental path: update only edited cells & recalculate only transitive formula dependents.
      const changed: Array<{ rowId: string; colId: string }> = [];
      for (let i = 0; i < pendingEdits.length; i += 1) {
        const edit = pendingEdits[i];
        setCellValue(cached.store, edit.rowId, edit.colId, edit.value);
        changed.push({ rowId: edit.rowId, colId: edit.colId });
      }
      recalculateChangedCells(cached.store, formulaEngineRef.current, changed);
      return cached.store;
    }

    const nextStore = sheetDtoToStore(activeSheet);
    formulaEngineRef.current = buildAndEvaluateFormulas(nextStore);
    cachedStoreRef.current = {
      sheetId: activeSheet.id,
      columnsRef: activeSheet.columns,
      rowCount: activeSheet.rows.length,
      store: nextStore,
    };
    return nextStore;
  }, [activeSheet]);

  const setHistoryBoth = useCallback(
    (updater: (prev: HistoryStack) => HistoryStack) => {
      const next = updater(historyStackRef.current);
      historyStackRef.current = next;
      setHistoryStack(next);
    },
    []
  );

  const setDirtyBoth = useCallback(
    (updater: (prev: DirtyTrackerState) => DirtyTrackerState) => {
      const next = updater(dirtyTrackerRef.current);
      dirtyTrackerRef.current = next;
      setDirtyTracker(next);
    },
    []
  );

  const resetHistory = useCallback(() => {
    const empty = createHistoryStack(100);
    historyStackRef.current = empty;
    setHistoryStack(empty);
  }, []);

  const resetDirty = useCallback(
    (sheetId: string | null, baseVersion = 1, savedAt: string | null = null) => {
      const next = resetDirtyTracker(sheetId, baseVersion, savedAt);
      dirtyTrackerRef.current = next;
      setDirtyTracker(next);
    },
    []
  );

  const isSheetDirty = isTrackerDirty(dirtyTracker);
  const pendingChangeCount = getPendingOpCount(dirtyTracker);

  useEffect(() => {
    onDirtyStateChange?.(Boolean(selectedSheetId) && isSheetDirty);
  }, [onDirtyStateChange, selectedSheetId, isSheetDirty]);

  useEffect(() => {
    if (!selectedSheetId || !isSheetDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [selectedSheetId, isSheetDirty]);

  const loadSummaries = useCallback(async () => {
    setLoadingSummaries(true);
    setError(null);
    try {
      const data = await api.getPipelineSheets();
      setSummaries(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch pipelines.');
    } finally {
      setLoadingSummaries(false);
    }
  }, []);

  const loadSheet = useCallback(
    async (sheetId: PipelineCategoryId) => {
      setLoadingSheet(true);
      setError(null);
      setEditingCell(null);
      setEditingColumn(null);
      setColumnMenu(null);
      setIsExportMenuOpen(false);
      setPendingImport(null);
      setRowTagFilter('');
      setIsRowTagFilterOpen(false);
      setRowTagPopover(null);
      lastSelectedRowIndexRef.current = null;
      lastSelectedColIndexRef.current = null;
      setSelectedEmptyColIdx(null);
      setSelectedRange(null);
      setBottomCellMenuPanel(null);
      setCommentDraft('');
      setRemoveDuplicatesOpen(false);
      setColumnFilters({});
      setColumnFilterPopover(null);
      resetHistory();
      resetDirty(sheetId, 1, null);
      savedSheetSnapshotRef.current = null;
      setUnsavedExitModalOpen(false);
      setSearch('');
      try {
        const sheet = await api.getPipelineSheet(sheetId);
        const version = sheet.version ?? 1;
        const normalized: PipelineSheet = { ...sheet, version };
        savedSheetSnapshotRef.current = normalized;
        activeSheetRef.current = normalized;
        setActiveSheet(normalized);
        resetDirty(normalized.id, version, normalized.updatedAt ?? null);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unable to load pipeline sheet.'
        );
      } finally {
        setLoadingSheet(false);
      }
    },
    [resetHistory, resetDirty]
  );

  const recordHistoryOp = useCallback(
    (op: SheetOperation, label?: string) => {
      const prevHist = historyStackRef.current;
      const nextHist = recordOperation(prevHist, op, label);
      if (nextHist === prevHist) return;
      historyStackRef.current = nextHist;
      setHistoryStack(nextHist);
      const entry = nextHist.undo[nextHist.undo.length - 1];
      if (entry) {
        setDirtyBoth((prev) => recordDirtyOp(prev, entry.op, entry.label, entry.id));
      }
    },
    [setDirtyBoth]
  );

  const recordSheetDelta = useCallback(
    (
      before: { columns: PipelineColumn[]; rows: PipelineRow[] },
      after: { columns: PipelineColumn[]; rows: PipelineRow[] },
      label: string
    ) => {
      const op = diffSheetsToOperation(before, after, label);
      if (op) {
        recordHistoryOp(op, label);
      }
    },
    [recordHistoryOp]
  );

  useScrollLock(Boolean(editingBox) || isAddLeadModalOpen);

  useEffect(() => {
    void loadSummaries();
  }, [loadSummaries]);

  useEffect(() => {
    if (selectedSheetId) {
      if (closeSheetTimerRef.current !== null) {
        window.clearTimeout(closeSheetTimerRef.current);
        closeSheetTimerRef.current = null;
      }
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      if (closeRafRef.current !== null) {
        window.cancelAnimationFrame(closeRafRef.current);
        closeRafRef.current = null;
      }
      setSheetSettled(false);
      setCloseScrollOffset(0);
      void loadSheet(selectedSheetId);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setSheetSlideOpen(true);
        });
      });
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        setSheetSettled(true);
        if (window.scrollY > 0) {
          window.scrollTo(0, 0);
        }
      }, 500);
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
        if (settleTimerRef.current !== null) {
          window.clearTimeout(settleTimerRef.current);
          settleTimerRef.current = null;
        }
      };
    } else {
      setSheetSlideOpen(false);
      setSheetSettled(false);
      setCloseScrollOffset(0);
      activeSheetRef.current = null;
      setActiveSheet(null);
      setError(null);
      setEditingCell(null);
      setEditingColumn(null);
      setColumnMenu(null);
      setIsExportMenuOpen(false);
      setPendingImport(null);
      setRowTagFilter('');
      setIsRowTagFilterOpen(false);
      setRowTagPopover(null);
      lastSelectedRowIndexRef.current = null;
      lastSelectedColIndexRef.current = null;
      setSelectedEmptyColIdx(null);
      setSelectedRange(null);
      setBottomCellMenuPanel(null);
      setCommentDraft('');
      setRemoveDuplicatesOpen(false);
      setColumnFilters({});
      setColumnFilterPopover(null);
      resetHistory();
      resetDirty(null, 1, null);
      savedSheetSnapshotRef.current = null;
      setUnsavedExitModalOpen(false);
    }
  }, [selectedSheetId, loadSheet, resetHistory, resetDirty]);

  useEffect(() => {
    return () => {
      if (closeSheetTimerRef.current !== null) {
        window.clearTimeout(closeSheetTimerRef.current);
      }
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
      if (closeRafRef.current !== null) {
        window.cancelAnimationFrame(closeRafRef.current);
      }
    };
  }, []);

  const executeCloseSheetOverlay = useCallback(() => {
    setUnsavedExitModalOpen(false);
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (closeRafRef.current !== null) {
      window.cancelAnimationFrame(closeRafRef.current);
      closeRafRef.current = null;
    }
    const currentScroll = window.scrollY;
    setCloseScrollOffset(currentScroll);
    setSheetSettled(false);
    if (currentScroll > 0) {
      window.scrollTo(0, 0);
    }
    closeRafRef.current = window.requestAnimationFrame(() => {
      closeRafRef.current = window.requestAnimationFrame(() => {
        closeRafRef.current = null;
        setSheetSlideOpen(false);
      });
    });
    if (closeSheetTimerRef.current !== null) {
      window.clearTimeout(closeSheetTimerRef.current);
    }
    closeSheetTimerRef.current = window.setTimeout(() => {
      closeSheetTimerRef.current = null;
      onSelectSheet(null);
    }, 540);
  }, [onSelectSheet]);

  const handleCloseSheetOverlay = useCallback(() => {
    if (isTrackerDirty(dirtyTrackerRef.current)) {
      setUnsavedExitModalOpen(true);
      return;
    }
    executeCloseSheetOverlay();
  }, [executeCloseSheetOverlay]);

  useEffect(() => {
    if (!selectedSheetId) return;
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !editingCell &&
        !editingColumn &&
        !pendingImport &&
        !columnMenu &&
        !isExportMenuOpen &&
        !isAddLeadModalOpen &&
        !rowTagPopover &&
        !isRowTagFilterOpen &&
        !columnFilterPopover &&
        !removeDuplicatesOpen &&
        !configuringColumn &&
        !dataToolsTab &&
        !bulkDeleteConfirmOpen &&
        !unsavedExitModalOpen
      ) {
        const activeEl = document.activeElement as HTMLElement | null;
        if (
          activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT')
        ) {
          return;
        }
        if (bottomCellMenuPanel) {
          setBottomCellMenuPanel(null);
          return;
        }
        canvasGridRef.current?.clearClipboardIndicator();
        if (selectedRange || selectedEmptyColIdx !== null) {
          setSelectedRange(null);
          setSelectedEmptyColIdx(null);
          lastSelectedRowIndexRef.current = null;
          lastSelectedColIndexRef.current = null;
          return;
        }
        handleCloseSheetOverlay();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    selectedSheetId,
    editingCell,
    editingColumn,
    pendingImport,
    columnMenu,
    isExportMenuOpen,
    isAddLeadModalOpen,
    rowTagPopover,
    isRowTagFilterOpen,
    columnFilterPopover,
    removeDuplicatesOpen,
    configuringColumn,
    dataToolsTab,
    bulkDeleteConfirmOpen,
    unsavedExitModalOpen,
    bottomCellMenuPanel,
    selectedRange,
    selectedEmptyColIdx,
    handleCloseSheetOverlay,
  ]);

  useEffect(() => {
    if (
      !isEditBoxesMode &&
      !editingBox &&
      !pendingBulkImport &&
      !pendingDeleteBox
    )
      return;
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingDeleteBox) {
          if (!deletingBoxId) {
            setPendingDeleteBox(null);
          }
        } else if (pendingBulkImport) {
          setPendingBulkImport(null);
        } else if (editingBox) {
          setEditingBox(null);
        } else {
          setIsEditBoxesMode(false);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isEditBoxesMode,
    editingBox,
    pendingBulkImport,
    pendingDeleteBox,
    deletingBoxId,
  ]);

  const hasModalOverlayOpen = Boolean(
    editingBox ||
      isAddLeadModalOpen ||
      pendingBulkImport ||
      pendingDeleteBox ||
      pendingImport
  );

  useEffect(() => {
    if (!hasModalOverlayOpen) return;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
    };
  }, [hasModalOverlayOpen]);

  useEffect(() => {
    if (!isAllExportMenuOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        allExportMenuRef.current &&
        !allExportMenuRef.current.contains(e.target as Node)
      ) {
        setIsAllExportMenuOpen(false);
      }
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsAllExportMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isAllExportMenuOpen]);

  useEffect(() => {
    if (!editingBox) return;
    const focusTimer = window.setTimeout(() => {
      editBoxNameInputRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(focusTimer);
  }, [editingBox]);

  useEffect(() => {
    if (!rowTagPopover) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        rowTagPopoverRef.current &&
        !rowTagPopoverRef.current.contains(e.target as Node)
      ) {
        setRowTagPopover(null);
      }
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setRowTagPopover(null);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [rowTagPopover]);

  useEffect(() => {
    if (!isRowTagFilterOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        rowTagFilterRef.current &&
        !rowTagFilterRef.current.contains(e.target as Node)
      ) {
        setIsRowTagFilterOpen(false);
      }
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsRowTagFilterOpen(false);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isRowTagFilterOpen]);

  useEffect(() => {
    const handleMouseUp = () => {
      isDraggingCellsRef.current = false;
    };
    window.addEventListener('mouseup', handleMouseUp);
    return () => window.removeEventListener('mouseup', handleMouseUp);
  }, []);

  useEffect(() => {
    if (!bottomCellMenuPanel) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        bottomMenuBarRef.current &&
        !bottomMenuBarRef.current.contains(e.target as Node)
      ) {
        setBottomCellMenuPanel(null);
      }
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setBottomCellMenuPanel(null);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [bottomCellMenuPanel]);

  useEffect(() => {
    if (!columnFilterPopover) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        columnFilterPopoverRef.current &&
        !columnFilterPopoverRef.current.contains(e.target as Node)
      ) {
        setColumnFilterPopover(null);
      }
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setColumnFilterPopover(null);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [columnFilterPopover]);

  useEffect(() => {
    if (!isBoxTagFilterOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        boxTagFilterRef.current &&
        !boxTagFilterRef.current.contains(e.target as Node)
      ) {
        setIsBoxTagFilterOpen(false);
      }
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsBoxTagFilterOpen(false);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isBoxTagFilterOpen]);

  useEffect(() => {
    if (!isBoxSortOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        boxSortRef.current &&
        !boxSortRef.current.contains(e.target as Node)
      ) {
        setIsBoxSortOpen(false);
      }
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsBoxSortOpen(false);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isBoxSortOpen]);

  useEffect(() => {
    if (openAddLeadSignal > 0 && !selectedSheetId) {
      setLeadFormError(null);
      setLeadTags([]);
      setNewLeadTagLabel('');
      setNewLeadTagColor('#2563eb');
      setLeadColor('default');
      setLeadIconDataUrl('');
      setLeadIconFileName('');
      setIsAddLeadModalOpen(true);
    }
  }, [openAddLeadSignal, selectedSheetId]);

  useEffect(() => {
    if (!isAddLeadModalOpen) return;
    const focusTimer = window.setTimeout(() => {
      leadNameInputRef.current?.focus();
    }, 80);
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsAddLeadModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isAddLeadModalOpen]);

  useEffect(() => {
    if (!colorPopoverSheetId) return;
    const handleMouseDown = () => setColorPopoverSheetId(null);
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setColorPopoverSheetId(null);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [colorPopoverSheetId]);

  useEffect(() => {
    if (!columnMenu && !cellContextMenu && !rowContextMenu) return;
    const handleClose = () => {
      setColumnMenu(null);
      setCellContextMenu(null);
      setRowContextMenu(null);
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('mousedown', handleClose);
    window.addEventListener('scroll', handleClose, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleClose);
      window.removeEventListener('scroll', handleClose, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [columnMenu, cellContextMenu, rowContextMenu]);

  useEffect(() => {
    if (!isExportMenuOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        exportMenuRef.current &&
        !exportMenuRef.current.contains(e.target as Node)
      ) {
        setIsExportMenuOpen(false);
      }
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsExportMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isExportMenuOpen]);

  const handleSaveSheetChanges = useCallback(async (): Promise<boolean> => {
    const current = activeSheetRef.current;
    const tracker = dirtyTrackerRef.current;
    if (!current || tracker.saving || !isTrackerDirty(tracker)) {
      return !isTrackerDirty(tracker);
    }

    const committedCount = tracker.entries.length;
    const payload = buildCommitPayload(tracker);
    if (payload.operations.length === 0) {
      resetDirty(current.id, current.version ?? tracker.baseVersion, tracker.lastSavedAt);
      return true;
    }

    setError(null);
    setDirtyBoth((prev) => markSaving(prev));

    try {
      const savedSheet = await api.commitPipelineSheetChanges(current.id, payload);
      const nextVersion = savedSheet.version ?? tracker.baseVersion + 1;
      const savedAt = savedSheet.updatedAt ?? new Date().toISOString();

      savedSheetSnapshotRef.current = { ...savedSheet, version: nextVersion };
      setDirtyBoth((prev) => markSaveSucceeded(prev, committedCount, nextVersion, savedAt));

      setActiveSheet((prev) => {
        if (!prev || prev.id !== savedSheet.id) return prev;
        // If no extra edits happened while saving, adopt authoritative server sheet;
        // otherwise keep user's newer local edits and only bump version/updatedAt.
        const updated =
          dirtyTrackerRef.current.entries.length === 0
            ? { ...savedSheet, version: nextVersion, updatedAt: savedAt }
            : { ...prev, version: nextVersion, updatedAt: savedAt };
        activeSheetRef.current = updated;
        return updated;
      });
      setSummaries((prev) =>
        prev.map((s) =>
          s.id === savedSheet.id
            ? {
                ...s,
                rowCount: savedSheet.rows.length,
                columnCount: savedSheet.columns.length,
                version: nextVersion,
                updatedAt: savedAt,
              }
            : s
        )
      );
      showToast('All changes saved.');
      return true;
    } catch (err) {
      const isConflict = err instanceof ApiError && err.status === 409;
      const message =
        err instanceof Error
          ? err.message
          : 'Unable to save sheet changes.';
      setDirtyBoth((prev) => markSaveFailed(prev, message, isConflict));
      setError(message);
      return false;
    }
  }, [setDirtyBoth, resetDirty]);

  const handleDiscardChanges = useCallback(() => {
    const baseline = savedSheetSnapshotRef.current;
    if (!baseline) return;
    setError(null);
    setEditingCell(null);
    setEditingColumn(null);
    setColumnMenu(null);
    activeSheetRef.current = baseline;
    setActiveSheet(baseline);
    resetHistory();
    resetDirty(baseline.id, baseline.version ?? 1, baseline.updatedAt ?? null);
    setSummaries((prev) =>
      prev.map((s) =>
        s.id === baseline.id
          ? {
              ...s,
              rowCount: baseline.rows.length,
              columnCount: baseline.columns.length,
            }
          : s
      )
    );
    showToast('Unsaved changes discarded.');
  }, [resetHistory, resetDirty]);

  const handleUndo = useCallback(() => {
    const current = activeSheetRef.current;
    if (!current) return;

    const { stack: nextStack, entry } = popUndo(historyStackRef.current);
    if (!entry) return;

    setError(null);
    setEditingCell(null);
    setEditingColumn(null);
    setColumnMenu(null);

    historyStackRef.current = nextStack;
    setHistoryStack(nextStack);
    setDirtyBoth((prev) => recordDirtyUndo(prev, entry.id, entry.op, entry.label));

    const nextSheet = applyOperationToSheet(current, invertOperation(entry.op));
    activeSheetRef.current = nextSheet;
    setActiveSheet(nextSheet);
    setSummaries((prev) =>
      prev.map((s) =>
        s.id === current.id
          ? {
              ...s,
              rowCount: nextSheet.rows.length,
              columnCount: nextSheet.columns.length,
            }
          : s
      )
    );
  }, [setDirtyBoth]);

  const handleRedo = useCallback(() => {
    const current = activeSheetRef.current;
    if (!current) return;

    const { stack: nextStack, entry } = popRedo(historyStackRef.current);
    if (!entry) return;

    setError(null);
    setEditingCell(null);
    setEditingColumn(null);
    setColumnMenu(null);

    historyStackRef.current = nextStack;
    setHistoryStack(nextStack);
    setDirtyBoth((prev) => recordDirtyRedo(prev, entry.id, entry.op, entry.label));

    const nextSheet = applyOperationToSheet(current, entry.op);
    activeSheetRef.current = nextSheet;
    setActiveSheet(nextSheet);
    setSummaries((prev) =>
      prev.map((s) =>
        s.id === current.id
          ? {
              ...s,
              rowCount: nextSheet.rows.length,
              columnCount: nextSheet.columns.length,
            }
          : s
      )
    );
  }, [setDirtyBoth]);

  useEffect(() => {
    if (!selectedSheetId || !activeSheet) return;
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key.toLowerCase() === 's' || e.code === 'KeyS')) {
        e.preventDefault();
        void handleSaveSheetChanges();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key.toLowerCase() === 'h' || e.code === 'KeyH')) {
        e.preventDefault();
        setFindReplaceOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key.toLowerCase() === 'f' || e.code === 'KeyF')) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (editingCell || editingColumn || pendingImport) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl) {
        if (
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable
        ) {
          return;
        }
        if (activeEl.tagName === 'INPUT') {
          const inputEl = activeEl as HTMLInputElement;
          if (inputEl.type !== 'file' && inputEl.value.length > 0) {
            return;
          }
        }
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'z' || e.code === 'KeyZ') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if ((key === 'y' || e.code === 'KeyY') && !e.shiftKey) {
        e.preventDefault();
        handleRedo();
      } else if ((key === 'a' || e.code === 'KeyA') && !e.shiftKey) {
        if (activeEl?.tagName === 'INPUT') return;
        e.preventDefault();
        canvasGridRef.current?.selectAll();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    selectedSheetId,
    activeSheet,
    editingCell,
    editingColumn,
    pendingImport,
    handleUndo,
    handleRedo,
    handleSaveSheetChanges,
  ]);

  const handleAddRow = useCallback(
    async (insertIndex?: number) => {
      if (!activeSheet || insertingRow || !canEdit) return;
      setInsertingRow(true);
      setError(null);
      const defaultCells: Record<string, string> = {};
      for (const col of activeSheet.columns) {
        if (col.defaultValue !== undefined) {
          defaultCells[col.id] = col.defaultValue;
        } else if (col.options && col.options.length > 0) {
          defaultCells[col.id] = col.options[0];
        } else if (normalizeColumnType(col.type) === 'date') {
          defaultCells[col.id] = '2027-01-15';
        } else {
          defaultCells[col.id] = '';
        }
      }

      try {
        const localRowId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? `row_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
            : `row_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        const created: PipelineRow = {
          id: localRowId,
          cells: defaultCells,
        };
        const targetIdx =
          typeof insertIndex === 'number' &&
          insertIndex >= 0 &&
          insertIndex <= activeSheet.rows.length
            ? insertIndex
            : activeSheet.rows.length;
        recordHistoryOp(
          { type: 'insertRows', entries: [{ index: targetIdx, row: created }] },
          'Added row'
        );
        setActiveSheet((prev) => {
          if (!prev) return prev;
          if (
            typeof insertIndex === 'number' &&
            insertIndex >= 0 &&
            insertIndex <= prev.rows.length
          ) {
            const nextRows = [...prev.rows];
            nextRows.splice(insertIndex, 0, created);
            return { ...prev, rows: nextRows };
          }
          return { ...prev, rows: [...prev.rows, created] };
        });
        setSummaries((prev) =>
          prev.map((s) =>
            s.id === activeSheet.id ? { ...s, rowCount: s.rowCount + 1 } : s
          )
        );
        const firstColId = activeSheet.columns[0]?.id;
        if (firstColId) {
          setEditingCell({
            rowId: created.id,
            colId: firstColId,
            value: created.cells[firstColId] ?? '',
          });
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to add row.');
      } finally {
        setInsertingRow(false);
      }
    },
    [activeSheet, canEdit, insertingRow, recordHistoryOp]
  );

  const handleCommitCell = async (
    row: PipelineRow,
    colId: string,
    nextValue: string
  ) => {
    if (!activeSheet) return;
    setEditingCell(null);
    if (!canEdit) {
      showToast('Read-only access: viewers cannot edit cells.');
      return;
    }
    const targetCol = activeSheet.columns.find((c) => c.id === colId);
    if (
      !isAdmin &&
      targetCol &&
      (targetCol.permission === 'readonly' ||
        targetCol.permission === 'hidden' ||
        targetCol.hidden)
    ) {
      showToast(`Column "${targetCol.label}" is read-only for your role.`);
      return;
    }
    if ((row.cells[colId] ?? '') === nextValue) return;

    const prevCellVal = row.cells[colId] ?? '';
    recordHistoryOp(
      {
        type: 'setCells',
        changes: [{ rowId: row.id, colId, before: prevCellVal, after: nextValue }],
      },
      'Edited cell'
    );

    pendingFormulaEditsRef.current = [{ rowId: row.id, colId, value: nextValue }];
    setActiveSheet((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) =>
              r.id === row.id
                ? { ...r, cells: { ...r.cells, [colId]: nextValue } }
                : r
            ),
          }
        : prev
    );
  };

  const handleUpdateRowTags = async (rowId: string, nextTags: LeadTag[]) => {
    if (!activeSheet) return;
    const targetRow = rowById.get(rowId);
    if (!targetRow) return;

    recordHistoryOp(
      {
        type: 'setRowTags',
        rowId,
        before: (targetRow.tags ?? []).map((t) => ({ ...t })),
        after: nextTags.map((t) => ({ ...t })),
      },
      'Updated row tags'
    );
    setActiveSheet((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) =>
              r.id === rowId
                ? {
                    ...r,
                    tags: nextTags.length > 0 ? nextTags : undefined,
                  }
                : r
            ),
          }
        : prev
    );
  };

  const handleToggleRowTag = (row: PipelineRow, tag: LeadTag) => {
    const current = row.tags ?? [];
    const exists = current.some(
      (t) => t.label.toLowerCase() === tag.label.toLowerCase()
    );
    const nextTags = exists
      ? current.filter(
          (t) => t.label.toLowerCase() !== tag.label.toLowerCase()
        )
      : [...current, tag];
    void handleUpdateRowTags(row.id, nextTags);
  };

  const handleAddCustomRowTag = (
    row: PipelineRow,
    label: string,
    color: string
  ) => {
    const trimmed = label.trim().slice(0, 32);
    if (!trimmed) return;
    const hex = /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#2563eb';
    const current = row.tags ?? [];
    const existingIdx = current.findIndex(
      (t) => t.label.toLowerCase() === trimmed.toLowerCase()
    );
    let nextTags: LeadTag[];
    if (existingIdx >= 0) {
      nextTags = current.map((t, idx) =>
        idx === existingIdx ? { ...t, label: trimmed, color: hex } : t
      );
    } else {
      const localTagId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `tag_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
          : `tag_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      nextTags = [
        ...current,
        { id: localTagId, label: trimmed, color: hex },
      ];
    }
    setNewRowTagLabel('');
    void handleUpdateRowTags(row.id, nextTags);
  };

  const handleDeleteRow = async (rowId: string) => {
    if (!activeSheet || !canEdit) return;
    const removedIdx = rowIndexById.get(rowId) ?? -1;
    const removedRow = rowById.get(rowId);
    if (removedIdx >= 0 && removedRow) {
      recordHistoryOp(
        { type: 'deleteRows', entries: [{ index: removedIdx, row: removedRow }] },
        'Deleted row'
      );
    }
    setActiveSheet((prev) =>
      prev ? { ...prev, rows: prev.rows.filter((r) => r.id !== rowId) } : prev
    );
    setSummaries((prev) =>
      prev.map((s) =>
        s.id === activeSheet.id
          ? { ...s, rowCount: Math.max(0, s.rowCount - 1) }
          : s
      )
    );
  };

  const handleInsertColumnAt = async (insertIndex: number) => {
    if (!activeSheet || insertingColumn || !isAdmin) return;
    setInsertingColumn(true);
    setError(null);
    try {
      const localColId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `col_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
          : `col_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const col: PipelineColumn = {
        id: localColId,
        label: 'New Column',
        type: 'text',
      };
      recordHistoryOp(
        { type: 'insertColumn', index: insertIndex, column: col },
        `Added column ${col.label}`
      );
      setActiveSheet((prev) => {
        if (!prev) return prev;
        const nextCols = [...prev.columns];
        nextCols.splice(insertIndex, 0, col);
        return {
          ...prev,
          columns: nextCols,
          rows: prev.rows.map((r) => ({
            ...r,
            cells: { ...r.cells, [col.id]: '' },
          })),
        };
      });
      setSummaries((prev) =>
        prev.map((s) =>
          s.id === activeSheet.id ? { ...s, columnCount: s.columnCount + 1 } : s
        )
      );
      setEditingCell(null);
      setEditingColumn({ colId: col.id, label: col.label });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to insert column.');
    } finally {
      setInsertingColumn(false);
    }
  };

  const handleCommitColumnLabel = async (
    col: PipelineColumn,
    nextLabel: string
  ) => {
    if (!activeSheet || !isAdmin) return;
    setEditingColumn(null);
    const trimmed = nextLabel.trim();
    if (!trimmed || trimmed === col.label) return;

    recordHistoryOp(
      {
        type: 'updateColumn',
        colId: col.id,
        before: { ...col, ...(col.options ? { options: [...col.options] } : {}) },
        after: {
          ...col,
          label: trimmed,
          ...(col.options ? { options: [...col.options] } : {}),
        },
      },
      `Renamed column to ${trimmed}`
    );

    setActiveSheet((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.map((c) =>
              c.id === col.id ? { ...c, label: trimmed } : c
            ),
          }
        : prev
    );
  };

  const handleColumnContextMenu = (
    e: ReactMouseEvent<HTMLElement>,
    col: PipelineColumn
  ) => {
    if (!isAdmin) return;
    const tagName = (e.target as HTMLElement).tagName;
    if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
      return;
    }
    e.preventDefault();
    const menuWidth = 192;
    const menuHeight = 196;
    const clampedX = Math.min(e.clientX, window.innerWidth - menuWidth - 8);
    const clampedY = Math.min(e.clientY, window.innerHeight - menuHeight - 8);
    setColumnMenu({
      colId: col.id,
      colLabel: col.label,
      x: Math.max(8, clampedX),
      y: Math.max(8, clampedY),
    });
  };

  const handleSetColumnPermission = (
    colId: string,
    permission: ColumnPermissionMode
  ) => {
    if (!activeSheet || !isAdmin) return;
    setColumnMenu(null);
    const col = activeSheet.columns.find((c) => c.id === colId);
    if (!col) return;
    const currentPermission: ColumnPermissionMode =
      col.permission ?? (col.hidden ? 'hidden' : 'editable');
    if (currentPermission === permission && Boolean(col.hidden) === (permission === 'hidden')) {
      return;
    }
    const nextHidden = permission === 'hidden';
    recordHistoryOp(
      {
        type: 'updateColumn',
        colId: col.id,
        before: { ...col, ...(col.options ? { options: [...col.options] } : {}) },
        after: {
          ...col,
          permission,
          hidden: nextHidden,
          ...(col.options ? { options: [...col.options] } : {}),
        },
      },
      `Set ${col.label} access to ${permission}`
    );
    setActiveSheet((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.map((c) =>
              c.id === colId ? { ...c, permission, hidden: nextHidden } : c
            ),
          }
        : prev
    );
    const label =
      permission === 'editable'
        ? 'Editable'
        : permission === 'readonly'
          ? 'Read-only'
          : 'Hidden';
    showToast(`Column "${col.label}" set to ${label}. Click Save to apply.`);
  };

  const handleSetColumnType = (colId: string, nextType: SheetColumnType) => {
    if (!activeSheet || !isAdmin) return;
    const col = activeSheet.columns.find((c) => c.id === colId);
    if (!col || col.type === nextType) return;
    const assessment = assessColumnTypeConversion(
      activeSheet.rows,
      col.id,
      col.type,
      nextType,
      col.options
    );
    if (assessment.incompatibleCount > 0) {
      setConfiguringColumn(col);
      showToast(
        `${assessment.incompatibleCount} value${assessment.incompatibleCount === 1 ? '' : 's'} may not match ${nextType}. Review in column settings.`
      );
      return;
    }
    recordHistoryOp(
      {
        type: 'updateColumn',
        colId: col.id,
        before: { ...col, ...(col.options ? { options: [...col.options] } : {}) },
        after: {
          ...col,
          type: nextType,
          ...(col.options ? { options: [...col.options] } : {}),
        },
      },
      `Changed ${col.label} type to ${nextType}`
    );
    setActiveSheet((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.map((c) =>
              c.id === colId ? { ...c, type: nextType } : c
            ),
          }
        : prev
    );
  };

  const handleSaveColumnSettings = (updated: PipelineColumn) => {
    if (!activeSheet || !isAdmin) return;
    const before = activeSheet.columns.find((c) => c.id === updated.id);
    if (!before) return;
    recordHistoryOp(
      {
        type: 'updateColumn',
        colId: before.id,
        before: { ...before, ...(before.options ? { options: [...before.options] } : {}) },
        after: { ...updated, ...(updated.options ? { options: [...updated.options] } : {}) },
      },
      `Updated column ${updated.label}`
    );
    setActiveSheet((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.map((c) => (c.id === updated.id ? updated : c)),
          }
        : prev
    );
    setConfiguringColumn(null);
    showToast(`Updated "${updated.label}". Click Save to apply.`);
  };

  const handleApplyMultiSort = (rules: MultiSortRule[]) => {
    if (!activeSheet || !canEdit || rules.length === 0) return;
    const nextRows = multiColumnSortRows(activeSheet.rows, activeSheet.columns, rules);
    recordSheetDelta(
      activeSheet,
      { columns: activeSheet.columns, rows: nextRows },
      `Sorted by ${rules.length} column${rules.length === 1 ? '' : 's'}`
    );
    setActiveSheet((prev) => (prev ? { ...prev, rows: nextRows } : prev));
    setMultiSortRules(rules);
    showToast(`Sorted sheet by ${rules.length} rule${rules.length === 1 ? '' : 's'}. Click Save to apply.`);
  };

  const handleSaveConditionalRules = (rules: ConditionalFormatRule[]) => {
    setConditionalRules(rules);
    if (activeSheet?.id && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(
          `ledgerops.pipeline.conditionalRules.${activeSheet.id}`,
          JSON.stringify(rules)
        );
      } catch {
        // Ignore storage quota failures
      }
    }
    showToast(
      rules.length > 0
        ? `Saved ${rules.length} conditional formatting rule${rules.length === 1 ? '' : 's'}.`
        : 'Cleared conditional formatting rules.'
    );
  };

  const handleDeleteRowsByIds = (rowIds: string[], label: string) => {
    if (!activeSheet || !canEdit || rowIds.length === 0) return;
    const idSet = new Set(rowIds);
    const nextRows = activeSheet.rows.filter((r) => !idSet.has(r.id));
    const removedCount = activeSheet.rows.length - nextRows.length;
    if (removedCount === 0) return;
    recordSheetDelta(
      activeSheet,
      { columns: activeSheet.columns, rows: nextRows },
      label
    );
    setActiveSheet((prev) => (prev ? { ...prev, rows: nextRows } : prev));
    setSummaries((prev) =>
      prev.map((s) =>
        s.id === activeSheet.id
          ? { ...s, rowCount: Math.max(0, s.rowCount - removedCount) }
          : s
      )
    );
    setSelectedRange(null);
    showToast(`${label} (${removedCount}). Click Save to apply.`);
  };

  const handleBulkEditColumn = (colId: string, value: string) => {
    if (!activeSheet || !canEdit || !normalizedRange) return;
    const col = activeSheet.columns.find((c) => c.id === colId);
    if (!col || !canEditCell(col)) {
      showToast('This column is read-only for your role.');
      return;
    }
    const updates: CellBatchUpdate[] = [];
    for (let r = normalizedRange.minRow; r <= normalizedRange.maxRow; r += 1) {
      const row = displayedSheetRows[r];
      if (!row) continue;
      updates.push({ rowId: row.id, colId, value });
    }
    if (updates.length > 0) {
      void handleBatchCellUpdates(updates, `Bulk edited ${col.label}`);
      showToast(`Updated ${updates.length} row${updates.length === 1 ? '' : 's'}. Click Save to apply.`);
    }
  };

  const handleBulkClearSelection = () => {
    if (!activeSheet || !canEdit || !normalizedRange) return;
    const updates: CellBatchUpdate[] = [];
    for (let r = normalizedRange.minRow; r <= normalizedRange.maxRow; r += 1) {
      const row = displayedSheetRows[r];
      if (!row) continue;
      for (let c = normalizedRange.minCol; c <= normalizedRange.maxCol; c += 1) {
        const col = activeSheet.columns[c];
        if (!col || !canEditCell(col)) continue;
        updates.push({ rowId: row.id, colId: col.id, value: '' });
      }
    }
    if (updates.length > 0) {
      void handleBatchCellUpdates(updates, 'Bulk cleared selection');
    }
  };

  const handleDuplicateRowById = (rowId: string) => {
    if (!activeSheet || !canEdit) return;
    const idx = activeSheet.rows.findIndex((r) => r.id === rowId);
    if (idx < 0) return;
    const source = activeSheet.rows[idx];
    const localRowId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `row_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
        : `row_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const clonedRow: PipelineRow = {
      id: localRowId,
      cells: { ...source.cells },
      ...(source.tags ? { tags: source.tags.map((t) => ({ ...t })) } : {}),
      ...(source.wrapping ? { wrapping: { ...source.wrapping } } : {}),
    };
    const nextRows = [
      ...activeSheet.rows.slice(0, idx + 1),
      clonedRow,
      ...activeSheet.rows.slice(idx + 1),
    ];
    recordHistoryOp(
      {
        type: 'insertRows',
        entries: [{ index: idx + 1, row: clonedRow }],
      },
      'Duplicated row'
    );
    setActiveSheet((prev) => (prev ? { ...prev, rows: nextRows } : prev));
    showToast('Row duplicated. Click Save to apply.');
  };

  const handleDeleteColumn = async (colId: string) => {
    if (!activeSheet || !isAdmin) return;
    setColumnMenu(null);
    if (activeSheet.columns.length <= 1) {
      setError('At least one column is required.');
      return;
    }
    setError(null);
    const delIdx = activeSheet.columns.findIndex((c) => c.id === colId);
    const delCol = delIdx >= 0 ? activeSheet.columns[delIdx] : null;
    if (delCol) {
      const values = activeSheet.rows
        .filter((r) => Boolean(r.cells[colId]))
        .map((r) => ({ rowId: r.id, value: r.cells[colId] }));
      const comments = activeSheet.rows
        .filter((r) => Boolean(r.comments?.[colId]?.length))
        .map((r) => ({ rowId: r.id, list: r.comments![colId] }));
      const wrapping = activeSheet.rows
        .filter((r) => r.wrapping?.[colId] !== undefined)
        .map((r) => ({ rowId: r.id, mode: r.wrapping![colId] }));
      recordHistoryOp(
        {
          type: 'deleteColumn',
          index: delIdx,
          column: delCol,
          values,
          ...(comments.length > 0 ? { comments } : {}),
          ...(wrapping.length > 0 ? { wrapping } : {}),
        },
        `Deleted column ${delCol.label}`
      );
    }
    if (editingColumn?.colId === colId) setEditingColumn(null);
    if (editingCell?.colId === colId) setEditingCell(null);
    setActiveSheet((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.filter((c) => c.id !== colId),
            rows: prev.rows.map((r) => {
              const nextCells = { ...r.cells };
              delete nextCells[colId];
              return { ...r, cells: nextCells };
            }),
          }
        : prev
    );
    setSummaries((prev) =>
      prev.map((s) =>
        s.id === activeSheet.id
          ? { ...s, columnCount: Math.max(1, s.columnCount - 1) }
          : s
      )
    );
  };

  const handleExportSheet = (format: 'csv' | 'xlsx') => {
    if (!activeSheet) return;
    setIsExportMenuOpen(false);
    const hasAnyRowTags = activeSheet.rows.some((r) => (r.tags?.length ?? 0) > 0);
    const headers = [
      ...activeSheet.columns.map((c) => c.label),
      ...(hasAnyRowTags ? ['Tags'] : []),
    ];
    const dataRows = activeSheet.rows.map((row) => [
      ...activeSheet.columns.map((col) => row.cells[col.id] ?? ''),
      ...(hasAnyRowTags
        ? [(row.tags ?? []).map((t) => t.label).join(', ')]
        : []),
    ]);
    const worksheet = buildWorksheetWithAutoWidths(headers, dataRows);
    if (format === 'xlsx') {
      // Write genuine Excel formula cells (`{ f, v }`) with cached evaluated results.
      const storeForExport = activeSheetStore;
      for (let r = 0; r < activeSheet.rows.length; r += 1) {
        const row = activeSheet.rows[r];
        for (let c = 0; c < activeSheet.columns.length; c += 1) {
          const col = activeSheet.columns[c];
          const rawVal = row.cells[col.id] ?? '';
          if (!isFormulaInput(rawVal)) continue;
          const addr = XLSX.utils.encode_cell({ r: r + 1, c });
          const computed = storeForExport?.computedColumns.get(col.id)?.get(row.id) ?? '';
          const expr = rawVal.slice(1);
          const asNum = computed !== '' && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(computed) ? Number(computed) : NaN;
          if (Number.isFinite(asNum)) {
            worksheet[addr] = { t: 'n', v: asNum, f: expr };
          } else {
            worksheet[addr] = { t: 's', v: computed, f: expr };
          }
        }
      }
    }
    const workbook = XLSX.utils.book_new();
    const safeSheetTab =
      activeSheet.name.replace(/[\\/?*[\]:]/g, '').trim().slice(0, 31) ||
      'Pipeline';
    XLSX.utils.book_append_sheet(workbook, worksheet, safeSheetTab);

    const fileBase =
      activeSheet.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '') || activeSheet.id;

    if (format === 'csv') {
      const csvText = XLSX.utils.sheet_to_csv(worksheet);
      const blob = new Blob([`\uFEFF${csvText}`], {
        type: 'text/csv;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${fileBase}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } else {
      const xlsxBuffer = XLSX.write(workbook, {
        bookType: 'xlsx',
        type: 'array',
      });
      const blob = new Blob([xlsxBuffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${fileBase}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    }
  };

  const applyImportedData = useCallback(
    async (
      mode: 'append' | 'replace',
      payload: { fileName: string; headers: string[]; rows: string[][] }
    ) => {
      if (!activeSheet || importingSheet) return;
      setImportingSheet(true);
      setError(null);
      setEditingCell(null);
      setEditingColumn(null);
      setColumnMenu(null);

      const makeColId = (label: string, idx: number, used: Set<string>) => {
        const base =
          label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/(^_|_$)/g, '') || `col_${idx + 1}`;
        let candidate = base;
        let suffix = 2;
        while (used.has(candidate)) {
          candidate = `${base}_${suffix}`;
          suffix += 1;
        }
        used.add(candidate);
        return candidate;
      };

      const timestamp = Date.now();
      let nextColumns: PipelineColumn[];
      let nextRows: PipelineRow[];

      if (mode === 'replace') {
        const existingByLabel = new Map<string, PipelineColumn>();
        for (const col of activeSheet.columns) {
          const key = col.label.trim().toLowerCase();
          if (!existingByLabel.has(key)) {
            existingByLabel.set(key, col);
          }
        }
        const usedIds = new Set<string>();
        nextColumns = payload.headers.map((header, idx) => {
          const matched = existingByLabel.get(header.trim().toLowerCase());
          if (matched && !usedIds.has(matched.id)) {
            usedIds.add(matched.id);
            return { ...matched, label: header };
          }
          return {
            id: makeColId(header, idx, usedIds),
            label: header,
            type: 'text',
          };
        });
        nextRows = payload.rows.map((values, rowIdx) => {
          const cells: Record<string, string> = {};
          nextColumns.forEach((col, colIdx) => {
            cells[col.id] = values[colIdx] ?? '';
          });
          return {
            id: `row-imp-${timestamp}-${rowIdx + 1}`,
            cells,
          };
        });
      } else {
        const usedIds = new Set(activeSheet.columns.map((c) => c.id));
        nextColumns = activeSheet.columns.map((c) => ({
          ...c,
          options: c.options ? [...c.options] : undefined,
        }));
        const importColTargets: string[] = payload.headers.map((header, idx) => {
          const normalized = header.trim().toLowerCase();
          const existing = nextColumns.find(
            (c) => c.label.trim().toLowerCase() === normalized
          );
          if (existing) return existing.id;
          const newCol: PipelineColumn = {
            id: makeColId(header, idx, usedIds),
            label: header,
            type: 'text',
          };
          nextColumns.push(newCol);
          return newCol.id;
        });

        const baseRows = activeSheet.rows.map((r) => {
          const cells = { ...r.cells };
          for (const col of nextColumns) {
            if (cells[col.id] === undefined) cells[col.id] = '';
          }
          return {
            id: r.id,
            cells,
            ...(r.tags?.length ? { tags: r.tags } : {}),
          };
        });

        const appendedRows = payload.rows.map((values, rowIdx) => {
          const cells: Record<string, string> = {};
          for (const col of nextColumns) {
            cells[col.id] = '';
          }
          importColTargets.forEach((colId, idx) => {
            cells[colId] = values[idx] ?? '';
          });
          return {
            id: `row-imp-${timestamp}-${rowIdx + 1}`,
            cells,
          };
        });
        nextRows = [...baseRows, ...appendedRows];
      }

      recordSheetDelta(
        activeSheet,
        { columns: nextColumns, rows: nextRows },
        `Imported ${payload.rows.length} rows`
      );
      setPendingImport(null);
      setActiveSheet((prev) =>
        prev ? { ...prev, columns: nextColumns, rows: nextRows } : prev
      );
      setSummaries((prev) =>
        prev.map((s) =>
          s.id === activeSheet.id
            ? {
                ...s,
                rowCount: nextRows.length,
                columnCount: nextColumns.length,
              }
            : s
        )
      );

      showToast(
        `Staged ${payload.rows.length} imported rows. Click Save to persist.`
      );
      setImportingSheet(false);
    },
    [activeSheet, importingSheet, recordSheetDelta]
  );

  const handleImportFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeSheet) return;
    setError(null);
    try {
      const arrayBuffer = await file.arrayBuffer();
      const workbook = XLSX.read(arrayBuffer, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        setError('The selected file does not contain any readable sheets.');
        return;
      }
      const worksheet = workbook.Sheets[firstSheetName];
      const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
        header: 1,
        defval: '',
        raw: false,
      });
      // Preserve Excel/Sheets formulas stored in cell.f during XLSX import
      const refRange = worksheet['!ref'] ? XLSX.utils.decode_range(worksheet['!ref']) : null;
      if (refRange) {
        for (let r = refRange.s.r; r <= refRange.e.r; r += 1) {
          for (let c = refRange.s.c; c <= refRange.e.c; c += 1) {
            const addr = XLSX.utils.encode_cell({ r, c });
            const cellObj = worksheet[addr] as XLSX.CellObject | undefined;
            if (cellObj && typeof cellObj.f === 'string' && cellObj.f.trim()) {
              const rowIdx = r - refRange.s.r;
              const colIdx = c - refRange.s.c;
              const targetRow = rawMatrix[rowIdx];
              if (Array.isArray(targetRow)) {
                targetRow[colIdx] = cellObj.f.startsWith('=') ? cellObj.f : `=${cellObj.f}`;
              }
            }
          }
        }
      }
      const nonEmptyRows = rawMatrix
        .map((row) =>
          Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []
        )
        .filter((row) => row.some((cell) => cell.length > 0));

      if (nonEmptyRows.length === 0) {
        setError('The selected file is empty.');
        return;
      }

      const maxCols = nonEmptyRows.reduce(
        (max, row) => Math.max(max, row.length),
        0
      );
      if (maxCols === 0) {
        setError('No columns found in the selected file.');
        return;
      }

      const rawHeaders = nonEmptyRows[0];
      const headers = Array.from({ length: maxCols }, (_, idx) => {
        const label = (rawHeaders[idx] ?? '').trim();
        return label || `Column ${idx + 1}`;
      });
      const rows = nonEmptyRows.slice(1).map((row) =>
        Array.from({ length: maxCols }, (_, idx) => row[idx] ?? '')
      );

      const parsed = { fileName: file.name, headers, rows };
      if (activeSheet.rows.length === 0) {
        await applyImportedData('replace', parsed);
      } else {
        setPendingImport(parsed);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to parse CSV or Excel file.'
      );
    }
  };

  const handleChangeBoxColor = async (
    sheetId: PipelineCategoryId,
    nextColor: string | null
  ) => {
    const normalized =
      nextColor && nextColor !== 'default' ? nextColor : undefined;
    setSummaries((prev) =>
      prev.map((s) => (s.id === sheetId ? { ...s, color: normalized } : s))
    );
    try {
      await api.updatePipelineSheetMeta(sheetId, { color: nextColor });
      showToast('Box color updated.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update box color.'
      );
      void loadSummaries();
    }
  };

  const handleTogglePinBox = async (item: PipelineSheetSummary) => {
    const nextPinned = !Boolean(item.pinned);
    setSummaries((prev) =>
      prev.map((s) => (s.id === item.id ? { ...s, pinned: nextPinned } : s))
    );
    try {
      await api.updatePipelineSheetMeta(item.id, { pinned: nextPinned });
      showToast(
        nextPinned
          ? `Pinned "${item.name}" to favorites.`
          : `Unpinned "${item.name}".`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update pinned status.'
      );
      void loadSummaries();
    }
  };

  const handleExportAllPipelines = async (format: 'csv' | 'xlsx') => {
    if (exportingAll) return;
    setIsAllExportMenuOpen(false);
    setExportingAll(true);
    setError(null);
    try {
      const { sheets } = await api.exportAllPipelines();
      if (!sheets || sheets.length === 0) {
        setError('No pipeline boxes available to export.');
        return;
      }

      const dateTag = new Date().toISOString().slice(0, 10);

      if (format === 'xlsx') {
        const workbook = XLSX.utils.book_new();
        const usedTabNames = new Set<string>();
        for (const sheet of sheets) {
          const hasSheetRowTags = sheet.rows.some(
            (r) => (r.tags?.length ?? 0) > 0
          );
          const headers = [
            ...sheet.columns.map((c) => c.label),
            ...(hasSheetRowTags ? ['Tags'] : []),
          ];
          const dataRows = sheet.rows.map((row) => [
            ...sheet.columns.map((col) => row.cells[col.id] ?? ''),
            ...(hasSheetRowTags
              ? [(row.tags ?? []).map((t) => t.label).join(', ')]
              : []),
          ]);
          const worksheet = buildWorksheetWithAutoWidths(headers, dataRows);
          const tabName = makeUniqueExcelTabName(sheet.name, usedTabNames);
          XLSX.utils.book_append_sheet(workbook, worksheet, tabName);
        }
        const xlsxBuffer = XLSX.write(workbook, {
          bookType: 'xlsx',
          type: 'array',
        });
        const blob = new Blob([xlsxBuffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `all-pipelines-${dateTag}.xlsx`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      } else {
        const columnLabels: string[] = [];
        const seenLabels = new Set<string>();
        let hasLiteralPipelineCol = false;
        let hasAnyRowTags = false;
        for (const sheet of sheets) {
          if (sheet.rows.some((r) => (r.tags?.length ?? 0) > 0)) {
            hasAnyRowTags = true;
          }
          for (const col of sheet.columns) {
            const label = col.label.trim();
            if (label.toLowerCase() === 'pipeline') {
              hasLiteralPipelineCol = true;
            }
            if (label && !seenLabels.has(label.toLowerCase())) {
              seenLabels.add(label.toLowerCase());
              columnLabels.push(label);
            }
          }
        }
        const pipelineColHeader = hasLiteralPipelineCol
          ? 'Pipeline Box'
          : 'Pipeline';
        const csvHeaders = [
          pipelineColHeader,
          ...columnLabels,
          ...(hasAnyRowTags ? ['Tags'] : []),
        ];
        const csvRows: string[][] = [];

        for (const sheet of sheets) {
          const colIdByLowerLabel = new Map<string, string>();
          for (const col of sheet.columns) {
            const key = col.label.trim().toLowerCase();
            if (!colIdByLowerLabel.has(key)) {
              colIdByLowerLabel.set(key, col.id);
            }
          }
          for (const row of sheet.rows) {
            const values = columnLabels.map((label) => {
              const colId = colIdByLowerLabel.get(label.toLowerCase());
              if (!colId) return '';
              return row.cells[colId] ?? '';
            });
            csvRows.push([
              sheet.name,
              ...values,
              ...(hasAnyRowTags
                ? [(row.tags ?? []).map((t) => t.label).join(', ')]
                : []),
            ]);
          }
        }

        const worksheet = XLSX.utils.aoa_to_sheet([csvHeaders, ...csvRows]);
        const csvText = XLSX.utils.sheet_to_csv(worksheet);
        const blob = new Blob([`\uFEFF${csvText}`], {
          type: 'text/csv;charset=utf-8;',
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `all-pipelines-${dateTag}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to export pipeline data.'
      );
    } finally {
      setExportingAll(false);
    }
  };

  const handleBulkImportFileChange = async (
    e: ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const arrayBuffer = await file.arrayBuffer();
      const workbook = XLSX.read(arrayBuffer, { type: 'array' });
      if (workbook.SheetNames.length === 0) {
        setError('The selected file does not contain any readable sheets.');
        return;
      }

      const parsedTabs: Array<{
        tabName: string;
        headers: string[];
        rows: string[][];
      }> = [];

      for (const tabName of workbook.SheetNames) {
        const worksheet = workbook.Sheets[tabName];
        if (!worksheet) continue;
        const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
          header: 1,
          defval: '',
          raw: false,
        });
        const nonEmptyRows = rawMatrix
          .map((row) =>
            Array.isArray(row)
              ? row.map((cell) => String(cell ?? '').trim())
              : []
          )
          .filter((row) => row.some((cell) => cell.length > 0));

        if (nonEmptyRows.length === 0) continue;
        const maxCols = nonEmptyRows.reduce(
          (max, row) => Math.max(max, row.length),
          0
        );
        if (maxCols === 0) continue;

        const rawHeaders = nonEmptyRows[0];
        const headers = Array.from({ length: maxCols }, (_, idx) => {
          const label = (rawHeaders[idx] ?? '').trim();
          return label || `Column ${idx + 1}`;
        });
        const rows = nonEmptyRows
          .slice(1)
          .map((row) =>
            Array.from({ length: maxCols }, (_, idx) => row[idx] ?? '')
          );
        parsedTabs.push({ tabName, headers, rows });
      }

      if (parsedTabs.length === 0) {
        setError('The selected file does not contain any pipeline data.');
        return;
      }

      const findMatchingSummary = (name: string) => {
        const lower = name.trim().toLowerCase();
        const tabKey = normalizeTabMatchKey(name);
        return summaries.find(
          (s) =>
            s.name.trim().toLowerCase() === lower ||
            (tabKey.length > 0 && normalizeTabMatchKey(s.name) === tabKey)
        );
      };

      if (parsedTabs.length > 1) {
        setPendingBulkImport({
          kind: 'multi',
          fileName: file.name,
          sheets: parsedTabs.map((tab) => {
            const matched = findMatchingSummary(tab.tabName);
            return {
              name: matched ? matched.name : tab.tabName,
              headers: tab.headers,
              rows: tab.rows,
              matchedBoxName: matched ? matched.name : null,
            };
          }),
        });
        return;
      }

      const onlyTab = parsedTabs[0];
      const firstHeaderLower = onlyTab.headers[0]?.trim().toLowerCase() ?? '';
      const hasPipelineColumn =
        (firstHeaderLower === 'pipeline' ||
          firstHeaderLower === 'pipeline box') &&
        onlyTab.headers.length >= 2 &&
        onlyTab.rows.some((r) => (r[0] ?? '').trim().length > 0);

      if (hasPipelineColumn) {
        const grouped = new Map<string, string[][]>();
        for (const row of onlyTab.rows) {
          const groupKey = (row[0] ?? '').trim() || 'Imported Pipeline';
          const list = grouped.get(groupKey) ?? [];
          list.push(row.slice(1));
          grouped.set(groupKey, list);
        }

        const subHeaders = onlyTab.headers.slice(1);
        const multiSheets = Array.from(grouped.entries()).map(
          ([boxName, boxRows]) => {
            const activeIndices = subHeaders
              .map((_, idx) => idx)
              .filter((idx) =>
                boxRows.some((r) => (r[idx] ?? '').trim().length > 0)
              );
            const indicesToUse =
              activeIndices.length > 0
                ? activeIndices
                : subHeaders.map((_, idx) => idx);
            const matched = findMatchingSummary(boxName);
            return {
              name: matched ? matched.name : boxName,
              headers: indicesToUse.map((idx) => subHeaders[idx]),
              rows: boxRows.map((r) => indicesToUse.map((idx) => r[idx] ?? '')),
              matchedBoxName: matched ? matched.name : null,
            };
          }
        );

        setPendingBulkImport({
          kind: 'multi',
          fileName: file.name,
          sheets: multiSheets,
        });
        return;
      }

      const isCsv = file.name.toLowerCase().endsWith('.csv');
      const isGenericSheetName = /^sheet\s*\d*$/i.test(onlyTab.tabName.trim());
      const baseFileName = file.name.replace(/\.(csv|xlsx|xls)$/i, '').trim();
      const suggestedName =
        isCsv || isGenericSheetName
          ? baseFileName || 'Imported Pipeline'
          : onlyTab.tabName.trim();
      const matched = findMatchingSummary(suggestedName);

      setBulkImportNewBoxName(suggestedName);
      if (matched) {
        setBulkImportTargetMode('existing');
        setBulkImportTargetBoxId(matched.id);
      } else {
        setBulkImportTargetMode('new');
        setBulkImportTargetBoxId(summaries[0]?.id ?? '');
      }

      setPendingBulkImport({
        kind: 'single',
        fileName: file.name,
        sheetName: suggestedName,
        headers: onlyTab.headers,
        rows: onlyTab.rows,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to parse CSV or Excel file.'
      );
    }
  };

  const applyBulkImport = async (mode: 'append' | 'replace') => {
    if (!pendingBulkImport || importingAll) return;
    setImportingAll(true);
    setError(null);
    try {
      let payloadSheets: Array<{
        targetSheetId?: string;
        name: string;
        headers: string[];
        rows: string[][];
      }>;

      if (pendingBulkImport.kind === 'multi') {
        payloadSheets = pendingBulkImport.sheets.map((s) => ({
          name: s.name,
          headers: s.headers,
          rows: s.rows,
        }));
      } else {
        if (bulkImportTargetMode === 'new') {
          const boxName =
            bulkImportNewBoxName.trim() || pendingBulkImport.sheetName;
          payloadSheets = [
            {
              targetSheetId: '__new__',
              name: boxName,
              headers: pendingBulkImport.headers,
              rows: pendingBulkImport.rows,
            },
          ];
        } else {
          const targetBox = summaries.find(
            (s) => s.id === bulkImportTargetBoxId
          );
          if (!targetBox) {
            setError('Please select a pipeline box to import into.');
            setImportingAll(false);
            return;
          }
          payloadSheets = [
            {
              targetSheetId: targetBox.id,
              name: targetBox.name,
              headers: pendingBulkImport.headers,
              rows: pendingBulkImport.rows,
            },
          ];
        }
      }

      const result = await api.importPipelines({
        mode,
        sheets: payloadSheets,
      });
      setSummaries(result.summaries);
      setPendingBulkImport(null);
      showToast('Pipeline data imported.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to import pipeline data.'
      );
    } finally {
      setImportingAll(false);
    }
  };

  const handleDeleteBox = async (item: PipelineSheetSummary) => {
    if (deletingBoxId) return;
    setDeletingBoxId(item.id);
    setError(null);
    try {
      await api.deletePipelineSheet(item.id);
      setSummaries((prev) => prev.filter((s) => s.id !== item.id));
      setPendingDeleteBox((curr) => (curr?.id === item.id ? null : curr));
      if (selectedSheetId === item.id) {
        onSelectSheet(null);
      }
      showToast(`Deleted "${item.name}".`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to delete pipeline box.'
      );
    } finally {
      setDeletingBoxId(null);
    }
  };

  const openEditBoxModal = (item: PipelineSheetSummary) => {
    setEditBoxError(null);
    setEditingBox(item);
    setEditBoxName(item.name);
    setEditBoxDescription(item.description ?? '');
    setEditBoxColor(item.color || 'default');
    setEditBoxIcon(item.icon || '');
    setEditBoxIconFileName('');
    setEditBoxTags(item.tags ? item.tags.map((t) => ({ ...t })) : []);
    setNewEditBoxTagLabel('');
    setNewEditBoxTagColor('#2563eb');
  };

  const handleEditBoxIconUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setEditBoxError(null);
    try {
      const processed = await processUploadedIconFile(file);
      setEditBoxIcon(processed);
      setEditBoxIconFileName(file.name);
    } catch (err) {
      setEditBoxError(
        err instanceof Error ? err.message : 'Unable to load icon image.'
      );
    }
  };

  const handleAddEditBoxTag = () => {
    const trimmed = newEditBoxTagLabel.trim().slice(0, 32);
    if (!trimmed) return;
    const hex = /^#[0-9a-fA-F]{6}$/.test(newEditBoxTagColor)
      ? newEditBoxTagColor
      : '#2563eb';
    setEditBoxTags((prev) => {
      const existingIdx = prev.findIndex(
        (t) => t.label.toLowerCase() === trimmed.toLowerCase()
      );
      if (existingIdx >= 0) {
        return prev.map((t, idx) =>
          idx === existingIdx ? { ...t, label: trimmed, color: hex } : t
        );
      }
      return [
        ...prev,
        { id: `tag_${Date.now().toString(36)}`, label: trimmed, color: hex },
      ];
    });
    setNewEditBoxTagLabel('');
  };

  const handleToggleEditBoxTag = (tag: LeadTag) => {
    setEditBoxTags((prev) => {
      const exists = prev.some(
        (t) => t.label.toLowerCase() === tag.label.toLowerCase()
      );
      if (exists) {
        return prev.filter(
          (t) => t.label.toLowerCase() !== tag.label.toLowerCase()
        );
      }
      return [
        ...prev,
        {
          id: tag.id || `tag_${Date.now().toString(36)}`,
          label: tag.label,
          color: tag.color,
        },
      ];
    });
  };

  const handleAddLeadFormTag = () => {
    const trimmed = newLeadTagLabel.trim().slice(0, 32);
    if (!trimmed) return;
    const hex = /^#[0-9a-fA-F]{6}$/.test(newLeadTagColor)
      ? newLeadTagColor
      : '#2563eb';
    setLeadTags((prev) => {
      const existingIdx = prev.findIndex(
        (t) => t.label.toLowerCase() === trimmed.toLowerCase()
      );
      if (existingIdx >= 0) {
        return prev.map((t, idx) =>
          idx === existingIdx ? { ...t, label: trimmed, color: hex } : t
        );
      }
      return [
        ...prev,
        { id: `tag_${Date.now().toString(36)}`, label: trimmed, color: hex },
      ];
    });
    setNewLeadTagLabel('');
  };

  const handleToggleLeadFormTag = (tag: LeadTag) => {
    setLeadTags((prev) => {
      const exists = prev.some(
        (t) => t.label.toLowerCase() === tag.label.toLowerCase()
      );
      if (exists) {
        return prev.filter(
          (t) => t.label.toLowerCase() !== tag.label.toLowerCase()
        );
      }
      return [
        ...prev,
        {
          id: tag.id || `tag_${Date.now().toString(36)}`,
          label: tag.label,
          color: tag.color,
        },
      ];
    });
  };

  const handleSaveBoxEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingBox || savingBoxEdit) return;
    const trimmedName = editBoxName.trim();
    const trimmedDescription = editBoxDescription.trim();
    if (!trimmedName) {
      setEditBoxError('Box title is required.');
      return;
    }

    let resolvedTags = [...editBoxTags];
    const pendingTag = newEditBoxTagLabel.trim().slice(0, 32);
    if (pendingTag) {
      const hex = /^#[0-9a-fA-F]{6}$/.test(newEditBoxTagColor)
        ? newEditBoxTagColor
        : '#2563eb';
      const existingIdx = resolvedTags.findIndex(
        (t) => t.label.toLowerCase() === pendingTag.toLowerCase()
      );
      if (existingIdx >= 0) {
        resolvedTags = resolvedTags.map((t, idx) =>
          idx === existingIdx ? { ...t, label: pendingTag, color: hex } : t
        );
      } else {
        resolvedTags.push({
          id: `tag_${Date.now().toString(36)}`,
          label: pendingTag,
          color: hex,
        });
      }
      setEditBoxTags(resolvedTags);
      setNewEditBoxTagLabel('');
    }

    if (resolvedTags.length === 0) {
      setEditBoxError('At least one tag is required.');
      editBoxTagInputRef.current?.focus();
      return;
    }

    setSavingBoxEdit(true);
    setEditBoxError(null);
    try {
      const colorPayload =
        editBoxColor === 'default' || !editBoxColor ? null : editBoxColor;
      const iconPayload = editBoxIcon ? editBoxIcon : null;
      const updated = await api.updatePipelineSheetMeta(editingBox.id, {
        name: trimmedName,
        description: trimmedDescription,
        color: colorPayload,
        icon: iconPayload,
        tags: resolvedTags,
      });

      setSummaries((prev) =>
        prev.map((s) =>
          s.id === editingBox.id
            ? {
                ...s,
                name: updated.name,
                description: updated.description,
                color: updated.color,
                icon: updated.icon,
                tags: updated.tags,
              }
            : s
        )
      );
      if (activeSheet && activeSheet.id === editingBox.id) {
        setActiveSheet((prev) =>
          prev
            ? {
                ...prev,
                name: updated.name,
                description: updated.description,
                color: updated.color,
                icon: updated.icon,
                tags: updated.tags,
              }
            : prev
        );
      }
      setEditingBox(null);
      showToast(`Saved changes to "${updated.name}".`);
    } catch (err) {
      setEditBoxError(
        err instanceof Error ? err.message : 'Unable to update pipeline box.'
      );
    } finally {
      setSavingBoxEdit(false);
    }
  };

  const handleLeadIconUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLeadFormError(null);
    try {
      const processed = await processUploadedIconFile(file);
      setLeadIconDataUrl(processed);
      setLeadIconFileName(file.name);
    } catch (err) {
      setLeadFormError(
        err instanceof Error ? err.message : 'Unable to load icon image.'
      );
    }
  };

  const handleCreateNewLead = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = leadName.trim();
    const trimmedDescription = leadDescription.trim();
    if (!trimmedName || !trimmedDescription) {
      setLeadFormError('Both Lead Name and Description are required.');
      return;
    }

    let resolvedTags = [...leadTags];
    const pendingTag = newLeadTagLabel.trim().slice(0, 32);
    if (pendingTag) {
      const hex = /^#[0-9a-fA-F]{6}$/.test(newLeadTagColor)
        ? newLeadTagColor
        : '#2563eb';
      const existingIdx = resolvedTags.findIndex(
        (t) => t.label.toLowerCase() === pendingTag.toLowerCase()
      );
      if (existingIdx >= 0) {
        resolvedTags = resolvedTags.map((t, idx) =>
          idx === existingIdx ? { ...t, label: pendingTag, color: hex } : t
        );
      } else {
        resolvedTags.push({
          id: `tag_${Date.now().toString(36)}`,
          label: pendingTag,
          color: hex,
        });
      }
      setLeadTags(resolvedTags);
      setNewLeadTagLabel('');
    }

    if (resolvedTags.length === 0) {
      setLeadFormError('At least one tag is required.');
      leadTagInputRef.current?.focus();
      return;
    }

    setCreatingLead(true);
    setLeadFormError(null);
    try {
      const created = await api.createPipelineSheet({
        name: trimmedName,
        description: trimmedDescription,
        color: leadColor !== 'default' ? leadColor : undefined,
        icon: leadIconDataUrl || undefined,
        tags: resolvedTags,
      });
      setSummaries((prev) => [
        ...prev,
        {
          id: created.id,
          name: created.name,
          description: created.description,
          ...(created.color ? { color: created.color } : {}),
          ...(created.icon ? { icon: created.icon } : {}),
          ...(created.tag ? { tag: created.tag } : {}),
          ...(created.tags?.length ? { tags: created.tags } : {}),
          rowCount: created.rows.length,
          columnCount: created.columns.length,
        },
      ]);
      setLeadName('');
      setLeadDescription('');
      setLeadTags([]);
      setNewLeadTagLabel('');
      setNewLeadTagColor('#2563eb');
      setLeadColor('default');
      setLeadIconDataUrl('');
      setLeadIconFileName('');
      setIsAddLeadModalOpen(false);
      setRecentlyCreatedId(created.id);
      showToast(`Created pipeline "${created.name}".`);
      window.setTimeout(() => {
        setRecentlyCreatedId((curr) => (curr === created.id ? null : curr));
      }, 4000);
    } catch (err) {
      setLeadFormError(
        err instanceof Error ? err.message : 'Unable to create new lead.'
      );
    } finally {
      setCreatingLead(false);
    }
  };

  const totalTableWidth = useMemo(() => {
    if (!activeSheet) return 0;
    const colsSum = activeSheet.columns.reduce(
      (sum, col) => sum + getColumnWidthPx(col),
      0
    );
    return 48 + colsSum + 210 + 48;
  }, [activeSheet]);

  const sheetAvailableTags = useMemo(() => {
    if (!activeSheet) return [];
    const byLabel = new Map<string, LeadTag>();
    for (const row of activeSheet.rows) {
      for (const tag of row.tags ?? []) {
        const key = tag.label.trim().toLowerCase();
        if (key && !byLabel.has(key)) {
          byLabel.set(key, tag);
        }
      }
    }
    return Array.from(byLabel.values());
  }, [activeSheet]);

  const boxAvailableTags = useMemo(() => {
    const byLabel = new Map<string, LeadTag>();
    for (const summary of summaries) {
      for (const tag of summary.tags ?? []) {
        const key = tag.label.trim().toLowerCase();
        if (key && !byLabel.has(key)) {
          byLabel.set(key, tag);
        }
      }
    }
    return Array.from(byLabel.values());
  }, [summaries]);

  const activeColumnFilterCount = useMemo(
    () =>
      Object.values(columnFilters).filter(
        (rule) =>
          rule.selectedValues !== null || rule.condition !== 'none'
      ).length,
    [columnFilters]
  );

  const displayedSheetRows = useMemo(() => {
    if (!activeSheet) return [];
    const filterKey = rowTagFilter.trim().toLowerCase();
    return activeSheet.rows.filter((row) => {
      if (filterKey) {
        const hasTag = (row.tags ?? []).some(
          (t) => t.label.trim().toLowerCase() === filterKey
        );
        if (!hasTag) return false;
      }
      for (const [colId, rule] of Object.entries(columnFilters)) {
        const val = row.cells[colId] ?? '';
        const trimmed = val.trim();
        if (rule.selectedValues !== null) {
          if (!rule.selectedValues.includes(val)) return false;
        }
        if (rule.condition !== 'none') {
          if (rule.condition === 'empty' && trimmed !== '') return false;
          if (rule.condition === 'not_empty' && trimmed === '') return false;
          if (
            rule.condition === 'contains' &&
            !val.toLowerCase().includes(rule.conditionValue.trim().toLowerCase())
          ) {
            return false;
          }
          if (
            rule.condition === 'equals' &&
            trimmed.toLowerCase() !== rule.conditionValue.trim().toLowerCase()
          ) {
            return false;
          }
          if (rule.condition === 'gt' || rule.condition === 'lt') {
            const num = Number(trimmed.replace(/[$,]/g, ''));
            const rhs = Number(rule.conditionValue.trim().replace(/[$,]/g, ''));
            if (Number.isNaN(num) || Number.isNaN(rhs)) return false;
            if (rule.condition === 'gt' && !(num > rhs)) return false;
            if (rule.condition === 'lt' && !(num < rhs)) return false;
          }
        }
      }
      return true;
    });
  }, [activeSheet, rowTagFilter, columnFilters]);

  const displayedViewIndices = useMemo(() => {
    const out = new Int32Array(displayedSheetRows.length);
    for (let i = 0; i < displayedSheetRows.length; i += 1) {
      const idx = rowIndexById.get(displayedSheetRows[i].id);
      out[i] = idx !== undefined ? idx : i;
    }
    return out;
  }, [displayedSheetRows, rowIndexById]);

  const activeFilterColIds = useMemo(() => {
    const set = new Set<string>();
    for (const [colId, rule] of Object.entries(columnFilters)) {
      if (rule.selectedValues !== null || rule.condition !== 'none') {
        set.add(colId);
      }
    }
    return set;
  }, [columnFilters]);

  const handleResizeColumn = useCallback(
    (colId: string, widthPx: number) => {
      setColumnWidths((prev) =>
        prev[colId] === widthPx ? prev : { ...prev, [colId]: widthPx }
      );
      const current = activeSheetRef.current;
      const existingCol = current?.columns.find((c) => c.id === colId);
      if (existingCol && existingCol.width !== widthPx) {
        recordHistoryOp(
          {
            type: 'updateColumn',
            colId,
            before: { ...existingCol },
            after: { ...existingCol, width: widthPx },
          },
          `Resized ${existingCol.label}`
        );
      }
      setActiveSheet((prev) =>
        prev
          ? {
              ...prev,
              columns: prev.columns.map((c) =>
                c.id === colId ? { ...c, width: widthPx } : c
              ),
            }
          : prev
      );
    },
    [recordHistoryOp]
  );

  const handleBatchCellUpdates = useCallback(
    async (updates: CellBatchUpdate[], actionLabel: string) => {
      const sheet = activeSheetRef.current;
      if (!sheet || updates.length === 0 || !canEdit) return;

      const blockedColIds = new Set<string>();
      if (!isAdmin) {
        for (const col of sheet.columns) {
          if (col.permission === 'readonly' || col.permission === 'hidden' || col.hidden) {
            blockedColIds.add(col.id);
          }
        }
      }

      const byRow = new Map<string, Record<string, string>>();
      let changedCount = 0;
      let skippedProtected = 0;
      for (let i = 0; i < updates.length; i += 1) {
        const u = updates[i];
        if (blockedColIds.has(u.colId)) {
          skippedProtected += 1;
          continue;
        }
        const row = rowById.get(u.rowId);
        if (!row) continue;
        if ((row.cells[u.colId] ?? '') === u.value) continue;
        let patch = byRow.get(u.rowId);
        if (!patch) {
          patch = {};
          byRow.set(u.rowId, patch);
        }
        patch[u.colId] = u.value;
        changedCount += 1;
      }
      if (skippedProtected > 0 && changedCount === 0) {
        showToast('Selected cells are read-only for your role.');
      }
      if (changedCount === 0) return;

      const nextRows = sheet.rows.map((row) => {
        const patch = byRow.get(row.id);
        if (!patch) return row;
        return { ...row, cells: { ...row.cells, ...patch } };
      });

      recordSheetDelta(
        sheet,
        { columns: sheet.columns, rows: nextRows },
        actionLabel
      );
      const pendingBatch: Array<{ rowId: string; colId: string; value: string }> = [];
      for (const [rId, patch] of byRow.entries()) {
        for (const [cId, val] of Object.entries(patch)) {
          pendingBatch.push({ rowId: rId, colId: cId, value: val });
        }
      }
      pendingFormulaEditsRef.current = pendingBatch;
      setActiveSheet((prev) => (prev ? { ...prev, rows: nextRows } : prev));
    },
    [canEdit, isAdmin, rowById, recordSheetDelta]
  );

  const normalizedRange = useMemo(() => {
    if (!selectedRange || !activeSheet || displayedSheetRows.length === 0) {
      return null;
    }
    const maxValidRow = displayedSheetRows.length - 1;
    const maxValidCol = Math.max(0, activeSheet.columns.length - 1);
    const ar = Math.min(Math.max(0, selectedRange.anchorRowIdx), maxValidRow);
    const fr = Math.min(Math.max(0, selectedRange.focusRowIdx), maxValidRow);
    const ac = Math.min(Math.max(0, selectedRange.anchorColIdx), maxValidCol);
    const fc = Math.min(Math.max(0, selectedRange.focusColIdx), maxValidCol);
    const minRow = Math.min(ar, fr);
    const maxRow = Math.max(ar, fr);
    const minCol = Math.min(ac, fc);
    const maxCol = Math.max(ac, fc);
    return {
      anchorRowIdx: ar,
      anchorColIdx: ac,
      minRow,
      maxRow,
      minCol,
      maxCol,
      rowCount: maxRow - minRow + 1,
      colCount: maxCol - minCol + 1,
    };
  }, [selectedRange, activeSheet, displayedSheetRows.length]);

  const activeCellInfo = useMemo(() => {
    if (!normalizedRange || !activeSheet) return null;
    const row = displayedSheetRows[normalizedRange.anchorRowIdx];
    const col = activeSheet.columns[normalizedRange.anchorColIdx];
    if (!row || !col) return null;
    const actualRowIdx = rowIndexById.get(row.id);
    const addrStart = formatCellAddress(
      actualRowIdx !== undefined ? actualRowIdx : normalizedRange.anchorRowIdx,
      normalizedRange.anchorColIdx
    );
    let rangeLabel = addrStart;
    if (normalizedRange.rowCount > 1 || normalizedRange.colCount > 1) {
      const endRow = displayedSheetRows[normalizedRange.maxRow];
      const endActualRowIdx = endRow
        ? rowIndexById.get(endRow.id)
        : undefined;
      const startRow = displayedSheetRows[normalizedRange.minRow];
      const startActualRowIdx = startRow
        ? rowIndexById.get(startRow.id)
        : undefined;
      rangeLabel = `${formatCellAddress(
        startActualRowIdx !== undefined ? startActualRowIdx : normalizedRange.minRow,
        normalizedRange.minCol
      )}:${formatCellAddress(
        endActualRowIdx !== undefined ? endActualRowIdx : normalizedRange.maxRow,
        normalizedRange.maxCol
      )}`;
    }
    return { row, col, colIdx: normalizedRange.anchorColIdx, addrStart, rangeLabel };
  }, [normalizedRange, activeSheet, displayedSheetRows, rowIndexById]);

  useEffect(() => {
    if (!activeCellInfo) {
      setBottomCellMenuPanel(null);
    }
  }, [activeCellInfo]);

  const compareCellValues = useCallback(
    (aRaw: string, bRaw: string): number => {
      const a = aRaw.trim();
      const b = bRaw.trim();
      if (!a && !b) return 0;
      if (!a) return 1;
      if (!b) return -1;
      const aNum = Number(a.replace(/[$,]/g, ''));
      const bNum = Number(b.replace(/[$,]/g, ''));
      if (!Number.isNaN(aNum) && !Number.isNaN(bNum)) {
        return aNum - bNum;
      }
      const aDate = Date.parse(a);
      const bDate = Date.parse(b);
      if (
        !Number.isNaN(aDate) &&
        !Number.isNaN(bDate) &&
        /^\d{4}-\d{2}-\d{2}/.test(a) &&
        /^\d{4}-\d{2}-\d{2}/.test(b)
      ) {
        return aDate - bDate;
      }
      return a.toLowerCase().localeCompare(b.toLowerCase());
    },
    []
  );

  const handleSortSheetByColumn = async (
    col: PipelineColumn,
    direction: 'asc' | 'desc'
  ) => {
    if (!activeSheet || savingBottomAction) return;
    setSavingBottomAction(true);
    setBottomCellMenuPanel(null);
    setColumnFilterPopover(null);
    const sortedRows = [...activeSheet.rows].sort((r1, r2) => {
      const v1 = r1.cells[col.id] ?? '';
      const v2 = r2.cells[col.id] ?? '';
      if (!v1.trim() && !v2.trim()) return 0;
      if (!v1.trim()) return 1;
      if (!v2.trim()) return -1;
      const cmp = compareCellValues(v1, v2);
      return direction === 'asc' ? cmp : -cmp;
    });

    recordSheetDelta(
      activeSheet,
      { columns: activeSheet.columns, rows: sortedRows },
      `Sorted by ${col.label}`
    );
    setActiveSheet((prev) => (prev ? { ...prev, rows: sortedRows } : prev));
    setActiveSortSpec({ colId: col.id, dir: direction });
    setSavingBottomAction(false);
  };

  const handleSortRangeByColumn = async (
    col: PipelineColumn,
    direction: 'asc' | 'desc'
  ) => {
    if (
      !activeSheet ||
      !normalizedRange ||
      normalizedRange.rowCount <= 1 ||
      savingBottomAction
    ) {
      return;
    }
    setSavingBottomAction(true);
    setBottomCellMenuPanel(null);
    const rangeRows = displayedSheetRows.slice(
      normalizedRange.minRow,
      normalizedRange.maxRow + 1
    );
    const rangeIdSet = new Set(rangeRows.map((r) => r.id));
    const sortedRange = [...rangeRows].sort((r1, r2) => {
      const v1 = r1.cells[col.id] ?? '';
      const v2 = r2.cells[col.id] ?? '';
      if (!v1.trim() && !v2.trim()) return 0;
      if (!v1.trim()) return 1;
      if (!v2.trim()) return -1;
      const cmp = compareCellValues(v1, v2);
      return direction === 'asc' ? cmp : -cmp;
    });

    let cursor = 0;
    const nextRows = activeSheet.rows.map((row) =>
      rangeIdSet.has(row.id) ? sortedRange[cursor++] : row
    );

    recordSheetDelta(
      activeSheet,
      { columns: activeSheet.columns, rows: nextRows },
      `Sorted range by ${col.label}`
    );
    setActiveSheet((prev) => (prev ? { ...prev, rows: nextRows } : prev));
    setSavingBottomAction(false);
  };

  const handleSetWrappingOnSelection = async (mode: CellWrapMode) => {
    if (!activeSheet || !normalizedRange || savingBottomAction) return;
    setSavingBottomAction(true);
    setBottomCellMenuPanel(null);

    const targetRowIds = new Set<string>();
    for (let r = normalizedRange.minRow; r <= normalizedRange.maxRow; r += 1) {
      const row = displayedSheetRows[r];
      if (row) targetRowIds.add(row.id);
    }
    const targetColIds = activeSheet.columns
      .slice(normalizedRange.minCol, normalizedRange.maxCol + 1)
      .map((c) => c.id);

    const nextRows = activeSheet.rows.map((row) => {
      if (!targetRowIds.has(row.id)) return row;
      const nextWrap: Record<string, CellWrapMode> = {
        ...(row.wrapping ?? {}),
      };
      for (const cid of targetColIds) {
        nextWrap[cid] = mode;
      }
      return { ...row, wrapping: nextWrap };
    });

    recordSheetDelta(
      activeSheet,
      { columns: activeSheet.columns, rows: nextRows },
      `Set cell wrapping to ${mode}`
    );
    setActiveSheet((prev) => (prev ? { ...prev, rows: nextRows } : prev));
    setSavingBottomAction(false);
  };

  const handleAddCellComment = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeSheet || !activeCellInfo || savingBottomAction) return;
    const trimmed = commentDraft.trim().slice(0, 500);
    if (!trimmed) return;
    setSavingBottomAction(true);

    const { row, col } = activeCellInfo;
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const existing = row.comments?.[col.id] ?? [];
    const nextList: CellComment[] = [
      ...existing,
      {
        id: `cmt_${Date.now().toString(36)}`,
        text: trimmed,
        author: 'You',
        createdAt: timestamp,
      },
    ];
    const nextCommentsMap = { ...(row.comments ?? {}), [col.id]: nextList };

    recordHistoryOp(
      {
        type: 'setCellComments',
        rowId: row.id,
        colId: col.id,
        before: existing,
        after: nextList,
      },
      'Added comment'
    );
    setActiveSheet((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) =>
              r.id === row.id ? { ...r, comments: nextCommentsMap } : r
            ),
          }
        : prev
    );
    setCommentDraft('');
    setSavingBottomAction(false);
  };

  const handleDeleteCellComment = async (commentId: string) => {
    if (!activeSheet || !activeCellInfo || savingBottomAction) return;
    setSavingBottomAction(true);
    const { row, col } = activeCellInfo;
    const nextList = (row.comments?.[col.id] ?? []).filter(
      (c) => c.id !== commentId
    );
    const nextCommentsMap = { ...(row.comments ?? {}) };
    if (nextList.length === 0) {
      delete nextCommentsMap[col.id];
    } else {
      nextCommentsMap[col.id] = nextList;
    }

    recordHistoryOp(
      {
        type: 'setCellComments',
        rowId: row.id,
        colId: col.id,
        before: row.comments?.[col.id] ?? [],
        after: nextList,
      },
      'Deleted comment'
    );
    setActiveSheet((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) =>
              r.id === row.id
                ? {
                    ...r,
                    comments:
                      Object.keys(nextCommentsMap).length > 0
                        ? nextCommentsMap
                        : undefined,
                  }
                : r
            ),
          }
        : prev
    );
    setSavingBottomAction(false);
  };

  const handleSaveColumnDropdownOptions = async (nextOptions: string[]) => {
    if (!activeSheet || !activeCellInfo || savingBottomAction) return;
    setSavingBottomAction(true);
    const { col } = activeCellInfo;
    const cleaned = Array.from(
      new Set(nextOptions.map((o) => o.trim()).filter(Boolean))
    );

    recordHistoryOp(
      {
        type: 'updateColumn',
        colId: col.id,
        before: { ...col, ...(col.options ? { options: [...col.options] } : {}) },
        after: {
          ...col,
          ...(cleaned.length > 0 ? { options: cleaned } : { options: undefined }),
        },
      },
      'Updated dropdown options'
    );
    setActiveSheet((prev) =>
      prev
        ? {
            ...prev,
            columns: prev.columns.map((c) =>
              c.id === col.id
                ? { ...c, options: cleaned.length > 0 ? cleaned : undefined }
                : c
            ),
          }
        : prev
    );
    setSavingBottomAction(false);
  };

  const duplicatePreviewStats = useMemo(() => {
    if (!activeSheet || dedupeColIds.size === 0) {
      return { totalInScope: 0, duplicateCount: 0, remainingCount: 0 };
    }
    const scopeRows =
      normalizedRange && normalizedRange.rowCount > 1
        ? displayedSheetRows.slice(
            normalizedRange.minRow,
            normalizedRange.maxRow + 1
          )
        : activeSheet.rows;
    const colIds = Array.from(dedupeColIds);
    const seen = new Set<string>();
    let duplicateCount = 0;
    for (const row of scopeRows) {
      const sig = JSON.stringify(
        colIds.map((cid) => (row.cells[cid] ?? '').trim().toLowerCase())
      );
      if (seen.has(sig)) {
        duplicateCount += 1;
      } else {
        seen.add(sig);
      }
    }
    return {
      totalInScope: scopeRows.length,
      duplicateCount,
      remainingCount: scopeRows.length - duplicateCount,
    };
  }, [
    activeSheet,
    dedupeColIds,
    normalizedRange,
    displayedSheetRows,
  ]);

  const handleConfirmRemoveDuplicates = async () => {
    if (!activeSheet || dedupeColIds.size === 0 || savingBottomAction) return;
    setSavingBottomAction(true);
    const isRangeScope = Boolean(normalizedRange && normalizedRange.rowCount > 1);
    const scopeRowIds = isRangeScope
      ? new Set(
          displayedSheetRows
            .slice(normalizedRange!.minRow, normalizedRange!.maxRow + 1)
            .map((r) => r.id)
        )
      : null;
    const colIds = Array.from(dedupeColIds);
    const seen = new Set<string>();
    const nextRows: PipelineRow[] = [];
    let removed = 0;

    for (const row of activeSheet.rows) {
      if (scopeRowIds && !scopeRowIds.has(row.id)) {
        nextRows.push(row);
        continue;
      }
      const sig = JSON.stringify(
        colIds.map((cid) => (row.cells[cid] ?? '').trim().toLowerCase())
      );
      if (seen.has(sig)) {
        removed += 1;
      } else {
        seen.add(sig);
        nextRows.push(row);
      }
    }

    setRemoveDuplicatesOpen(false);
    setBottomCellMenuPanel(null);
    if (removed === 0) {
      setSavingBottomAction(false);
      return;
    }

    recordSheetDelta(
      activeSheet,
      { columns: activeSheet.columns, rows: nextRows },
      `Removed ${removed} duplicate row${removed === 1 ? '' : 's'}`
    );
    setActiveSheet((prev) => (prev ? { ...prev, rows: nextRows } : prev));
    setSummaries((prev) =>
      prev.map((s) =>
        s.id === activeSheet.id ? { ...s, rowCount: nextRows.length } : s
      )
    );
    setSelectedRange(null);
    showToast(
      `Removed ${removed} duplicate row${removed === 1 ? '' : 's'}. Click Save to persist.`
    );
    setSavingBottomAction(false);
  };

  const handleOpenColumnFilterPopover = (
    col: PipelineColumn,
    triggerEl: HTMLElement
  ) => {
    if (!activeSheet) return;
    if (columnFilterPopover?.colId === col.id) {
      setColumnFilterPopover(null);
      return;
    }
    const rect = triggerEl.getBoundingClientRect();
    const left = Math.min(rect.left, Math.max(12, window.innerWidth - 292));
    const top = Math.min(rect.bottom + 6, window.innerHeight - 360);
    const existing = columnFilters[col.id];
    setColFilterSearch('');
    setColFilterDraftValues(
      existing?.selectedValues ? new Set(existing.selectedValues) : null
    );
    setColFilterDraftCondition(existing?.condition ?? 'none');
    setColFilterDraftConditionValue(existing?.conditionValue ?? '');
    setColumnFilterPopover({
      colId: col.id,
      colLabel: col.label,
      top: Math.max(12, top),
      left,
    });
  };

  const scrollCellIntoView = useCallback(
    (rowIdx: number, colIdx: number) => {
      canvasGridRef.current?.scrollToCell(rowIdx, colIdx);
    },
    []
  );

  const handleReorderColumn = useCallback(
    async (fromIndex: number, gapIndex: number) => {
      const sheet = activeSheetRef.current;
      if (!sheet || !isAdmin) return;
      if (gapIndex === fromIndex || gapIndex === fromIndex + 1) return;
      const targetIndex = gapIndex > fromIndex ? gapIndex - 1 : gapIndex;
      if (
        fromIndex < 0 ||
        fromIndex >= sheet.columns.length ||
        targetIndex < 0 ||
        targetIndex >= sheet.columns.length
      ) {
        return;
      }

      const nextColumns = [...sheet.columns];
      const [movedCol] = nextColumns.splice(fromIndex, 1);
      nextColumns.splice(targetIndex, 0, movedCol);

      recordHistoryOp(
        {
          type: 'moveColumn',
          colId: movedCol.id,
          fromIndex,
          toIndex: targetIndex,
        },
        `Moved column ${movedCol.label}`
      );
      setActiveSheet((prev) =>
        prev ? { ...prev, columns: nextColumns } : prev
      );
      lastSelectedColIndexRef.current = targetIndex;
      if (displayedSheetRows.length > 0) {
        setSelectedRange({
          anchorRowIdx: 0,
          anchorColIdx: targetIndex,
          focusRowIdx: displayedSheetRows.length - 1,
          focusColIdx: targetIndex,
        });
      } else {
        setSelectedEmptyColIdx(targetIndex);
      }
    },
    [displayedSheetRows.length, recordHistoryOp]
  );

  const handleReorderRow = useCallback(
    async (fromIndex: number, gapIndex: number) => {
      const sheet = activeSheetRef.current;
      if (!sheet) return;
      if (gapIndex === fromIndex || gapIndex === fromIndex + 1) return;
      const movedRow = displayedSheetRows[fromIndex];
      if (!movedRow) return;

      let nextRows: PipelineRow[];
      let nextDisplayIndex = gapIndex > fromIndex ? gapIndex - 1 : gapIndex;

      if (displayedSheetRows.length === sheet.rows.length) {
        nextRows = [...sheet.rows];
        const [removed] = nextRows.splice(fromIndex, 1);
        nextRows.splice(nextDisplayIndex, 0, removed);
      } else {
        const remaining = sheet.rows.filter((r) => r.id !== movedRow.id);
        if (gapIndex < displayedSheetRows.length) {
          const anchorId = displayedSheetRows[gapIndex]?.id;
          const insertAt = remaining.findIndex((r) => r.id === anchorId);
          if (insertAt >= 0) {
            nextRows = [
              ...remaining.slice(0, insertAt),
              movedRow,
              ...remaining.slice(insertAt),
            ];
          } else {
            nextRows = [...remaining, movedRow];
          }
        } else {
          const lastDisplayedId =
            displayedSheetRows[displayedSheetRows.length - 1]?.id;
          const afterIdx = remaining.findIndex((r) => r.id === lastDisplayedId);
          if (afterIdx >= 0) {
            nextRows = [
              ...remaining.slice(0, afterIdx + 1),
              movedRow,
              ...remaining.slice(afterIdx + 1),
            ];
          } else {
            nextRows = [...remaining, movedRow];
          }
        }
      }

      const prevRowIdx = sheet.rows.findIndex((r) => r.id === movedRow.id);
      const nextRowIdx = nextRows.findIndex((r) => r.id === movedRow.id);
      if (prevRowIdx >= 0 && nextRowIdx >= 0 && prevRowIdx !== nextRowIdx) {
        recordHistoryOp(
          {
            type: 'moveRow',
            rowId: movedRow.id,
            fromIndex: prevRowIdx,
            toIndex: nextRowIdx,
          },
          'Reordered row'
        );
      }
      setActiveSheet((prev) => (prev ? { ...prev, rows: nextRows } : prev));
      const maxC = Math.max(0, sheet.columns.length - 1);
      nextDisplayIndex = Math.max(
        0,
        Math.min(displayedSheetRows.length - 1, nextDisplayIndex)
      );
      lastSelectedRowIndexRef.current = nextDisplayIndex;
      setSelectedRange({
        anchorRowIdx: nextDisplayIndex,
        anchorColIdx: 0,
        focusRowIdx: nextDisplayIndex,
        focusColIdx: maxC,
      });
    },
    [displayedSheetRows, recordHistoryOp]
  );

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const sheet = activeSheetRef.current;
      if (!sheet) return;

      if (dragColStartRef.current) {
        const start = dragColStartRef.current;
        if (!didDragColRef.current && Math.abs(e.clientX - start.startX) > 5) {
          didDragColRef.current = true;
        }
        if (didDragColRef.current) {
          let gapIndex = sheet.columns.length;
          for (let i = 0; i < sheet.columns.length; i += 1) {
            const el = colHeaderRefs.current.get(sheet.columns[i].id);
            if (!el) continue;
            const rect = el.getBoundingClientRect();
            if (e.clientX < rect.left + rect.width / 2) {
              gapIndex = i;
              break;
            }
          }
          const nextDragCol = { fromIndex: start.fromIndex, gapIndex };
          draggingColRef.current = nextDragCol;
          setDraggingCol(nextDragCol);
        }
      }

      if (dragRowStartRef.current) {
        const start = dragRowStartRef.current;
        if (!didDragRowRef.current && Math.abs(e.clientY - start.startY) > 5) {
          didDragRowRef.current = true;
        }
        if (didDragRowRef.current) {
          let gapIndex = displayedSheetRows.length;
          for (let i = 0; i < displayedSheetRows.length; i += 1) {
            const el = rowRefs.current.get(displayedSheetRows[i].id);
            if (!el) continue;
            const rect = el.getBoundingClientRect();
            if (e.clientY < rect.top + rect.height / 2) {
              gapIndex = i;
              break;
            }
          }
          const nextDragRow = { fromIndex: start.fromIndex, gapIndex };
          draggingRowRef.current = nextDragRow;
          setDraggingRow(nextDragRow);
        }
      }
    };

    const handleMouseUp = () => {
      if (dragColStartRef.current) {
        const start = dragColStartRef.current;
        dragColStartRef.current = null;
        if (didDragColRef.current) {
          const curr = draggingColRef.current;
          draggingColRef.current = null;
          setDraggingCol(null);
          if (curr) {
            void handleReorderColumn(start.fromIndex, curr.gapIndex);
          }
          window.setTimeout(() => {
            didDragColRef.current = false;
          }, 0);
        }
      }

      if (dragRowStartRef.current) {
        const start = dragRowStartRef.current;
        dragRowStartRef.current = null;
        if (didDragRowRef.current) {
          const curr = draggingRowRef.current;
          draggingRowRef.current = null;
          setDraggingRow(null);
          if (curr) {
            void handleReorderRow(start.fromIndex, curr.gapIndex);
          }
          window.setTimeout(() => {
            didDragRowRef.current = false;
          }, 0);
        }
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [displayedSheetRows, handleReorderColumn, handleReorderRow]);

  // Google-Sheets-style keyboard navigation & shortcuts when not actively editing a cell
  useEffect(() => {
    if (
      !selectedSheetId ||
      !activeSheet ||
      editingCell ||
      editingColumn ||
      pendingImport ||
      removeDuplicatesOpen ||
      configuringColumn ||
      dataToolsTab ||
      bulkDeleteConfirmOpen ||
      columnFilterPopover ||
      bottomCellMenuPanel ||
      isAddLeadModalOpen ||
      rowTagPopover ||
      isRowTagFilterOpen ||
      columnMenu ||
      isExportMenuOpen
    ) {
      return;
    }
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable)
      ) {
        return;
      }
      if (e.altKey) return;

      const maxR = displayedSheetRows.length - 1;
      const maxC = activeSheet.columns.length - 1;
      if (maxR < 0 || maxC < 0) return;

      const isArrow =
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight';

      if (isArrow || e.key === 'Tab' || e.key === 'Home' || e.key === 'End') {
        if ((e.metaKey || e.ctrlKey) && !isArrow) return;
        e.preventDefault();

        if (!normalizedRange) {
          setSelectedEmptyColIdx(null);
          setSelectedRange({
            anchorRowIdx: 0,
            anchorColIdx: 0,
            focusRowIdx: 0,
            focusColIdx: 0,
          });
          scrollCellIntoView(0, 0);
          return;
        }

        const anchorR = normalizedRange.anchorRowIdx;
        const anchorC = normalizedRange.anchorColIdx;

        if (e.key === 'Tab') {
          let nr = anchorR;
          let nc = anchorC + (e.shiftKey ? -1 : 1);
          if (nc > maxC) {
            if (nr < maxR) {
              nr += 1;
              nc = 0;
            } else {
              nc = maxC;
            }
          } else if (nc < 0) {
            if (nr > 0) {
              nr -= 1;
              nc = maxC;
            } else {
              nc = 0;
            }
          }
          setSelectedRange({
            anchorRowIdx: nr,
            anchorColIdx: nc,
            focusRowIdx: nr,
            focusColIdx: nc,
          });
          scrollCellIntoView(nr, nc);
          return;
        }

        if (e.key === 'Home' || e.key === 'End') {
          const targetCol = e.key === 'Home' ? 0 : maxC;
          if (e.shiftKey) {
            setSelectedRange((prev) =>
              prev ? { ...prev, focusColIdx: targetCol } : prev
            );
            scrollCellIntoView(selectedRange?.focusRowIdx ?? anchorR, targetCol);
          } else {
            setSelectedRange({
              anchorRowIdx: anchorR,
              anchorColIdx: targetCol,
              focusRowIdx: anchorR,
              focusColIdx: targetCol,
            });
            scrollCellIntoView(anchorR, targetCol);
          }
          return;
        }

        const dr = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        const dc = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        const jumpEdge = e.metaKey || e.ctrlKey;

        if (e.shiftKey) {
          setSelectedRange((prev) => {
            if (!prev) return prev;
            const nextFocusR = jumpEdge
              ? dr < 0
                ? 0
                : dr > 0
                  ? maxR
                  : prev.focusRowIdx
              : Math.min(maxR, Math.max(0, prev.focusRowIdx + dr));
            const nextFocusC = jumpEdge
              ? dc < 0
                ? 0
                : dc > 0
                  ? maxC
                  : prev.focusColIdx
              : Math.min(maxC, Math.max(0, prev.focusColIdx + dc));
            scrollCellIntoView(nextFocusR, nextFocusC);
            return {
              ...prev,
              focusRowIdx: nextFocusR,
              focusColIdx: nextFocusC,
            };
          });
        } else {
          const nr = jumpEdge
            ? dr < 0
              ? 0
              : dr > 0
                ? maxR
                : anchorR
            : Math.min(maxR, Math.max(0, anchorR + dr));
          const nc = jumpEdge
            ? dc < 0
              ? 0
              : dc > 0
                ? maxC
                : anchorC
            : Math.min(maxC, Math.max(0, anchorC + dc));
          setSelectedRange({
            anchorRowIdx: nr,
            anchorColIdx: nc,
            focusRowIdx: nr,
            focusColIdx: nc,
          });
          scrollCellIntoView(nr, nc);
        }
        return;
      }

      if (!normalizedRange || e.metaKey || e.ctrlKey) return;

      if (e.key === 'Enter' || e.key === 'F2') {
        e.preventDefault();
        if (activeCellInfo && canEditCell(activeCellInfo.col)) {
          canvasGridRef.current?.clearClipboardIndicator();
          setEditingCell({
            rowId: activeCellInfo.row.id,
            colId: activeCellInfo.col.id,
            value: activeCellInfo.row.cells[activeCellInfo.col.id] ?? '',
            quickEdit: false,
          });
        } else if (activeCellInfo && canEdit) {
          showToast(`Column "${activeCellInfo.col.label}" is read-only for your role.`);
        }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const updates: CellBatchUpdate[] = [];
        for (let r = normalizedRange.minRow; r <= normalizedRange.maxRow; r += 1) {
          const row = displayedSheetRows[r];
          if (!row) continue;
          for (let c = normalizedRange.minCol; c <= normalizedRange.maxCol; c += 1) {
            const col = activeSheet.columns[c];
            if (!col) continue;
            updates.push({ rowId: row.id, colId: col.id, value: '' });
          }
        }
        if (updates.length > 0) {
          void handleBatchCellUpdates(updates, 'Cleared selected cells');
        }
        canvasGridRef.current?.clearClipboardIndicator();
        return;
      }

      if (e.key === ' ' && activeCellInfo && normalizeColumnType(activeCellInfo.col.type) === 'checkbox') {
        if (!canEditCell(activeCellInfo.col)) {
          if (canEdit) {
            showToast(`Column "${activeCellInfo.col.label}" is read-only for your role.`);
          }
          return;
        }
        e.preventDefault();
        const curr = activeCellInfo.row.cells[activeCellInfo.col.id] ?? '';
        void handleCommitCell(
          activeCellInfo.row,
          activeCellInfo.col.id,
          isCheckboxChecked(curr) ? '' : 'true'
        );
        return;
      }

      if (e.key.length === 1 && activeCellInfo) {
        if (normalizeColumnType(activeCellInfo.col.type) === 'checkbox') {
          return;
        }
        if (!canEditCell(activeCellInfo.col)) {
          if (canEdit) {
            showToast(`Column "${activeCellInfo.col.label}" is read-only for your role.`);
          }
          return;
        }
        e.preventDefault();
        canvasGridRef.current?.clearClipboardIndicator();
        setEditingCell({
          rowId: activeCellInfo.row.id,
          colId: activeCellInfo.col.id,
          value: e.key,
          quickEdit: true,
        });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    selectedSheetId,
    activeSheet,
    normalizedRange,
    selectedRange,
    displayedSheetRows,
    activeCellInfo,
    editingCell,
    editingColumn,
    pendingImport,
    removeDuplicatesOpen,
    configuringColumn,
    dataToolsTab,
    bulkDeleteConfirmOpen,
    columnFilterPopover,
    bottomCellMenuPanel,
    isAddLeadModalOpen,
    rowTagPopover,
    isRowTagFilterOpen,
    columnMenu,
    isExportMenuOpen,
    canEdit,
    canEditCell,
    handleBatchCellUpdates,
    scrollCellIntoView,
  ]);

  const filteredSummaries = useMemo(() => {
    const query = boxSearch.trim().toLowerCase();
    const tagKey = boxTagFilter.trim().toLowerCase();
    const filtered = summaries.filter((item) => {
      if (tagKey) {
        const hasTag = (item.tags ?? []).some(
          (t) => t.label.trim().toLowerCase() === tagKey
        );
        if (!hasTag) return false;
      }
      if (!query) return true;
      return (
        item.name.toLowerCase().includes(query) ||
        (item.description && item.description.toLowerCase().includes(query)) ||
        (item.tags &&
          item.tags.some((t) => t.label.toLowerCase().includes(query)))
      );
    });

    const sorted = [...filtered];
    if (boxSortBy === 'records') {
      sorted.sort((a, b) => b.rowCount - a.rowCount || a.name.localeCompare(b.name));
    } else if (boxSortBy === 'value') {
      sorted.sort(
        (a, b) =>
          (b.totalValue ?? -1) - (a.totalValue ?? -1) ||
          b.rowCount - a.rowCount
      );
    } else if (boxSortBy === 'name') {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    }
    return sorted;
  }, [summaries, boxSearch, boxTagFilter, boxSortBy]);

  const pinnedSummaries = useMemo(
    () => filteredSummaries.filter((item) => Boolean(item.pinned)),
    [filteredSummaries]
  );

  const regularSummaries = useMemo(
    () => filteredSummaries.filter((item) => !item.pinned),
    [filteredSummaries]
  );

  const searchMatches = useMemo(() => {
    if (!activeSheet) return [];
    const rawQuery = findMatchCase ? search : search.toLowerCase();
    const trimmed = findMatchCase ? search.trim() : search.trim().toLowerCase();
    if (!trimmed) return [];
    const query = findMatchWholeCell ? trimmed : (findMatchCase ? search : rawQuery.trim());
    if (!query) return [];
    const matches: Array<{ rowId: string; colId: string }> = [];
    for (const row of activeSheet.rows) {
      for (const col of activeSheet.columns) {
        const raw = row.cells[col.id] ?? '';
        const formatted = formatCellDisplay(raw, col.type);
        const hayRaw = findMatchCase ? raw : raw.toLowerCase();
        const hayFmt = findMatchCase ? formatted : formatted.toLowerCase();
        const matched = findMatchWholeCell
          ? hayRaw === query || hayFmt === query
          : hayRaw.includes(query) || hayFmt.includes(query);
        if (matched) {
          matches.push({ rowId: row.id, colId: col.id });
        }
      }
    }
    return matches;
  }, [activeSheet, search, findMatchCase, findMatchWholeCell]);

  const matchCellKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const m of searchMatches) {
      keys.add(`${m.rowId}:${m.colId}`);
    }
    return keys;
  }, [searchMatches]);

  const activeMatch =
    searchMatches.length > 0
      ? searchMatches[Math.min(activeMatchIdx, searchMatches.length - 1)]
      : null;

  useEffect(() => {
    setActiveMatchIdx(0);
  }, [search, findMatchCase, findMatchWholeCell, activeSheet?.id]);

  useEffect(() => {
    if (!activeMatch || !activeSheet) return;
    const colIdx = activeSheet.columns.findIndex((c) => c.id === activeMatch.colId);
    const viewRowIdx = displayedSheetRows.findIndex((r) => r.id === activeMatch.rowId);
    if (viewRowIdx >= 0 && colIdx >= 0) {
      canvasGridRef.current?.scrollToCell(viewRowIdx, colIdx);
    }
  }, [activeMatch, activeSheet, displayedSheetRows]);

  const replaceMatchString = (source: string): string => {
    if (!search) return source;
    if (findMatchWholeCell) {
      const lhs = findMatchCase ? source : source.toLowerCase();
      const rhs = findMatchCase ? search.trim() : search.trim().toLowerCase();
      return lhs === rhs ? replaceQuery : source;
    }
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, findMatchCase ? 'g' : 'gi');
    return source.replace(regex, () => replaceQuery);
  };

  const handleReplaceCurrentMatch = () => {
    if (!activeSheet || !activeMatch || !canEdit || !search) return;
    const col = activeSheet.columns.find((c) => c.id === activeMatch.colId);
    if (!col) return;
    if (!isAdmin && (col.permission === 'readonly' || col.permission === 'hidden' || col.hidden)) {
      showToast(`Column "${col.label}" is read-only for your role.`);
      return;
    }
    const row = rowById.get(activeMatch.rowId);
    if (!row) return;
    const current = row.cells[col.id] ?? '';
    const nextVal = replaceMatchString(current);
    if (nextVal !== current) {
      void handleCommitCell(row, col.id, nextVal);
    }
    if (searchMatches.length > 1) {
      setActiveMatchIdx((prev) => (prev + 1) % searchMatches.length);
    }
  };

  const handleReplaceAllMatches = () => {
    if (!activeSheet || !canEdit || !search || searchMatches.length === 0) return;
    const updates: CellBatchUpdate[] = [];
    for (const match of searchMatches) {
      const col = activeSheet.columns.find((c) => c.id === match.colId);
      if (!col) continue;
      if (!isAdmin && (col.permission === 'readonly' || col.permission === 'hidden' || col.hidden)) {
        continue;
      }
      const row = rowById.get(match.rowId);
      if (!row) continue;
      const current = row.cells[col.id] ?? '';
      const nextVal = replaceMatchString(current);
      if (nextVal !== current) {
        updates.push({ rowId: row.id, colId: col.id, value: nextVal });
      }
    }
    if (updates.length === 0) {
      showToast('No editable matches found to replace.');
      return;
    }
    void handleBatchCellUpdates(
      updates,
      `Replaced ${updates.length} cell${updates.length === 1 ? '' : 's'}`
    );
    showToast(`Replaced ${updates.length} cell${updates.length === 1 ? '' : 's'}. Click Save to apply.`);
  };

  const effectiveRowHeightPx =
    customRowHeight ??
    (ROW_DENSITY_OPTIONS.find((opt) => opt.id === rowDensity)?.height ?? 38);

  const selectionStats = useMemo(() => {
    if (!activeSheetStore || !normalizedRange) return null;
    return computeSelectionStats(activeSheetStore, displayedViewIndices, normalizedRange);
  }, [activeSheetStore, displayedViewIndices, normalizedRange]);

  const handleStepMatch = (direction: 1 | -1) => {
    if (searchMatches.length === 0) return;
    setActiveMatchIdx((prev) => {
      const len = searchMatches.length;
      return (prev + direction + len) % len;
    });
  };

  const moveSelectionAfterEdit = useCallback(
    (
      rowIndex: number,
      colIndex: number,
      direction: 'down' | 'up' | 'right' | 'left'
    ) => {
      if (!activeSheet) return;
      const maxR = Math.max(0, displayedSheetRows.length - 1);
      const maxC = Math.max(0, activeSheet.columns.length - 1);
      let nr = rowIndex;
      let nc = colIndex;

      if (direction === 'down') {
        nr = Math.min(maxR, rowIndex + 1);
      } else if (direction === 'up') {
        nr = Math.max(0, rowIndex - 1);
      } else if (direction === 'right') {
        if (colIndex < maxC) {
          nc = colIndex + 1;
        } else if (rowIndex < maxR) {
          nr = rowIndex + 1;
          nc = 0;
        }
      } else if (direction === 'left') {
        if (colIndex > 0) {
          nc = colIndex - 1;
        } else if (rowIndex > 0) {
          nr = rowIndex - 1;
          nc = maxC;
        }
      }

      setSelectedRange({
        anchorRowIdx: nr,
        anchorColIdx: nc,
        focusRowIdx: nr,
        focusColIdx: nc,
      });
      scrollCellIntoView(nr, nc);
    },
    [activeSheet, displayedSheetRows.length, scrollCellIntoView]
  );

  const handleCellKeyDown = (
    e: KeyboardEvent<HTMLInputElement>,
    row: PipelineRow,
    colId: string,
    val: string,
    rowIndex: number,
    colIndex: number,
    isQuickEdit?: boolean
  ) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      skipBlurCommitRef.current = true;
      void handleCommitCell(row, colId, val);
      moveSelectionAfterEdit(rowIndex, colIndex, e.shiftKey ? 'up' : 'down');
      canvasGridRef.current?.focusGrid();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      skipBlurCommitRef.current = true;
      void handleCommitCell(row, colId, val);
      moveSelectionAfterEdit(rowIndex, colIndex, e.shiftKey ? 'left' : 'right');
      canvasGridRef.current?.focusGrid();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      skipBlurCommitRef.current = true;
      void handleCommitCell(row, colId, val);
      moveSelectionAfterEdit(rowIndex, colIndex, 'down');
      canvasGridRef.current?.focusGrid();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      skipBlurCommitRef.current = true;
      void handleCommitCell(row, colId, val);
      moveSelectionAfterEdit(rowIndex, colIndex, 'up');
      canvasGridRef.current?.focusGrid();
    } else if (isQuickEdit && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      skipBlurCommitRef.current = true;
      void handleCommitCell(row, colId, val);
      moveSelectionAfterEdit(
        rowIndex,
        colIndex,
        e.key === 'ArrowLeft' ? 'left' : 'right'
      );
      canvasGridRef.current?.focusGrid();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      skipBlurCommitRef.current = true;
      setEditingCell(null);
      canvasGridRef.current?.focusGrid();
    }
  };

  return (
    <>
      {/* VIEW 1: SaaS Pipeline Workspace Directory */}
      <div
        className={`p-3.5 sm:p-6 lg:p-8 max-w-7xl 2xl:max-w-[1600px] mx-auto space-y-5 sm:space-y-6 will-change-transform transition-[transform,opacity] duration-[500ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
          sheetSettled ? 'hidden' : ''
        } ${
          sheetSlideOpen
            ? 'scale-[0.985] opacity-55 pointer-events-none'
            : 'scale-100 opacity-100'
        }`}
      >
        {/* Page Heading */}
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 text-balance">
            Pipeline
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Manage operational workspaces, pin key pipelines, and open any spreadsheet ledger.
          </p>
        </div>

        {/* SaaS Filter, Search, Sort, View & Actions Toolbar */}
        <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1 min-w-0">
            {/* Search Input */}
            <div className="flex items-center h-9 flex-1 sm:max-w-xs md:max-w-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 px-3 gap-2 focus-within:bg-white dark:focus-within:bg-slate-900 focus-within:border-slate-900 dark:focus-within:border-slate-400 transition-colors">
              <Search
                className="h-4 w-4 text-slate-400 dark:text-slate-500 shrink-0 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={boxSearch}
                onChange={(e) => setBoxSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setBoxSearch('');
                  }
                }}
                placeholder="Search pipelines..."
                aria-label="Search pipeline boxes"
                className="h-full w-full text-sm bg-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
              />
              {boxSearch.length > 0 && (
                <button
                  type="button"
                  onClick={() => setBoxSearch('')}
                  aria-label="Clear pipeline search"
                  className="p-0.5 rounded text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 shrink-0"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {/* Tag Filter Dropdown */}
            <div ref={boxTagFilterRef} className="relative shrink-0">
              {(() => {
                const activeFilterTag = boxTagFilter
                  ? boxAvailableTags.find(
                      (t) =>
                        t.label.trim().toLowerCase() ===
                        boxTagFilter.trim().toLowerCase()
                    )
                  : null;
                return (
                  <button
                    type="button"
                    onClick={() => setIsBoxTagFilterOpen((prev) => !prev)}
                    aria-haspopup="listbox"
                    aria-expanded={isBoxTagFilterOpen}
                    aria-label="Filter pipelines by tag"
                    className={`inline-flex items-center justify-between gap-2 h-9 w-full sm:w-auto px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                      boxTagFilter
                        ? 'border-slate-900 dark:border-slate-200 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      {activeFilterTag ? (
                        <span
                          aria-hidden="true"
                          style={{
                            backgroundColor: getTagBadgeStyles(
                              activeFilterTag.color
                            ).dotColor,
                          }}
                          className="h-2 w-2 rounded-full shrink-0"
                        />
                      ) : (
                        <Tag
                          className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate max-w-[130px]">
                        {boxTagFilter || 'All Categories'}
                      </span>
                    </span>
                    <ChevronDown
                      className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500 shrink-0"
                      aria-hidden="true"
                    />
                  </button>
                );
              })()}

              {isBoxTagFilterOpen && (
                <div
                  role="listbox"
                  aria-label="Filter pipelines by tag"
                  className="absolute left-0 mt-1.5 w-56 z-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-xl max-h-64 overflow-y-auto"
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={boxTagFilter === ''}
                    onClick={() => {
                      setBoxTagFilter('');
                      setIsBoxTagFilterOpen(false);
                    }}
                    className={`w-full px-3 py-2 text-left text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                      boxTagFilter === ''
                        ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span>All Categories</span>
                    <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums">
                      {summaries.length}
                    </span>
                  </button>
                  {boxAvailableTags.length === 0 ? (
                    <p className="px-3 py-2 text-[11px] text-slate-400 dark:text-slate-500 border-t border-slate-100 dark:border-slate-800">
                      No categories created yet.
                    </p>
                  ) : (
                    boxAvailableTags.map((tag) => {
                      const isSelected =
                        boxTagFilter.toLowerCase() ===
                        tag.label.toLowerCase();
                      const tagStyle = getTagBadgeStyles(tag.color);
                      const count = summaries.filter((s) =>
                        (s.tags ?? []).some(
                          (t) =>
                            t.label.trim().toLowerCase() ===
                            tag.label.trim().toLowerCase()
                        )
                      ).length;
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            setBoxTagFilter(tag.label);
                            setIsBoxTagFilterOpen(false);
                          }}
                          className={`w-full px-3 py-2 text-left text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                            isSelected
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                              : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                          }`}
                        >
                          <span className="inline-flex items-center gap-2 min-w-0">
                            <span
                              aria-hidden="true"
                              style={{ backgroundColor: tagStyle.dotColor }}
                              className="h-2 w-2 rounded-full shrink-0"
                            />
                            <span className="truncate">{tag.label}</span>
                          </span>
                          <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                            {count}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Sort Dropdown */}
            <div ref={boxSortRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setIsBoxSortOpen((prev) => !prev)}
                aria-haspopup="listbox"
                aria-expanded={isBoxSortOpen}
                aria-label="Sort pipelines"
                className="inline-flex items-center justify-between gap-1.5 h-9 w-full sm:w-auto px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <ArrowUpDown className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                <span>
                  {boxSortBy === 'default'
                    ? 'Sort: Default'
                    : boxSortBy === 'records'
                      ? 'Most Records'
                      : boxSortBy === 'value'
                        ? 'Highest Value'
                        : 'Name A–Z'}
                </span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              </button>

              {isBoxSortOpen && (
                <div
                  role="listbox"
                  aria-label="Sort pipelines"
                  className="absolute left-0 mt-1.5 w-44 z-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-xl"
                >
                  {(
                    [
                      { id: 'default', label: 'Default Order' },
                      { id: 'records', label: 'Most Records' },
                      { id: 'value', label: 'Highest Value' },
                      { id: 'name', label: 'Name A–Z' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="option"
                      aria-selected={boxSortBy === opt.id}
                      onClick={() => {
                        setBoxSortBy(opt.id);
                        setIsBoxSortOpen(false);
                      }}
                      className={`w-full px-3 py-2 text-left text-xs font-medium flex items-center justify-between transition-colors ${
                        boxSortBy === opt.id
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {boxSortBy === opt.id && (
                        <Check className="h-3.5 w-3.5 text-slate-900 dark:text-slate-100" aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right Toolbar Controls: View Switcher + Import / Export / Manage */}
          <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 flex-wrap">
            {/* Grid / List View Switcher */}
            <div
              role="group"
              aria-label="Pipeline view mode"
              className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700/70"
            >
              <button
                type="button"
                onClick={() => setBoxViewMode('grid')}
                aria-pressed={boxViewMode === 'grid'}
                title="Grid view"
                aria-label="Grid view"
                className={`h-8 w-8 rounded-md inline-flex items-center justify-center transition-colors ${
                  boxViewMode === 'grid'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setBoxViewMode('list')}
                aria-pressed={boxViewMode === 'list'}
                title="Table view"
                aria-label="Table view"
                className={`h-8 w-8 rounded-md inline-flex items-center justify-center transition-colors ${
                  boxViewMode === 'list'
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <List className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <span className="h-5 w-px bg-slate-200 dark:bg-slate-700 hidden sm:block" aria-hidden="true" />

            {isAdmin && (
              <>
                <input
                  ref={bulkImportInputRef}
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  onChange={(e) => void handleBulkImportFileChange(e)}
                  className="sr-only"
                />
                <button
                  type="button"
                  disabled={importingAll}
                  onClick={() => {
                    setIsAllExportMenuOpen(false);
                    bulkImportInputRef.current?.click();
                  }}
                  aria-label="Import pipeline data"
                  title="Import CSV or Excel"
                  className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Upload className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                  <span className="hidden sm:inline">Import</span>
                </button>
              </>
            )}

            <div ref={allExportMenuRef} className="relative shrink-0">
              <button
                type="button"
                disabled={exportingAll || summaries.length === 0}
                onClick={() => setIsAllExportMenuOpen((prev) => !prev)}
                aria-haspopup="menu"
                aria-expanded={isAllExportMenuOpen}
                aria-label="Export all pipeline data"
                title="Export all pipelines"
                className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                  isAllExportMenuOpen
                    ? 'border-slate-900 dark:border-slate-200 bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Download className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                <span className="hidden sm:inline">Export</span>
              </button>
              {isAllExportMenuOpen && (
                <div
                  role="menu"
                  aria-label="Export all pipeline options"
                  className="absolute right-0 mt-1.5 w-60 z-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-xl"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleExportAllPipelines('xlsx')}
                    className="w-full px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Export Excel (.xlsx)
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Separate sheet for each pipeline
                    </div>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleExportAllPipelines('csv')}
                    className="w-full px-3 py-2 text-left border-t border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                  >
                    <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
                      Export Combined CSV (.csv)
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      All pipelines in one file
                    </div>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setIsAllExportMenuOpen(false);
                setGmailSyncOpen(true);
              }}
              aria-label="Sync pipelines with Gmail"
              title="Gmail Sync & Chrome Extension Setup"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Mail className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span className="hidden sm:inline">Gmail Sync</span>
            </button>

            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setIsAllExportMenuOpen(false);
                  setIsEditBoxesMode((prev) => !prev);
                }}
                aria-pressed={isEditBoxesMode}
                aria-label={
                  isEditBoxesMode
                    ? 'Exit manage mode'
                    : 'Manage pipelines'
                }
                title={
                  isEditBoxesMode
                    ? 'Exit manage mode'
                    : 'Edit or delete pipelines'
                }
                className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  isEditBoxesMode
                    ? 'border-slate-900 dark:border-slate-100 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{isEditBoxesMode ? 'Done' : 'Manage'}</span>
              </button>
            )}
          </div>
        </div>

        {isEditBoxesMode && (
          <div className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 px-4 py-2.5 shadow-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-medium min-w-0">
              <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Manage mode active — edit or delete any pipeline workspace below.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setIsEditBoxesMode(false)}
              className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
            >
              Done
            </button>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-900 px-5 py-4 flex items-center justify-between gap-4 shadow-xs">
            <p className="text-sm text-red-700 dark:text-red-400">{error}</p>
            <button
              type="button"
              onClick={() => void loadSummaries()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reload</span>
            </button>
          </div>
        )}

        {loadingSummaries ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div
                key={idx}
                className="h-40 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 animate-pulse"
              />
            ))}
          </div>
        ) : (boxSearch.trim().length > 0 || boxTagFilter.trim().length > 0) &&
          filteredSummaries.length === 0 ? (
          <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 py-12 text-center shadow-xs">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {boxTagFilter && boxSearch.trim()
                ? `No pipelines match "${boxSearch.trim()}" in "${boxTagFilter}"`
                : boxTagFilter
                  ? `No pipelines found in "${boxTagFilter}"`
                  : `No pipelines match "${boxSearch.trim()}"`}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Try adjusting your search or category filter, or clear all filters.
            </p>
            <button
              type="button"
              onClick={() => {
                setBoxSearch('');
                setBoxTagFilter('');
              }}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              Clear filters
            </button>
          </div>
        ) : (() => {
          const openNewPipelineModal = () => {
            setLeadFormError(null);
            setLeadTags([]);
            setNewLeadTagLabel('');
            setNewLeadTagColor('#2563eb');
            setLeadColor('default');
            setLeadIconDataUrl('');
            setLeadIconFileName('');
            setIsAddLeadModalOpen(true);
          };

          const formatValue = (value?: number) => {
            if (value === undefined) return '—';
            return new Intl.NumberFormat('en-US', {
              style: 'currency',
              currency: 'USD',
              notation: value >= 1_000_000 ? 'compact' : 'standard',
              maximumFractionDigits: value >= 1_000_000 ? 2 : 0,
            }).format(value);
          };

          const renderPipelineCard = (item: PipelineSheetSummary) => {
            const uploadedIconUrl =
              item.icon && item.icon.startsWith('data:image/')
                ? item.icon
                : null;
            const builtInIconMeta =
              !uploadedIconUrl && item.icon !== 'none'
                ? CATEGORY_ICON_MAP[item.id] ?? null
                : null;
            const BuiltInIcon = builtInIconMeta?.icon ?? Layers;
            const isJustCreated = recentlyCreatedId === item.id;
            const appearance = getBoxCardAppearance(item.color);
            const isColorMenuOpen = colorPopoverSheetId === item.id;
            const hasCustomColor = Boolean(item.color && item.color !== 'default');
            const isDeletingThis = deletingBoxId === item.id;
            const isPinned = Boolean(item.pinned);
            const categoryLabel =
              item.tags && item.tags.length > 0
                ? item.tags.map((t) => t.label).slice(0, 2).join(', ')
                : item.tag || 'General';
            const extraTagCount =
              item.tags && item.tags.length > 2 ? item.tags.length - 2 : 0;

            const handleBoxActivate = () => {
              if (isEditBoxesMode) {
                openEditBoxModal(item);
              } else {
                onSelectSheet(item.id, item.name);
              }
            };

            return (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                onClick={handleBoxActivate}
                onContextMenu={(e) => {
                  if (isEditBoxesMode) return;
                  e.preventDefault();
                  setColorPopoverSheetId(item.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleBoxActivate();
                  }
                }}
                style={appearance.customStyle}
                className={`group/card relative text-left rounded-xl border p-5 transition-[transform,box-shadow,border-color,background-color] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-1 hover:shadow-[0_14px_28px_-10px_rgba(15,23,42,0.14),0_4px_12px_-4px_rgba(15,23,42,0.06)] dark:hover:shadow-[0_16px_32px_-10px_rgba(0,0,0,0.6),0_4px_12px_-4px_rgba(0,0,0,0.4)] active:translate-y-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-200 flex flex-col justify-between min-h-[144px] ${
                  appearance.cardClass
                } ${isColorMenuOpen ? 'z-30' : ''} ${
                  isEditBoxesMode
                    ? 'hover:border-slate-900 dark:hover:border-slate-300 ring-1 ring-slate-200 dark:ring-slate-700'
                    : ''
                } ${
                  isJustCreated
                    ? 'ring-2 ring-blue-500/40 dark:ring-blue-400/40'
                    : ''
                } ${isDeletingThis ? 'opacity-50 pointer-events-none' : ''}`}
              >
                {/* Top Row: Uniform Icon Tile + Actions */}
                <div className="flex items-start justify-between gap-2 w-full">
                  <div className="h-9 w-9 rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-center shrink-0">
                    {uploadedIconUrl ? (
                      <img
                        src={uploadedIconUrl}
                        alt=""
                        className="h-5 w-5 rounded object-contain shrink-0"
                      />
                    ) : (
                      <BuiltInIcon
                        className={`h-[18px] w-[18px] shrink-0 ${
                          builtInIconMeta?.colorClass ?? 'text-slate-600 dark:text-slate-300'
                        }`}
                        aria-hidden="true"
                      />
                    )}
                  </div>

                  <div
                    className="flex items-center gap-0.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    {!isEditBoxesMode ? (
                      <>
                        <div className="relative">
                          <button
                            type="button"
                            onClick={() =>
                              setColorPopoverSheetId((prev) =>
                                prev === item.id ? null : item.id
                              )
                            }
                            title="Change card tint"
                            aria-label={`Change color for ${item.name}`}
                            className={`h-7 w-7 rounded-md inline-flex items-center justify-center text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-opacity ${
                              isColorMenuOpen
                                ? 'opacity-100'
                                : 'opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100'
                            }`}
                          >
                            <Palette className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>

                          {isColorMenuOpen && (
                            <div
                              role="dialog"
                              aria-label={`Choose color for ${item.name}`}
                              className="absolute right-0 top-8 z-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 shadow-xl flex items-center gap-2.5"
                            >
                              <label
                                title="Select card color"
                                className="h-7 w-7 rounded-md border border-slate-300 dark:border-slate-600 cursor-pointer shrink-0 overflow-hidden hover:scale-105 transition-transform"
                                style={
                                  appearance.customSwatchHex
                                    ? { backgroundColor: appearance.customSwatchHex }
                                    : {
                                        background:
                                          'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ef4444)',
                                      }
                                }
                              >
                                <input
                                  type="color"
                                  value={appearance.customSwatchHex ?? '#3b82f6'}
                                  onChange={(e) =>
                                    void handleChangeBoxColor(item.id, e.target.value)
                                  }
                                  aria-label={`Pick color for ${item.name}`}
                                  className="sr-only"
                                />
                              </label>
                              {hasCustomColor && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void handleChangeBoxColor(item.id, null);
                                    setColorPopoverSheetId(null);
                                  }}
                                  className="px-2 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                                >
                                  Reset
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleTogglePinBox(item)}
                          title={isPinned ? 'Unpin favorite' : 'Pin to favorites'}
                          aria-label={
                            isPinned
                              ? `Unpin ${item.name}`
                              : `Pin ${item.name} to favorites`
                          }
                          aria-pressed={isPinned}
                          className={`h-7 w-7 rounded-md inline-flex items-center justify-center transition-all ${
                            isPinned
                              ? 'text-amber-500 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                              : 'text-slate-400 dark:text-slate-500 opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 hover:text-amber-500 dark:hover:text-amber-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <Star
                            className={`h-3.5 w-3.5 ${isPinned ? 'fill-current' : ''}`}
                            aria-hidden="true"
                          />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditBoxModal(item)}
                          title={`Edit ${item.name}`}
                          aria-label={`Edit ${item.name}`}
                          className="h-7 w-7 rounded-md inline-flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDeleteBox(item)}
                          title={`Delete ${item.name}`}
                          aria-label={`Delete ${item.name}`}
                          className="h-7 w-7 rounded-md inline-flex items-center justify-center text-red-500 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/60 transition-colors"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Middle Row: Aligned Title + Live Value */}
                <div className="mt-3.5 min-w-0 w-full flex-1 flex items-center">
                  <div className="flex items-center justify-between gap-2 w-full">
                    <h3 className="text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100 truncate">
                      {item.name}
                    </h3>
                    {item.totalValue !== undefined && item.totalValue > 0 && (
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums shrink-0">
                        {formatValue(item.totalValue)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Bottom Footer: Clean Unboxed Metadata + Subtle Hover Open Affordance */}
                <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 min-w-0 truncate tabular-nums">
                    <span className="truncate font-medium text-slate-600 dark:text-slate-300">
                      {categoryLabel}
                      {extraTagCount > 0 ? ` +${extraTagCount}` : ''}
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                      ·
                    </span>
                    <span className="shrink-0">
                      {item.rowCount} {item.rowCount === 1 ? 'record' : 'records'}
                    </span>
                    {item.accessLevel && (
                      <>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                          ·
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setAccessModalPipeline(item);
                          }}
                          title="View pipeline details & sharing"
                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-blue-50 hover:text-blue-700 dark:hover:bg-blue-950/50 dark:hover:text-blue-300 transition-colors"
                        >
                          {item.accessLevel}
                        </button>
                      </>
                    )}
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500 group-hover/card:text-blue-600 dark:group-hover/card:text-blue-400 transition-colors shrink-0">
                    <span className="hidden xl:inline opacity-0 -translate-x-1 group-hover/card:opacity-100 group-hover/card:translate-x-0 transition-all duration-150">
                      Open
                    </span>
                    <ArrowRight
                      className="h-3.5 w-3.5 transition-transform duration-150 group-hover/card:translate-x-0.5"
                      aria-hidden="true"
                    />
                  </span>
                </div>
              </div>
            );
          };

          const createPipelineGhostCard = !boxSearch.trim() && !boxTagFilter.trim() && (
            <button
              type="button"
              onClick={openNewPipelineModal}
              className="group text-left rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white/50 dark:bg-slate-900/40 hover:bg-white dark:hover:bg-slate-900 hover:border-blue-500 dark:hover:border-blue-400 p-5 transition-[transform,box-shadow,border-color,background-color] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-1 hover:shadow-[0_12px_24px_-10px_rgba(37,99,235,0.16)] active:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-200 flex flex-col justify-between min-h-[144px]"
            >
              <div className="h-9 w-9 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 group-hover:border-blue-400 group-hover:bg-blue-50 dark:group-hover:bg-blue-950/40 flex items-center justify-center transition-colors">
                <Plus
                  className="h-4 w-4 text-slate-500 dark:text-slate-400 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors"
                  aria-hidden="true"
                />
              </div>
              <div>
                <p className="text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-400 transition-colors">
                  New Pipeline
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Create a custom workspace and spreadsheet ledger.
                </p>
              </div>
            </button>
          );

          if (boxViewMode === 'list') {
            return (
              <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04),0_4px_12px_-4px_rgba(15,23,42,0.04)]">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/50 text-xs font-medium text-slate-500 dark:text-slate-400">
                        <th className="py-3 pl-4 pr-2 w-10">
                          <span className="sr-only">Pin</span>
                        </th>
                        <th className="py-3 px-3">Pipeline</th>
                        <th className="py-3 px-4">Category</th>
                        <th className="py-3 px-4 text-right">Records</th>
                        <th className="py-3 px-4 text-right">Fields</th>
                        <th className="py-3 px-4 text-right">Tracked Value</th>
                        <th className="py-3 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                      {[...pinnedSummaries, ...regularSummaries].map((item) => {
                        const uploadedIconUrl =
                          item.icon && item.icon.startsWith('data:image/')
                            ? item.icon
                            : null;
                        const builtInIconMeta =
                          !uploadedIconUrl && item.icon !== 'none'
                            ? CATEGORY_ICON_MAP[item.id] ?? null
                            : null;
                        const BuiltInIcon = builtInIconMeta?.icon ?? Layers;
                        const isPinned = Boolean(item.pinned);
                        const categoryLabel =
                          item.tags && item.tags.length > 0
                            ? item.tags.map((t) => t.label).slice(0, 2).join(', ')
                            : item.tag || 'General';

                        return (
                          <tr
                            key={item.id}
                            onClick={() =>
                              isEditBoxesMode
                                ? openEditBoxModal(item)
                                : onSelectSheet(item.id, item.name)
                            }
                            className="group/row hover:bg-slate-50/90 dark:hover:bg-slate-800/45 transition-colors cursor-pointer"
                          >
                            <td
                              className="py-3 pl-4 pr-2"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => void handleTogglePinBox(item)}
                                aria-label={
                                  isPinned ? `Unpin ${item.name}` : `Pin ${item.name}`
                                }
                                aria-pressed={isPinned}
                                className={`h-7 w-7 rounded-md inline-flex items-center justify-center transition-colors ${
                                  isPinned
                                    ? 'text-amber-500 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                                    : 'text-slate-300 dark:text-slate-600 hover:text-amber-500 dark:hover:text-amber-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                                }`}
                              >
                                <Star
                                  className={`h-3.5 w-3.5 ${isPinned ? 'fill-current' : ''}`}
                                  aria-hidden="true"
                                />
                              </button>
                            </td>
                            <td className="py-3 px-3">
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="h-8 w-8 rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-center shrink-0">
                                  {uploadedIconUrl ? (
                                    <img
                                      src={uploadedIconUrl}
                                      alt=""
                                      className="h-4 w-4 rounded object-contain"
                                    />
                                  ) : (
                                    <BuiltInIcon
                                      className={`h-4 w-4 ${
                                        builtInIconMeta?.colorClass ??
                                        'text-slate-600 dark:text-slate-300'
                                      }`}
                                      aria-hidden="true"
                                    />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                                    {item.name}
                                  </p>
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {categoryLabel}
                            </td>
                            <td className="py-3 px-4 text-right text-sm font-medium text-slate-800 dark:text-slate-200 tabular-nums">
                              {item.rowCount}
                            </td>
                            <td className="py-3 px-4 text-right text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                              {item.columnCount}
                            </td>
                            <td className="py-3 px-4 text-right text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums whitespace-nowrap">
                              {formatValue(item.totalValue)}
                            </td>
                            <td
                              className="py-3 px-4 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {isEditBoxesMode ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => openEditBoxModal(item)}
                                    aria-label={`Edit ${item.name}`}
                                    className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPendingDeleteBox(item)}
                                    aria-label={`Delete ${item.name}`}
                                    className="p-1.5 rounded-md text-red-500 hover:bg-red-50 dark:hover:bg-red-950/50"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setAccessModalPipeline(item)}
                                    title="View pipeline details & sharing"
                                    className="px-2 py-0.5 text-[11px] font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                                  >
                                    {item.accessLevel || 'Access'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onSelectSheet(item.id, item.name)}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 group-hover/row:text-blue-600 dark:group-hover/row:text-blue-400 transition-colors"
                                  >
                                    <span>Open</span>
                                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          }

          return (
            <div className="space-y-6">
              {/* Pinned Favorites Section */}
              {pinnedSummaries.length > 0 && (
                <section aria-label="Pinned pipelines" className="space-y-3">
                  <div className="flex items-center gap-2">
                    <Star
                      className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400 fill-current shrink-0"
                      aria-hidden="true"
                    />
                    <h2 className="text-xs font-semibold text-slate-600 dark:text-slate-300 tracking-tight">
                      Pinned Favorites
                    </h2>
                    <span className="text-xs text-slate-400 dark:text-slate-500 tabular-nums">
                      · {pinnedSummaries.length}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
                    {pinnedSummaries.map(renderPipelineCard)}
                  </div>
                </section>
              )}

              {/* All / Remaining Pipelines Grid */}
              <section aria-label="All pipelines" className="space-y-3">
                {pinnedSummaries.length > 0 && (
                  <div className="flex items-center gap-2">
                    <h2 className="text-xs font-semibold text-slate-600 dark:text-slate-300 tracking-tight">
                      All Pipelines
                    </h2>
                    <span className="text-xs text-slate-400 dark:text-slate-500 tabular-nums">
                      · {regularSummaries.length}
                    </span>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
                  {regularSummaries.map(renderPipelineCard)}
                  {createPipelineGhostCard}
                </div>
              </section>
            </div>
          );
        })()}
      </div>

      {/* VIEW 2: Bottom-to-Top Spreadsheet Overlay Covering Main Workspace Area */}
      {selectedSheetId && (
        <div
          className={
            sheetSettled
              ? 'relative z-20 w-full min-h-[calc(100vh-4rem)] bg-slate-50 dark:bg-slate-950'
              : `fixed top-16 bottom-0 right-0 z-20 overflow-hidden left-0 transition-[left] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  desktopSidebarOpen ? 'md:left-[260px]' : 'md:left-[68px]'
                }`
          }
        >
          {!sheetSettled && (
            <div
              key="sheet-backdrop"
              aria-hidden="true"
              className={`absolute inset-0 bg-slate-900/20 dark:bg-black/50 transition-opacity duration-[500ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
                sheetSlideOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
              }`}
            />
          )}
          <div
            key="sheet-surface"
            role="region"
            aria-label={activeSheet?.name ?? 'Pipeline spreadsheet'}
            className={
              sheetSettled
                ? 'w-full min-h-[calc(100vh-4rem)] bg-slate-50 dark:bg-slate-950'
                : `relative z-10 h-full w-full bg-slate-50 dark:bg-slate-950 shadow-[0_-16px_42px_-8px_rgba(15,23,42,0.22),0_-4px_14px_-2px_rgba(15,23,42,0.10)] dark:shadow-[0_-18px_46px_-8px_rgba(0,0,0,0.7)] overflow-hidden will-change-transform transform-gpu transition-transform duration-[500ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
                    sheetSlideOpen
                      ? 'translate-y-0'
                      : 'translate-y-full pointer-events-none'
                  }`
            }
          >
            <div
              style={
                !sheetSettled && closeScrollOffset > 0
                  ? { marginTop: `-${closeScrollOffset}px` }
                  : undefined
              }
              className="min-h-full w-full flex flex-col bg-white dark:bg-slate-900"
            >
              {/* Compact Sheet Title Strip */}
              <div className="px-4 sm:px-6 py-3 flex items-center justify-between gap-4 bg-white dark:bg-slate-900">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={handleCloseSheetOverlay}
                    title="Back to pipelines"
                    aria-label="Back to pipelines"
                    className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shrink-0"
                  >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <div className="min-w-0">
                    <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100 truncate leading-tight">
                      {activeSheet?.name ?? 'Loading...'}
                    </h1>
                    {activeSheet &&
                      (activeSheet.description || activeColumnFilterCount > 0 || rowTagFilter) && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {activeSheet.description && <span>{activeSheet.description}</span>}
                          {(activeColumnFilterCount > 0 || rowTagFilter) && (
                            <>
                              {activeSheet.description && (
                                <span aria-hidden="true" className="mx-1.5">·</span>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setColumnFilters({});
                                  setRowTagFilter('');
                                }}
                                className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
                              >
                                Clear filters
                              </button>
                            </>
                          )}
                        </p>
                      )}
                  </div>
                </div>

                {!canEdit && (
                  <span
                    className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap shrink-0"
                    title="Your role has read-only access to this sheet"
                  >
                    <Lock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                    <span>Read-only</span>
                  </span>
                )}
              </div>

              {/* Hidden file input for CSV / Excel import */}
              {isAdmin && (
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  onChange={(e) => void handleImportFileChange(e)}
                  className="sr-only"
                />
              )}

              {/* Manual Save, Discard & Unsaved Controls (portaled into top header bar) */}
              {canEdit &&
                (() => {
                  const saveControls = (
                    <div className="inline-flex items-center gap-1.5 shrink-0">
                      {isSheetDirty && (
                        <span
                          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 h-9 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/50 text-xs font-medium text-amber-800 dark:text-amber-300 tabular-nums whitespace-nowrap"
                          title="Unsaved local changes"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                          {pendingChangeCount} unsaved
                        </span>
                      )}
                      {isSheetDirty && (
                        <button
                          type="button"
                          disabled={dirtyTracker.saving}
                          onClick={handleDiscardChanges}
                          title="Discard unsaved changes"
                          aria-label="Discard unsaved changes"
                          className="inline-flex items-center gap-1.5 h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span className="hidden md:inline">Discard</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!activeSheet || !isSheetDirty || dirtyTracker.saving}
                        onClick={() => void handleSaveSheetChanges()}
                        title={isSheetDirty ? 'Save changes (Ctrl+S)' : 'All changes saved'}
                        aria-label="Save sheet changes"
                        className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                          isSheetDirty
                            ? 'btn-brand-primary'
                            : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-400 dark:text-slate-500 opacity-75'
                        }`}
                      >
                        <Save className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{dirtyTracker.saving ? 'Saving...' : isSheetDirty ? 'Save' : 'Saved'}</span>
                      </button>
                    </div>
                  );
                  return headerActionsContainer
                    ? createPortal(saveControls, headerActionsContainer)
                    : saveControls;
                })()}

              {/* Unified Spreadsheet Toolbar & Synchronized Active Cell Bar */}
              <SpreadsheetToolbar
                columns={activeSheet?.columns ?? []}
                availableTags={sheetAvailableTags}
                activeFilterColCount={activeColumnFilterCount}
                rowTagFilter={rowTagFilter}
                onRowTagFilterChange={setRowTagFilter}
                onClearAllFilters={() => {
                  setRowTagFilter('');
                  setColumnFilters({});
                }}
                onOpenColumnFilter={handleOpenColumnFilterPopover}
                sortColId={activeSortSpec?.colId ?? null}
                sortDir={activeSortSpec?.dir ?? null}
                onSortByColumn={(col, dir) => void handleSortSheetByColumn(col, dir)}
                search={search}
                onSearchChange={setSearch}
                matchCount={searchMatches.length}
                activeMatchIndex={activeMatchIdx}
                onPrevMatch={() => handleStepMatch(-1)}
                onNextMatch={() => handleStepMatch(1)}
                findReplaceOpen={findReplaceOpen}
                onToggleFindReplace={() => setFindReplaceOpen((prev) => !prev)}
                canUndo={historyStack.undo.length > 0}
                canRedo={historyStack.redo.length > 0}
                undoLabel={
                  historyStack.undo[historyStack.undo.length - 1]?.label ?? ''
                }
                redoLabel={
                  historyStack.redo[historyStack.redo.length - 1]?.label ?? ''
                }
                onUndo={handleUndo}
                onRedo={handleRedo}
                frozenColumnCount={frozenColumnCount}
                onSetFrozenColumnCount={setFrozenColumnCount}
                rowDensity={rowDensity}
                onSetRowDensity={(density) => {
                  setRowDensity(density);
                  setCustomRowHeight(null);
                }}
                isAdmin={isAdmin}
                canEdit={canEdit}
                importingSheet={importingSheet}
                insertingColumn={insertingColumn}
                colIndexToLetter={colIndexToLetter}
                onTriggerImport={() => fileInputRef.current?.click()}
                onExportSheet={handleExportSheet}
                onSetColumnPermission={handleSetColumnPermission}
                onSetColumnType={handleSetColumnType}
                onMoveColumn={(fromIdx, direction) =>
                  void handleReorderColumn(
                    fromIdx,
                    direction > 0 ? fromIdx + 2 : fromIdx - 1
                  )
                }
                onDeleteColumn={(colId) => void handleDeleteColumn(colId)}
                onConfigureColumn={isAdmin ? (col) => setConfiguringColumn(col) : undefined}
                onOpenDataTools={(tab) => setDataToolsTab(tab)}
                multiSortCount={multiSortRules.length}
                conditionalRuleCount={conditionalRules.length}
                onAddColumn={() =>
                  void handleInsertColumnAt(activeSheet?.columns.length ?? 0)
                }
                onAddRow={() => void handleAddRow()}
                activeCell={
                  activeCellInfo
                    ? {
                        addressLabel: activeCellInfo.rangeLabel,
                        col: activeCellInfo.col,
                        rawValue: activeCellInfo.row.cells[activeCellInfo.col.id] ?? '',
                        isReadOnly:
                          !isAdmin &&
                          (activeCellInfo.col.permission === 'readonly' ||
                            activeCellInfo.col.permission === 'hidden' ||
                            Boolean(activeCellInfo.col.hidden)),
                        isMultiCell:
                          Boolean(normalizedRange) &&
                          ((normalizedRange?.rowCount ?? 0) > 1 ||
                            (normalizedRange?.colCount ?? 0) > 1),
                      }
                    : null
                }
                onCommitFormulaBarValue={(nextValue) => {
                  if (activeCellInfo) {
                    void handleCommitCell(
                      activeCellInfo.row,
                      activeCellInfo.col.id,
                      nextValue
                    );
                  }
                }}
                searchInputRef={searchInputRef}
                onReturnFocusToGrid={() => canvasGridRef.current?.focusGrid()}
                disabled={!activeSheet || loadingSheet}
              />

              {error && (
                <div className="mx-4 sm:mx-6 my-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/60 dark:bg-red-950/30 px-4 py-2.5 flex items-center justify-between gap-4">
                  <p className="text-xs font-medium text-red-700 dark:text-red-400">{error}</p>
                  <button
                    type="button"
                    onClick={() => void loadSheet(selectedSheetId)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-red-200 dark:border-red-800 px-2.5 py-1 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-100/70 dark:hover:bg-red-900/40 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    <span>Reload</span>
                  </button>
                </div>
              )}

              {/* Full-Width Dedicated Spreadsheet Canvas */}
              <div className="flex-1 min-w-0 bg-white dark:bg-slate-900 flex flex-col">
                {loadingSheet || !activeSheet ? (
                  <div className="p-4 sm:p-6 space-y-2">
                    {Array.from({ length: 10 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="h-9 rounded bg-slate-100 dark:bg-slate-800 animate-pulse"
                      />
                    ))}
                  </div>
                ) : activeSheetStore ? (
                  <CanvasSpreadsheetGrid
                    ref={canvasGridRef}
                    store={activeSheetStore}
                    viewRowIndices={displayedViewIndices}
                    sheetName={activeSheet.name}
                    selectedRange={selectedRange}
                    normalizedRange={normalizedRange}
                    selectedEmptyColIdx={selectedEmptyColIdx}
                    onSelectRange={setSelectedRange}
                    onSelectEmptyColIdx={setSelectedEmptyColIdx}
                    editingCell={editingCell}
                    onStartEditCell={(state) => {
                      if (!canEdit) return;
                      const targetCol = activeSheet.columns.find((c) => c.id === state.colId);
                      if (
                        !isAdmin &&
                        targetCol &&
                        (targetCol.permission === 'readonly' ||
                          targetCol.permission === 'hidden' ||
                          targetCol.hidden)
                      ) {
                        showToast(`Column "${targetCol.label}" is read-only for your role.`);
                        return;
                      }
                      skipBlurCommitRef.current = false;
                      setEditingCell({ ...state, quickEdit: Boolean(state.quickEdit) });
                    }}
                    onChangeEditingCell={(next) =>
                      setEditingCell({ ...next, quickEdit: Boolean(next.quickEdit) })
                    }
                    onCommitCell={(rowId, colId, value) => {
                      const row = rowById.get(rowId);
                      if (row) void handleCommitCell(row, colId, value);
                    }}
                    onCancelEditCell={() => setEditingCell(null)}
                    onCellKeyDown={handleCellKeyDown}
                    onMoveSelectionAfterEdit={moveSelectionAfterEdit}
                    editingColumn={editingColumn}
                    onStartEditColumn={(col) => {
                      if (!isAdmin) return;
                      setEditingCell(null);
                      setEditingColumn({ colId: col.id, label: col.label });
                    }}
                    onChangeEditingColumn={setEditingColumn}
                    onCommitColumnLabel={(col, label) => {
                      void handleCommitColumnLabel(col, label);
                    }}
                    onCancelEditColumn={() => setEditingColumn(null)}
                    columnWidths={columnWidths}
                    onResizeColumn={handleResizeColumn}
                    rowHeight={effectiveRowHeightPx}
                    onResizeRowHeight={setCustomRowHeight}
                    frozenColumnCount={frozenColumnCount}
                    canEditCell={canEditCell}
                    conditionalRules={conditionalRules}
                    getFormulaError={(rowId, colId) =>
                      getFormulaErrorTooltip(formulaEngineRef.current, rowId, colId)
                    }
                    activeFilterColIds={activeFilterColIds}
                    openFilterColId={columnFilterPopover?.colId ?? null}
                    onOpenColumnFilter={handleOpenColumnFilterPopover}
                    onColumnContextMenu={(e, col) =>
                      handleColumnContextMenu(
                        e as unknown as ReactMouseEvent<HTMLElement>,
                        col
                      )
                    }
                    onCellContextMenu={(e, info) => {
                      e.preventDefault();
                      setColumnMenu(null);
                      setRowContextMenu(null);
                      setCellContextMenu({
                        rowId: info.rowId,
                        rowIndex: info.rowIndex,
                        colId: info.col.id,
                        colLabel: info.col.label,
                        colIndex: info.colIndex,
                        x: Math.min(e.clientX, window.innerWidth - 220),
                        y: Math.min(e.clientY, window.innerHeight - 320),
                      });
                    }}
                    onRowContextMenu={(e, info) => {
                      e.preventDefault();
                      setColumnMenu(null);
                      setCellContextMenu(null);
                      setRowContextMenu({
                        rowId: info.rowId,
                        rowIndex: info.rowIndex,
                        x: Math.min(e.clientX, window.innerWidth - 200),
                        y: Math.min(e.clientY, window.innerHeight - 200),
                      });
                    }}
                    onInsertColumnAt={(idx) => void handleInsertColumnAt(idx)}
                    insertingColumn={insertingColumn}
                    onInsertRowAt={(idx) => void handleAddRow(idx)}
                    insertingRow={insertingRow}
                    onDeleteRow={(rowId) => void handleDeleteRow(rowId)}
                    onReorderColumn={(from, gap) => void handleReorderColumn(from, gap)}
                    onReorderRow={(from, gap) => void handleReorderRow(from, gap)}
                    onBatchCellUpdates={(updates, label) =>
                      void handleBatchCellUpdates(updates, label)
                    }
                    onOpenRowTagPopover={(rowId, rect) => {
                      const openUp = window.innerHeight - rect.bottom < 270;
                      const left = Math.min(
                        rect.left,
                        Math.max(12, window.innerWidth - 272)
                      );
                      setNewRowTagLabel('');
                      setRowTagPopover((prev) =>
                        prev?.rowId === rowId
                          ? null
                          : {
                              rowId,
                              top: openUp ? rect.top - 6 : rect.bottom + 6,
                              left,
                              openUp,
                            }
                      );
                    }}
                    onRemoveRowTag={(rowId, tagId) => {
                      const target = rowById.get(rowId);
                      if (!target) return;
                      void handleUpdateRowTags(
                        rowId,
                        (target.tags ?? []).filter((t) => t.id !== tagId)
                      );
                    }}
                    search={search}
                    matchCellKeys={matchCellKeys}
                    activeMatch={activeMatch}
                    formatCellDisplay={formatCellDisplay}
                    colIndexToLetter={colIndexToLetter}
                    getRowDtoByViewIndex={(vr) =>
                      getRowDtoAt(activeSheetStore, displayedViewIndices[vr])
                    }
                    getTagBadgeStyles={getTagBadgeStyles}
                    emptyFilterMessage={
                      rowTagFilter || activeColumnFilterCount > 0
                        ? `No records match the current ${
                            rowTagFilter
                              ? `tag "${rowTagFilter}"`
                              : 'column filters'
                          }.`
                        : null
                    }
                    onClearFilters={() => {
                      setRowTagFilter('');
                      setColumnFilters({});
                    }}
                    maxHeightClassName="h-[calc(100vh-14rem)] min-h-[420px]"
                  />
                ) : null}

                {/* Quiet Bottom Action Bar + Live Numeric Selection Summary */}
                {activeSheet && (
                  <div className="px-3 sm:px-6 h-10 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/70 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => void handleAddRow()}
                          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Add row</span>
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          disabled={insertingColumn}
                          onClick={() =>
                            void handleInsertColumnAt(activeSheet.columns.length)
                          }
                          className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors disabled:opacity-40"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Add column</span>
                        </button>
                      )}
                    </div>

                    {selectionStats && (
                      <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 overflow-x-auto">
                        <span>Count: {selectionStats.nonEmptyCount.toLocaleString()}</span>
                        {selectionStats.numericCount > 0 && (
                          <>
                            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                            <span>
                              Sum:{' '}
                              {selectionStats.sum.toLocaleString(undefined, {
                                maximumFractionDigits: 2,
                              })}
                            </span>
                            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                            <span>
                              Avg:{' '}
                              {selectionStats.average.toLocaleString(undefined, {
                                maximumFractionDigits: 2,
                              })}
                            </span>
                            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700 hidden sm:inline">·</span>
                            <span className="hidden sm:inline">
                              Min:{' '}
                              {selectionStats.min.toLocaleString(undefined, {
                                maximumFractionDigits: 2,
                              })}
                            </span>
                            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700 hidden sm:inline">·</span>
                            <span className="hidden sm:inline">
                              Max:{' '}
                              {selectionStats.max.toLocaleString(undefined, {
                                maximumFractionDigits: 2,
                              })}
                            </span>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

      {/* Middle-Bottom Floating Cell Action Menu */}
      {activeSheet && normalizedRange && activeCellInfo && (
        <div className="sticky bottom-5 z-40 pr-4 sm:pr-8 flex justify-center pointer-events-none">
          <div ref={bottomMenuBarRef} className="relative pointer-events-auto">
            {/* Submenu: Comment */}
            {bottomCellMenuPanel === 'comment' && (
              <div
                role="dialog"
                aria-label={`Comments for ${activeCellInfo.addrStart}`}
                className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 shadow-2xl"
              >
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Comments ({activeCellInfo.addrStart})
                  </span>
                  <button
                    type="button"
                    onClick={() => setBottomCellMenuPanel(null)}
                    aria-label="Close comments"
                    className="p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                {(() => {
                  const comments =
                    activeCellInfo.row.comments?.[activeCellInfo.col.id] ?? [];
                  return comments.length > 0 ? (
                    <div className="mt-2.5 space-y-2 max-h-44 overflow-y-auto pr-0.5">
                      {comments.map((cmt) => (
                        <div
                          key={cmt.id}
                          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 p-2.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-800 dark:text-slate-100">
                              {cmt.author}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
                                {cmt.createdAt}
                              </span>
                              <button
                                type="button"
                                disabled={savingBottomAction}
                                onClick={() => void handleDeleteCellComment(cmt.id)}
                                title="Delete comment"
                                aria-label="Delete comment"
                                className="p-0.5 rounded text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                          <p className="mt-1 text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words">
                            {cmt.text}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2.5 text-xs text-slate-400 dark:text-slate-500">
                      No comments on this cell yet.
                    </p>
                  );
                })()}

                <form
                  onSubmit={(e) => void handleAddCellComment(e)}
                  className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2"
                >
                  <textarea
                    rows={2}
                    value={commentDraft}
                    onChange={(e) => setCommentDraft(e.target.value)}
                    placeholder="Add a comment..."
                    aria-label="Cell comment"
                    autoFocus
                    className="w-full p-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400 resize-none"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={!commentDraft.trim() || savingBottomAction}
                      className="btn-brand-primary h-7 px-3 text-xs font-medium rounded-md disabled:opacity-40"
                    >
                      Comment
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* Submenu: Dropdown Options */}
            {bottomCellMenuPanel === 'dropdown' && (
              <div
                role="dialog"
                aria-label={`Dropdown options for ${activeCellInfo.col.label}`}
                className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 shadow-2xl"
              >
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    Dropdown · {activeCellInfo.col.label}
                  </span>
                  <button
                    type="button"
                    onClick={() => setBottomCellMenuPanel(null)}
                    aria-label="Close dropdown editor"
                    className="p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                <div className="mt-2.5 space-y-1.5 max-h-40 overflow-y-auto">
                  {dropdownDraftOptions.length === 0 ? (
                    <p className="text-xs text-slate-400 dark:text-slate-500 py-1">
                      No dropdown choices configured. Add options below.
                    </p>
                  ) : (
                    dropdownDraftOptions.map((opt, idx) => (
                      <div
                        key={`${opt}-${idx}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-800 dark:text-slate-100"
                      >
                        <span className="truncate">{opt}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setDropdownDraftOptions((prev) =>
                              prev.filter((_, i) => i !== idx)
                            )
                          }
                          aria-label={`Remove option ${opt}`}
                          className="text-slate-400 hover:text-red-600 dark:hover:text-red-400 shrink-0"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    ))
                  )}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = newDropdownOptionInput.trim();
                    if (!trimmed) return;
                    if (!dropdownDraftOptions.includes(trimmed)) {
                      setDropdownDraftOptions((prev) => [...prev, trimmed]);
                    }
                    setNewDropdownOptionInput('');
                  }}
                  className="mt-2.5 flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={newDropdownOptionInput}
                    onChange={(e) => setNewDropdownOptionInput(e.target.value)}
                    placeholder="Add option..."
                    aria-label="New dropdown option"
                    autoFocus
                    className="flex-1 min-w-0 h-8 px-2.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400"
                  />
                  <button
                    type="submit"
                    disabled={!newDropdownOptionInput.trim()}
                    className="h-8 px-2.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
                  >
                    Add
                  </button>
                </form>

                <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={savingBottomAction}
                    onClick={() => {
                      setDropdownDraftOptions([]);
                      setBottomCellMenuPanel(null);
                      void handleSaveColumnDropdownOptions([]);
                    }}
                    className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline disabled:opacity-40"
                  >
                    Remove dropdown
                  </button>
                  <button
                    type="button"
                    disabled={savingBottomAction}
                    onClick={() => {
                      setBottomCellMenuPanel(null);
                      void handleSaveColumnDropdownOptions(dropdownDraftOptions);
                    }}
                    className="btn-brand-primary h-7 px-3 text-xs font-medium rounded-md disabled:opacity-40"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}

            {/* Submenu: Wrapping (Overflow / Wrap / Clip) */}
            {bottomCellMenuPanel === 'wrapping' && (
              <div
                role="menu"
                aria-label="Text wrapping options"
                className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2.5 w-44 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1.5 shadow-2xl"
              >
                {(
                  [
                    { id: 'overflow', label: 'Overflow', icon: 'overflow' },
                    { id: 'wrap', label: 'Wrap', icon: 'wrap' },
                    { id: 'clip', label: 'Clip', icon: 'clip' },
                  ] as const
                ).map((item) => {
                  const currentMode: CellWrapMode =
                    activeCellInfo.row.wrapping?.[activeCellInfo.col.id] ??
                    'clip';
                  const isActive = currentMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isActive}
                      onClick={() => void handleSetWrappingOnSelection(item.id)}
                      className={`w-full px-3 py-2 text-left text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                        isActive
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2.5">
                        {item.icon === 'overflow' ? (
                          <svg
                            viewBox="0 0 16 16"
                            className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            aria-hidden="true"
                          >
                            <path d="M2.5 3v10M6 3v3M6 10v3M5 8h8.5M11.5 6l2 2-2 2" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        ) : item.icon === 'wrap' ? (
                          <WrapText
                            className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300"
                            aria-hidden="true"
                          />
                        ) : (
                          <svg
                            viewBox="0 0 16 16"
                            className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            aria-hidden="true"
                          >
                            <path d="M3 3v10M13 3v10M3 8h10" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        )}
                        <span>{item.label}</span>
                      </span>
                      {isActive && (
                        <Check
                          className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Submenu: Sort Sheet */}
            {bottomCellMenuPanel === 'sortSheet' && (
              <div
                role="menu"
                aria-label="Sort sheet options"
                className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2.5 w-56 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1.5 shadow-2xl"
              >
                <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 truncate">
                  Sort sheet by {activeCellInfo.col.label}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    void handleSortSheetByColumn(activeCellInfo.col, 'asc')
                  }
                  className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  <ArrowDownAZ className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sort sheet A → Z</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    void handleSortSheetByColumn(activeCellInfo.col, 'desc')
                  }
                  className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  <ArrowUpZA className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sort sheet Z → A</span>
                </button>
              </div>
            )}

            {/* Submenu: Sort Range */}
            {bottomCellMenuPanel === 'sortRange' && (
              <div
                role="menu"
                aria-label="Sort range options"
                className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2.5 w-60 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1.5 shadow-2xl"
              >
                <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 truncate">
                  Sort {activeCellInfo.rangeLabel} by {activeCellInfo.col.label}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    void handleSortRangeByColumn(activeCellInfo.col, 'asc')
                  }
                  className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  <ArrowDownAZ className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sort range A → Z</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    void handleSortRangeByColumn(activeCellInfo.col, 'desc')
                  }
                  className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  <ArrowUpZA className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sort range Z → A</span>
                </button>
              </div>
            )}

            {/* Main Middle-Bottom Floating Action Bar */}
            <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur px-2 py-1.5 shadow-2xl max-w-[calc(100vw-2rem)] overflow-x-auto">
              {/* Comment */}
              <button
                type="button"
                onClick={() => {
                  setCommentDraft('');
                  setBottomCellMenuPanel((prev) =>
                    prev === 'comment' ? null : 'comment'
                  );
                }}
                title="Add or view cell comment"
                aria-label="Comment"
                aria-expanded={bottomCellMenuPanel === 'comment'}
                className={`relative inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  bottomCellMenuPanel === 'comment'
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Comment</span>
                {(activeCellInfo.row.comments?.[activeCellInfo.col.id]?.length ??
                  0) > 0 && (
                  <span className="ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-mono bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300">
                    {activeCellInfo.row.comments?.[activeCellInfo.col.id]?.length}
                  </span>
                )}
              </button>

              {/* Dropdown */}
              <button
                type="button"
                onClick={() => {
                  setDropdownDraftOptions(
                    activeCellInfo.col.options ? [...activeCellInfo.col.options] : []
                  );
                  setNewDropdownOptionInput('');
                  setBottomCellMenuPanel((prev) =>
                    prev === 'dropdown' ? null : 'dropdown'
                  );
                }}
                title="Configure column dropdown options"
                aria-label="Dropdown"
                aria-expanded={bottomCellMenuPanel === 'dropdown'}
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  bottomCellMenuPanel === 'dropdown'
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <ChevronDownCircle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Dropdown</span>
              </button>

              {/* Wrapping */}
              <button
                type="button"
                onClick={() =>
                  setBottomCellMenuPanel((prev) =>
                    prev === 'wrapping' ? null : 'wrapping'
                  )
                }
                title="Text wrapping (Overflow, Wrap, Clip)"
                aria-label="Wrapping"
                aria-expanded={bottomCellMenuPanel === 'wrapping'}
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  bottomCellMenuPanel === 'wrapping'
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <WrapText className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Wrapping</span>
                <ChevronRight className="h-3 w-3 opacity-60" aria-hidden="true" />
              </button>

              <div className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-0.5 shrink-0" />

              {/* Sort Sheet */}
              <button
                type="button"
                onClick={() =>
                  setBottomCellMenuPanel((prev) =>
                    prev === 'sortSheet' ? null : 'sortSheet'
                  )
                }
                title={`Sort sheet by ${activeCellInfo.col.label}`}
                aria-label="Sort sheet"
                aria-expanded={bottomCellMenuPanel === 'sortSheet'}
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  bottomCellMenuPanel === 'sortSheet'
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <ArrowUpDown className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sort sheet</span>
                <ChevronRight className="h-3 w-3 opacity-60" aria-hidden="true" />
              </button>

              {/* Sort Range */}
              <button
                type="button"
                disabled={normalizedRange.rowCount <= 1}
                onClick={() =>
                  setBottomCellMenuPanel((prev) =>
                    prev === 'sortRange' ? null : 'sortRange'
                  )
                }
                title={
                  normalizedRange.rowCount <= 1
                    ? 'Select multiple rows to sort range'
                    : `Sort selected range by ${activeCellInfo.col.label}`
                }
                aria-label="Sort range"
                aria-expanded={bottomCellMenuPanel === 'sortRange'}
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  normalizedRange.rowCount <= 1
                    ? 'opacity-40 cursor-not-allowed text-slate-400 dark:text-slate-500'
                    : bottomCellMenuPanel === 'sortRange'
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <ArrowUpDown className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sort range</span>
                <ChevronRight className="h-3 w-3 opacity-60" aria-hidden="true" />
              </button>

              {/* Email-only Duplicate Detection */}
              <button
                type="button"
                onClick={() => {
                  setBottomCellMenuPanel(null);
                  setDataToolsTab('duplicates');
                }}
                title="Detect duplicate records by Email"
                aria-label="Email duplicates"
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <CopyMinus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Email duplicates</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSelectedRange(null);
                  setSelectedEmptyColIdx(null);
                  lastSelectedRowIndexRef.current = null;
                  lastSelectedColIndexRef.current = null;
                  setBottomCellMenuPanel(null);
                }}
                title="Clear selection"
                aria-label="Clear selection"
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}
            </div>
          </div>
        </div>
      )}

      {/* Edit Pipeline Box Slide-Over Sheet */}
      <div
        aria-hidden={!editingBox}
        className={`fixed inset-0 h-dvh z-50 flex justify-end ${
          editingBox
            ? 'visible pointer-events-auto [transition:visibility_0ms_linear_0ms]'
            : 'invisible pointer-events-none [transition:visibility_0ms_linear_460ms]'
        }`}
      >
        <div
          onClick={() => setEditingBox(null)}
          className={`fixed inset-0 bg-slate-900/40 dark:bg-black/60 backdrop-blur-[2px] transition-opacity duration-[440ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
            editingBox ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-pipeline-box-title"
          className={`relative z-10 w-full sm:w-[540px] md:w-[560px] h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col will-change-transform transform transition-transform duration-[460ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
            editingBox ? 'translate-x-0' : 'translate-x-full'
          }`}
        >
          <div className="border-b border-slate-200 dark:border-slate-800 px-6 py-3 flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setEditingBox(null)}
              aria-label="Close edit panel"
              className="p-1.5 -ml-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
            <div>
              <h2
                id="edit-pipeline-box-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-tight"
              >
                Edit Pipeline Box
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Update title, description, color, icon, and custom tags.
              </p>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-3 flex flex-col">
            {editingBox && (
              <form
                onSubmit={(e) => void handleSaveBoxEdit(e)}
                className="flex-1 flex flex-col gap-2.5"
              >
                {editBoxError && (
                  <p className="text-xs text-red-700 dark:text-red-400">
                    {editBoxError}
                  </p>
                )}
                <div>
                  <label
                    htmlFor="edit-box-name-input"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Box Title
                  </label>
                  <input
                    ref={editBoxNameInputRef}
                    id="edit-box-name-input"
                    type="text"
                    required
                    value={editBoxName}
                    onChange={(e) => setEditBoxName(e.target.value)}
                    placeholder="Pipeline box title"
                    className="w-full h-9 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400"
                  />
                </div>
                <div>
                  <label
                    htmlFor="edit-box-description-input"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Description
                  </label>
                  <textarea
                    id="edit-box-description-input"
                    rows={2}
                    value={editBoxDescription}
                    onChange={(e) => setEditBoxDescription(e.target.value)}
                    placeholder="Short description of this pipeline workspace."
                    className="w-full p-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400 resize-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-4 items-start">
                  <div className="shrink-0">
                    <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Box Color
                    </span>
                    <div className="flex items-center gap-2.5 h-9">
                      <label
                        title="Select box color"
                        className="h-9 w-9 rounded-lg border border-slate-300 dark:border-slate-600 cursor-pointer shrink-0 overflow-hidden transition-transform hover:scale-105"
                        style={
                          editBoxColor.startsWith('#')
                            ? { backgroundColor: editBoxColor }
                            : {
                                background:
                                  'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ef4444)',
                              }
                        }
                      >
                        <input
                          type="color"
                          value={
                            editBoxColor.startsWith('#')
                              ? editBoxColor
                              : '#3b82f6'
                          }
                          onChange={(e) => setEditBoxColor(e.target.value)}
                          aria-label="Select box color"
                          className="sr-only"
                        />
                      </label>
                      <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                        {editBoxColor.startsWith('#')
                          ? editBoxColor
                          : editBoxColor !== 'default'
                            ? editBoxColor
                            : 'Default'}
                      </span>
                      {editBoxColor !== 'default' && (
                        <button
                          type="button"
                          onClick={() => setEditBoxColor('default')}
                          className="px-2 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="min-w-0">
                    <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Icon
                    </span>
                    <input
                      ref={editBoxIconInputRef}
                      type="file"
                      accept="image/*"
                      onChange={(e) => void handleEditBoxIconUpload(e)}
                      className="sr-only"
                    />
                    <div className="flex items-center gap-2 flex-wrap min-h-9">
                      {editBoxIcon.startsWith('data:image/') ? (
                        <>
                          <img
                            src={editBoxIcon}
                            alt="Box icon preview"
                            className="h-9 w-9 rounded-lg border border-slate-200 dark:border-slate-700 object-contain bg-slate-50 dark:bg-slate-950 p-1 shrink-0"
                          />
                          <span className="text-xs text-slate-700 dark:text-slate-300 truncate max-w-[140px]">
                            {editBoxIconFileName || 'Custom icon'}
                          </span>
                        </>
                      ) : editBoxIcon !== 'none' &&
                        CATEGORY_ICON_MAP[editingBox.id] ? (
                        (() => {
                          const BuiltIn =
                            CATEGORY_ICON_MAP[editingBox.id].icon;
                          return (
                            <div className="h-9 w-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 flex items-center justify-center shrink-0">
                              <BuiltIn
                                className={`h-4 w-4 ${
                                  CATEGORY_ICON_MAP[editingBox.id].colorClass
                                }`}
                                aria-hidden="true"
                              />
                            </div>
                          );
                        })()
                      ) : (
                        <span className="text-xs text-slate-400 dark:text-slate-500">
                          No icon
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => editBoxIconInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {editBoxIcon.startsWith('data:image/')
                            ? 'Change Icon'
                            : 'Upload Icon'}
                        </span>
                      </button>

                      {(editBoxIcon.startsWith('data:image/') ||
                        (editBoxIcon !== 'none' &&
                          Boolean(CATEGORY_ICON_MAP[editingBox.id]))) && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditBoxIcon('none');
                            setEditBoxIconFileName('');
                          }}
                          className="h-9 px-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap"
                        >
                          Remove Icon
                        </button>
                      )}

                      {BUILT_IN_PIPELINE_IDS.has(editingBox.id) &&
                        editBoxIcon !== '' && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditBoxIcon('');
                              setEditBoxIconFileName('');
                            }}
                            className="h-9 px-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                          >
                            Restore Default
                          </button>
                        )}
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                      Recommended size: 64 × 64 px (1:1 PNG, SVG, or WebP)
                    </p>
                  </div>
                </div>

                {/* Custom Color-Coded Tags Editor */}
                <div className="pt-1">
                  <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Tags <span className="text-red-500">*</span>
                  </span>
                  {editBoxTags.length > 0 && (
                    <div className="mb-2 flex items-center gap-1.5 flex-wrap">
                      {editBoxTags.map((tag) => {
                        const tagStyle = getTagBadgeStyles(tag.color);
                        return (
                          <span
                            key={tag.id}
                            style={{
                              backgroundColor: tagStyle.backgroundColor,
                              borderColor: tagStyle.borderColor,
                            }}
                            className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium text-slate-800 dark:text-slate-100"
                          >
                            <span
                              aria-hidden="true"
                              style={{ backgroundColor: tagStyle.dotColor }}
                              className="h-1.5 w-1.5 rounded-full shrink-0"
                            />
                            <span>{tag.label}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setEditBoxTags((prev) =>
                                  prev.filter((t) => t.id !== tag.id)
                                )
                              }
                              aria-label={`Remove ${tag.label} tag`}
                              className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <input
                      ref={editBoxTagInputRef}
                      type="text"
                      value={newEditBoxTagLabel}
                      onChange={(e) => {
                        setNewEditBoxTagLabel(e.target.value);
                        if (editBoxError === 'At least one tag is required.') {
                          setEditBoxError(null);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddEditBoxTag();
                        }
                      }}
                      maxLength={32}
                      placeholder="Add required tag (e.g. Priority, Q1)"
                      aria-label="New box tag name"
                      className="flex-1 min-w-0 h-8 px-2.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400"
                    />
                    <button
                      type="button"
                      onClick={handleAddEditBoxTag}
                      disabled={!newEditBoxTagLabel.trim()}
                      className="h-8 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 whitespace-nowrap"
                    >
                      Add
                    </button>
                  </div>
                  <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                    {TAG_COLOR_PRESETS.map((preset) => (
                      <button
                        key={preset.hex}
                        type="button"
                        onClick={() => setNewEditBoxTagColor(preset.hex)}
                        title={preset.name}
                        aria-label={`Select ${preset.name} tag color`}
                        style={{ backgroundColor: preset.hex }}
                        className={`h-5 w-5 rounded-full transition-transform ${
                          newEditBoxTagColor.toLowerCase() ===
                          preset.hex.toLowerCase()
                            ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-slate-100 dark:ring-offset-slate-900 scale-110'
                            : 'hover:scale-105'
                        }`}
                      />
                    ))}
                    <label
                      title="Custom tag color"
                      className="h-5 w-5 rounded-full border border-slate-300 dark:border-slate-600 cursor-pointer overflow-hidden"
                      style={{
                        background:
                          'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ef4444)',
                      }}
                    >
                      <input
                        type="color"
                        value={newEditBoxTagColor}
                        onChange={(e) => setNewEditBoxTagColor(e.target.value)}
                        aria-label="Custom tag color"
                        className="sr-only"
                      />
                    </label>
                  </div>
                  {boxAvailableTags.length > 0 && (
                    <div className="mt-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                      <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                        Reuse existing tags
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap max-h-20 overflow-y-auto">
                        {boxAvailableTags.map((tag) => {
                          const isSelected = editBoxTags.some(
                            (t) =>
                              t.label.toLowerCase() === tag.label.toLowerCase()
                          );
                          const tagStyle = getTagBadgeStyles(tag.color);
                          return (
                            <button
                              key={tag.id}
                              type="button"
                              onClick={() => handleToggleEditBoxTag(tag)}
                              style={{
                                backgroundColor: tagStyle.backgroundColor,
                                borderColor: tagStyle.borderColor,
                              }}
                              aria-pressed={isSelected}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium text-slate-800 dark:text-slate-100 transition-all cursor-pointer ${
                                isSelected
                                  ? 'ring-1 ring-slate-900 dark:ring-slate-100 opacity-100'
                                  : 'opacity-75 hover:opacity-100'
                              }`}
                            >
                              <span
                                aria-hidden="true"
                                style={{ backgroundColor: tagStyle.dotColor }}
                                className="h-1.5 w-1.5 rounded-full shrink-0"
                              />
                              <span className="truncate max-w-[140px]">
                                {tag.label}
                              </span>
                              {isSelected && (
                                <Check
                                  className="h-3 w-3 shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="mt-auto pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingBox(null)}
                    className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingBoxEdit}
                    className="btn-brand-primary px-4 py-2 text-xs font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                  >
                    {savingBoxEdit ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>

      {/* Add New Leads Slide-Over Sheet */}
      <div
        aria-hidden={!isAddLeadModalOpen}
        className={`fixed inset-0 h-dvh z-50 flex justify-end ${
          isAddLeadModalOpen
            ? 'visible pointer-events-auto [transition:visibility_0ms_linear_0ms]'
            : 'invisible pointer-events-none [transition:visibility_0ms_linear_460ms]'
        }`}
      >
        <div
          onClick={() => setIsAddLeadModalOpen(false)}
          className={`fixed inset-0 bg-slate-900/40 dark:bg-black/60 backdrop-blur-[2px] transition-opacity duration-[440ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
            isAddLeadModalOpen ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-new-leads-title"
          className={`relative z-10 w-full sm:w-[540px] md:w-[560px] h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col will-change-transform transform transition-transform duration-[460ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${
            isAddLeadModalOpen ? 'translate-x-0' : 'translate-x-full'
          }`}
        >
          {/* Slide-Over Header Bar */}
          <div className="border-b border-slate-200 dark:border-slate-800 px-6 py-3 flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setIsAddLeadModalOpen(false)}
              aria-label="Close panel"
              className="p-1.5 -ml-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
            <div>
              <h2
                id="add-new-leads-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-tight"
              >
                New Pipeline
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Create a new pipeline workspace with custom color-coded categories.
              </p>
            </div>
          </div>

          {/* Slide-Over Body & Form */}
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-3 flex flex-col">
            <form
              onSubmit={(e) => void handleCreateNewLead(e)}
              className="flex-1 flex flex-col gap-2.5"
            >
              {leadFormError && (
                <p className="text-xs text-red-700 dark:text-red-400">
                  {leadFormError}
                </p>
              )}
              <div>
                <label
                  htmlFor="lead-name-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Lead Name
                </label>
                <input
                  ref={leadNameInputRef}
                  id="lead-name-input"
                  type="text"
                  required
                  value={leadName}
                  onChange={(e) => setLeadName(e.target.value)}
                  placeholder="Enterprise Q1 Inbound"
                  className="w-full h-9 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400"
                />
              </div>
              <div>
                <label
                  htmlFor="lead-description-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Description
                </label>
                <textarea
                  id="lead-description-input"
                  required
                  rows={2}
                  value={leadDescription}
                  onChange={(e) => setLeadDescription(e.target.value)}
                  placeholder="Outbound and inbound enterprise prospects for Q1 expansion."
                  className="w-full p-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400 resize-none"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-4 items-start">
                <div className="shrink-0">
                  <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Box Color
                  </span>
                  <div className="flex items-center gap-2.5 h-9">
                    <label
                      title="Select box color"
                      className="h-9 w-9 rounded-lg border border-slate-300 dark:border-slate-600 cursor-pointer shrink-0 overflow-hidden transition-transform hover:scale-105"
                      style={
                        leadColor.startsWith('#')
                          ? { backgroundColor: leadColor }
                          : {
                              background:
                                'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ef4444)',
                            }
                      }
                    >
                      <input
                        type="color"
                        value={
                          leadColor.startsWith('#') ? leadColor : '#3b82f6'
                        }
                        onChange={(e) => setLeadColor(e.target.value)}
                        aria-label="Select box color"
                        className="sr-only"
                      />
                    </label>
                    <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                      {leadColor.startsWith('#') ? leadColor : 'Default'}
                    </span>
                    {leadColor !== 'default' && (
                      <button
                        type="button"
                        onClick={() => setLeadColor('default')}
                        className="px-2 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
                <div className="min-w-0">
                  <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Icon (Optional)
                  </span>
                  <input
                    ref={leadIconInputRef}
                    type="file"
                    accept="image/*"
                    onChange={(e) => void handleLeadIconUpload(e)}
                    className="sr-only"
                  />
                  <div className="flex items-center gap-2 h-9">
                    {leadIconDataUrl ? (
                      <>
                        <img
                          src={leadIconDataUrl}
                          alt="Uploaded lead icon preview"
                          className="h-9 w-9 rounded-lg border border-slate-200 dark:border-slate-700 object-contain bg-slate-50 dark:bg-slate-950 p-1 shrink-0"
                        />
                        <span className="text-xs text-slate-700 dark:text-slate-300 truncate flex-1 min-w-0">
                          {leadIconFileName || 'Custom icon'}
                        </span>
                        <button
                          type="button"
                          onClick={() => leadIconInputRef.current?.click()}
                          className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                        >
                          Change
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setLeadIconDataUrl('');
                            setLeadIconFileName('');
                          }}
                          aria-label="Remove uploaded icon"
                          className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-red-700 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => leadIconInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Upload Icon</span>
                      </button>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                    Recommended size: 64 × 64 px (1:1 PNG, SVG, or WebP)
                  </p>
                </div>
              </div>

              {/* Custom Color-Coded Tags Editor */}
              <div>
                <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Tags <span className="text-red-500">*</span>
                </span>
                {leadTags.length > 0 && (
                  <div className="mb-2 flex items-center gap-1.5 flex-wrap">
                    {leadTags.map((tag) => {
                      const tagStyle = getTagBadgeStyles(tag.color);
                      return (
                        <span
                          key={tag.id}
                          style={{
                            backgroundColor: tagStyle.backgroundColor,
                            borderColor: tagStyle.borderColor,
                          }}
                          className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium text-slate-800 dark:text-slate-100"
                        >
                          <span
                            aria-hidden="true"
                            style={{ backgroundColor: tagStyle.dotColor }}
                            className="h-1.5 w-1.5 rounded-full shrink-0"
                          />
                          <span>{tag.label}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setLeadTags((prev) =>
                                prev.filter((t) => t.id !== tag.id)
                              )
                            }
                            aria-label={`Remove ${tag.label} tag`}
                            className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <input
                    ref={leadTagInputRef}
                    type="text"
                    value={newLeadTagLabel}
                    onChange={(e) => {
                      setNewLeadTagLabel(e.target.value);
                      if (leadFormError === 'At least one tag is required.') {
                        setLeadFormError(null);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddLeadFormTag();
                      }
                    }}
                    maxLength={32}
                    placeholder="Add required tag (e.g. Hot Lead, Enterprise)"
                    aria-label="New lead tag name"
                    className="flex-1 min-w-0 h-8 px-2.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400"
                  />
                  <button
                    type="button"
                    onClick={handleAddLeadFormTag}
                    disabled={!newLeadTagLabel.trim()}
                    className="h-8 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 whitespace-nowrap"
                  >
                    Add
                  </button>
                </div>
                <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                  {TAG_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.hex}
                      type="button"
                      onClick={() => setNewLeadTagColor(preset.hex)}
                      title={preset.name}
                      aria-label={`Select ${preset.name} tag color`}
                      style={{ backgroundColor: preset.hex }}
                      className={`h-5 w-5 rounded-full transition-transform ${
                        newLeadTagColor.toLowerCase() ===
                        preset.hex.toLowerCase()
                          ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-slate-100 dark:ring-offset-slate-900 scale-110'
                          : 'hover:scale-105'
                      }`}
                    />
                  ))}
                  <label
                    title="Custom tag color"
                    className="h-5 w-5 rounded-full border border-slate-300 dark:border-slate-600 cursor-pointer overflow-hidden"
                    style={{
                      background:
                        'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ef4444)',
                    }}
                  >
                    <input
                      type="color"
                      value={newLeadTagColor}
                      onChange={(e) => setNewLeadTagColor(e.target.value)}
                      aria-label="Custom lead tag color"
                      className="sr-only"
                    />
                  </label>
                </div>
                {boxAvailableTags.length > 0 && (
                  <div className="mt-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                    <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                      Reuse existing tags
                    </span>
                    <div className="flex items-center gap-1.5 flex-wrap max-h-20 overflow-y-auto">
                      {boxAvailableTags.map((tag) => {
                        const isSelected = leadTags.some(
                          (t) =>
                            t.label.toLowerCase() === tag.label.toLowerCase()
                        );
                        const tagStyle = getTagBadgeStyles(tag.color);
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            onClick={() => handleToggleLeadFormTag(tag)}
                            style={{
                              backgroundColor: tagStyle.backgroundColor,
                              borderColor: tagStyle.borderColor,
                            }}
                            aria-pressed={isSelected}
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium text-slate-800 dark:text-slate-100 transition-all cursor-pointer ${
                              isSelected
                                ? 'ring-1 ring-slate-900 dark:ring-slate-100 opacity-100'
                                : 'opacity-75 hover:opacity-100'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              style={{ backgroundColor: tagStyle.dotColor }}
                              className="h-1.5 w-1.5 rounded-full shrink-0"
                            />
                            <span className="truncate max-w-[140px]">
                              {tag.label}
                            </span>
                            {isSelected && (
                              <Check
                                className="h-3 w-3 shrink-0"
                                aria-hidden="true"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="mt-auto pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsAddLeadModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingLead}
                  className="btn-brand-primary px-4 py-2 text-xs font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                >
                  {creatingLead ? 'Creating...' : 'Create New'}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>

      {/* Bulk Import Pipeline Data Modal */}
      {pendingBulkImport && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/40 dark:bg-black/60">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="bulk-import-title"
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-lg"
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <h2
                id="bulk-import-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                Import Pipeline Data
              </h2>
              <button
                type="button"
                onClick={() => setPendingBulkImport(null)}
                aria-label="Close dialog"
                className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {pendingBulkImport.kind === 'multi' ? (
              <>
                <div className="mt-4 space-y-3 text-sm text-slate-600 dark:text-slate-300">
                  <p>
                    Found{' '}
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {pendingBulkImport.sheets.length}
                    </span>{' '}
                    pipeline{' '}
                    {pendingBulkImport.sheets.length === 1 ? 'sheet' : 'sheets'}{' '}
                    in{' '}
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {pendingBulkImport.fileName}
                    </span>
                    :
                  </p>
                  <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                    {pendingBulkImport.sheets.map((sheet, idx) => (
                      <div
                        key={`${sheet.name}-${idx}`}
                        className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {sheet.name}
                          </p>
                          <p className="text-slate-500 dark:text-slate-400 tabular-nums">
                            {sheet.rows.length} rows · {sheet.headers.length}{' '}
                            columns
                          </p>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-medium shrink-0 ${
                            sheet.matchedBoxName
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                              : 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                          }`}
                        >
                          {sheet.matchedBoxName ? 'Existing box' : 'New box'}
                        </span>
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Choose whether to append rows to matching boxes or replace
                    their existing sheets. Unmatched sheets will be created as
                    new pipeline boxes.
                  </p>
                </div>

                <div className="mt-6 flex items-center justify-end gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setPendingBulkImport(null)}
                    className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={importingAll}
                    onClick={() => void applyBulkImport('append')}
                    className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap"
                  >
                    Append Rows
                  </button>
                  <button
                    type="button"
                    disabled={importingAll}
                    onClick={() => void applyBulkImport('replace')}
                    className="btn-brand-primary px-3.5 py-2 text-xs font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                  >
                    Replace Matching
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="mt-4 space-y-4 text-sm text-slate-600 dark:text-slate-300">
                  <p>
                    Ready to import{' '}
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {pendingBulkImport.fileName}
                    </span>{' '}
                    ({pendingBulkImport.rows.length} rows,{' '}
                    {pendingBulkImport.headers.length} columns).
                  </p>

                  <div className="space-y-2.5">
                    <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                      <input
                        type="radio"
                        name="bulk-import-target"
                        checked={bulkImportTargetMode === 'new'}
                        onChange={() => setBulkImportTargetMode('new')}
                        className="accent-slate-900 dark:accent-slate-100"
                      />
                      <span>Create new pipeline box</span>
                    </label>
                    {bulkImportTargetMode === 'new' && (
                      <input
                        type="text"
                        value={bulkImportNewBoxName}
                        onChange={(e) => setBulkImportNewBoxName(e.target.value)}
                        placeholder="Pipeline box title"
                        aria-label="New pipeline box title"
                        className="w-full h-9 px-3 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400"
                      />
                    )}

                    {summaries.length > 0 && (
                      <>
                        <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer pt-1">
                          <input
                            type="radio"
                            name="bulk-import-target"
                            checked={bulkImportTargetMode === 'existing'}
                            onChange={() => setBulkImportTargetMode('existing')}
                            className="accent-slate-900 dark:accent-slate-100"
                          />
                          <span>Import into existing pipeline box</span>
                        </label>
                        {bulkImportTargetMode === 'existing' && (
                          <select
                            value={bulkImportTargetBoxId}
                            onChange={(e) =>
                              setBulkImportTargetBoxId(e.target.value)
                            }
                            aria-label="Target existing pipeline box"
                            className="w-full h-9 px-3 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400"
                          >
                            {summaries.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name} ({s.rowCount} rows)
                              </option>
                            ))}
                          </select>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="mt-6 flex items-center justify-end gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setPendingBulkImport(null)}
                    className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    Cancel
                  </button>
                  {bulkImportTargetMode === 'new' ? (
                    <button
                      type="button"
                      disabled={importingAll}
                      onClick={() => void applyBulkImport('replace')}
                      className="btn-brand-primary px-3.5 py-2 text-xs font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                    >
                      {importingAll ? 'Importing...' : 'Create & Import'}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={importingAll}
                        onClick={() => void applyBulkImport('append')}
                        className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap"
                      >
                        Append Rows
                      </button>
                      <button
                        type="button"
                        disabled={importingAll}
                        onClick={() => void applyBulkImport('replace')}
                        className="btn-brand-primary px-3.5 py-2 text-xs font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
                      >
                        Replace Sheet
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Delete Pipeline Box Confirmation Modal */}
      {pendingDeleteBox && (
        <div
          onClick={() => {
            if (!deletingBoxId) setPendingDeleteBox(null);
          }}
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/40 dark:bg-black/60"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-box-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-lg"
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <h2
                id="delete-box-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                Delete Pipeline Box
              </h2>
              <button
                type="button"
                disabled={Boolean(deletingBoxId)}
                onClick={() => setPendingDeleteBox(null)}
                aria-label="Close dialog"
                className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2 text-sm text-slate-600 dark:text-slate-300">
              <p>
                Are you sure you want to delete{' '}
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {pendingDeleteBox.name}
                </span>
                ?
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                This will permanently remove this pipeline box and its{' '}
                {pendingDeleteBox.rowCount}{' '}
                {pendingDeleteBox.rowCount === 1 ? 'row' : 'rows'}. This action
                cannot be undone.
              </p>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(deletingBoxId)}
                onClick={() => setPendingDeleteBox(null)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(deletingBoxId)}
                onClick={() => void handleDeleteBox(pendingDeleteBox)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg bg-red-600 dark:bg-red-500 text-white hover:bg-red-700 dark:hover:bg-red-600 disabled:opacity-50 whitespace-nowrap"
              >
                {deletingBoxId ? 'Deleting...' : 'Delete Box'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import CSV / Excel Confirmation Modal */}
      {pendingImport && activeSheet && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/40 dark:bg-black/60">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="import-sheet-title"
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-lg"
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
              <h2
                id="import-sheet-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                Import Sheet Data
              </h2>
              <button
                type="button"
                onClick={() => setPendingImport(null)}
                aria-label="Close dialog"
                className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2 text-sm text-slate-600 dark:text-slate-300">
              <p>
                Ready to import{' '}
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {pendingImport.fileName}
                </span>{' '}
                ({pendingImport.rows.length} rows, {pendingImport.headers.length}{' '}
                columns) into{' '}
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {activeSheet.name}
                </span>
                .
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Choose whether to append these rows to the current sheet or
                replace the sheet columns and rows entirely.
              </p>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setPendingImport(null)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={importingSheet}
                onClick={() => void applyImportedData('append', pendingImport)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 whitespace-nowrap"
              >
                Append Rows
              </button>
              <button
                type="button"
                disabled={importingSheet}
                onClick={() => void applyImportedData('replace', pendingImport)}
                className="btn-brand-primary px-3.5 py-2 text-xs font-medium rounded-lg disabled:opacity-50 whitespace-nowrap"
              >
                Replace Sheet
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Column Right-Click Context Menu */}
      {columnMenu && activeSheet && isAdmin && (() => {
        const targetCol = activeSheet.columns.find((c) => c.id === columnMenu.colId);
        const currentPerm: ColumnPermissionMode =
          targetCol?.permission ?? (targetCol?.hidden ? 'hidden' : 'editable');
        return (
          <div
            role="menu"
            aria-label={`Column options for ${columnMenu.colLabel}`}
            style={{ top: columnMenu.y, left: columnMenu.x }}
            onMouseDown={(e) => e.stopPropagation()}
            className="fixed z-[60] w-48 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-lg"
          >
            <div className="px-3 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500 flex items-center gap-1.5">
              <Shield className="h-3 w-3" aria-hidden="true" />
              <span>Column access</span>
            </div>
            {(
              [
                { id: 'editable' as const, label: 'Editable', icon: Pencil },
                { id: 'readonly' as const, label: 'Read-only', icon: Lock },
                { id: 'hidden' as const, label: 'Hidden', icon: EyeOff },
              ]
            ).map((opt) => {
              const OptIcon = opt.icon;
              const isSelected = currentPerm === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  onClick={() => handleSetColumnPermission(columnMenu.colId, opt.id)}
                  className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center justify-between gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <OptIcon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                    <span>{opt.label}</span>
                  </span>
                  {isSelected && <Check className="h-3.5 w-3.5 text-slate-900 dark:text-slate-100" aria-hidden="true" />}
                </button>
              );
            })}
            <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const colIdx = activeSheet.columns.findIndex((c) => c.id === columnMenu.colId);
                if (colIdx >= 0) {
                  setFrozenColumnCount((prev) => (prev === colIdx + 1 ? 0 : colIdx + 1));
                }
                setColumnMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              <Pin className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
              <span>Freeze up to this column</span>
            </button>
            <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                if (targetCol) setConfiguringColumn(targetCol);
                setColumnMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              <Palette className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
              <span>Configure column…</span>
            </button>
            <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
            <button
              type="button"
              role="menuitem"
              disabled={activeSheet.columns.length <= 1}
              onClick={() => void handleDeleteColumn(columnMenu.colId)}
              className="w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-2 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Delete</span>
            </button>
          </div>
        );
      })()}

      {/* Cell Contextual Right-Click Menu */}
      {cellContextMenu && activeSheet && (() => {
        const targetRow = rowById.get(cellContextMenu.rowId);
        const targetCol = activeSheet.columns.find((c) => c.id === cellContextMenu.colId);
        if (!targetRow || !targetCol) return null;
        const cellVal = targetRow.cells[targetCol.id] ?? '';
        const colReadOnly =
          !isAdmin &&
          (targetCol.permission === 'readonly' ||
            targetCol.permission === 'hidden' ||
            Boolean(targetCol.hidden));
        return (
          <div
            role="menu"
            aria-label="Cell actions"
            style={{ top: cellContextMenu.y, left: cellContextMenu.x }}
            onMouseDown={(e) => e.stopPropagation()}
            className="fixed z-[60] w-52 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-lg"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                if (navigator.clipboard?.writeText) {
                  void navigator.clipboard.writeText(cellVal);
                }
                showToast('Cell value copied.');
                setCellContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Copy className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              <span>Copy value</span>
            </button>
            {canEdit && !colReadOnly && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void handleCommitCell(targetRow, targetCol.id, '');
                  setCellContextMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <X className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <span>Clear cell</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setBottomCellMenuPanel('comment');
                setCellContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <MessageSquarePlus className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              <span>Add comment</span>
            </button>
            <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void handleSortSheetByColumn(targetCol, 'asc');
                setCellContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ArrowDownAZ className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              <span>Sort A → Z</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                void handleSortSheetByColumn(targetCol, 'desc');
                setCellContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ArrowUpZA className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              <span>Sort Z → A</span>
            </button>
            {canEdit && (
              <>
                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    void handleAddRow(cellContextMenu.rowIndex);
                    setCellContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  <span>Insert row above</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    void handleAddRow(cellContextMenu.rowIndex + 1);
                    setCellContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  <span>Insert row below</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    handleDuplicateRowById(cellContextMenu.rowId);
                    setCellContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Copy className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  <span>Duplicate row</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    void handleDeleteRow(cellContextMenu.rowId);
                    setCellContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Delete row</span>
                </button>
              </>
            )}
          </div>
        );
      })()}

      {/* Row Gutter Contextual Right-Click Menu */}
      {rowContextMenu && activeSheet && canEdit && (
        <div
          role="menu"
          aria-label="Row actions"
          style={{ top: rowContextMenu.y, left: rowContextMenu.x }}
          onMouseDown={(e) => e.stopPropagation()}
          className="fixed z-[60] w-48 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void handleAddRow(rowContextMenu.rowIndex);
              setRowContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Plus className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <span>Insert row above</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void handleAddRow(rowContextMenu.rowIndex + 1);
              setRowContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Plus className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <span>Insert row below</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              handleDuplicateRowById(rowContextMenu.rowId);
              setRowContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Copy className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <span>Duplicate row</span>
          </button>
          <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void handleDeleteRow(rowContextMenu.rowId);
              setRowContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Delete row</span>
          </button>
          {normalizedRange && normalizedRange.rowCount > 1 && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setRowContextMenu(null);
                setBulkDeleteConfirmOpen(true);
              }}
              className="w-full px-3 py-1.5 text-left text-xs font-medium flex items-center gap-2 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Delete {normalizedRange.rowCount} selected rows…</span>
            </button>
          )}
        </div>
      )}

      {/* Floating Find & Replace Dialog */}
      <FindReplaceDialog
        open={Boolean(activeSheet && findReplaceOpen)}
        onClose={() => setFindReplaceOpen(false)}
        findValue={search}
        onFindChange={setSearch}
        replaceValue={replaceQuery}
        onReplaceChange={setReplaceQuery}
        matchCase={findMatchCase}
        onMatchCaseChange={setFindMatchCase}
        matchWholeCell={findMatchWholeCell}
        onMatchWholeCellChange={setFindMatchWholeCell}
        matchCount={searchMatches.length}
        activeMatchIndex={activeMatchIdx}
        onPrevMatch={() => handleStepMatch(-1)}
        onNextMatch={() => handleStepMatch(1)}
        onReplaceCurrent={handleReplaceCurrentMatch}
        onReplaceAll={handleReplaceAllMatches}
        canEdit={canEdit}
      />

      {/* Individual Lead Row Tags Popover */}
      {rowTagPopover &&
        activeSheet &&
        (() => {
          const targetRow = rowById.get(rowTagPopover.rowId);
          if (!targetRow) return null;
          const assignedTags = targetRow.tags ?? [];

          return (
            <div
              ref={rowTagPopoverRef}
              role="dialog"
              aria-label="Manage lead tags"
              onMouseDown={(e) => e.stopPropagation()}
              style={
                rowTagPopover.openUp
                  ? {
                      bottom: window.innerHeight - rowTagPopover.top,
                      left: rowTagPopover.left,
                    }
                  : {
                      top: rowTagPopover.top,
                      left: rowTagPopover.left,
                    }
              }
              className="fixed z-[70] w-64 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 shadow-xl"
            >
              <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Lead Tags
                </span>
                <button
                  type="button"
                  onClick={() => setRowTagPopover(null)}
                  aria-label="Close tags popover"
                  className="p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {assignedTags.length > 0 && (
                <div className="mt-2.5 flex items-center gap-1.5 flex-wrap">
                  {assignedTags.map((tag) => {
                    const tagStyle = getTagBadgeStyles(tag.color);
                    return (
                      <span
                        key={tag.id}
                        style={{
                          backgroundColor: tagStyle.backgroundColor,
                          borderColor: tagStyle.borderColor,
                        }}
                        className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium text-slate-800 dark:text-slate-100"
                      >
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: tagStyle.dotColor }}
                          className="h-1.5 w-1.5 rounded-full shrink-0"
                        />
                        <span className="truncate max-w-[140px]">
                          {tag.label}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void handleUpdateRowTags(
                              targetRow.id,
                              assignedTags.filter((t) => t.id !== tag.id)
                            )
                          }
                          aria-label={`Remove ${tag.label} tag`}
                          className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                        >
                          <X className="h-2.5 w-2.5" aria-hidden="true" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {sheetAvailableTags.length > 0 && (
                <div className="mt-2.5">
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                    Existing tags
                  </p>
                  <div className="flex items-center gap-1.5 flex-wrap max-h-24 overflow-y-auto">
                    {sheetAvailableTags.map((tag) => {
                      const isActive = assignedTags.some(
                        (t) =>
                          t.label.toLowerCase() === tag.label.toLowerCase()
                      );
                      const tagStyle = getTagBadgeStyles(tag.color);
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() => handleToggleRowTag(targetRow, tag)}
                          style={{
                            backgroundColor: tagStyle.backgroundColor,
                            borderColor: tagStyle.borderColor,
                          }}
                          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium text-slate-800 dark:text-slate-100 transition-all ${
                            isActive
                              ? 'ring-1 ring-slate-900 dark:ring-slate-100'
                              : 'opacity-80 hover:opacity-100'
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            style={{ backgroundColor: tagStyle.dotColor }}
                            className="h-1.5 w-1.5 rounded-full shrink-0"
                          />
                          <span className="truncate max-w-[120px]">
                            {tag.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAddCustomRowTag(
                    targetRow,
                    newRowTagLabel,
                    newRowTagColor
                  );
                }}
                className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2"
              >
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newRowTagLabel}
                    onChange={(e) => setNewRowTagLabel(e.target.value)}
                    maxLength={32}
                    placeholder="New tag..."
                    aria-label="New lead tag name"
                    autoFocus
                    className="flex-1 min-w-0 h-7 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-slate-900 dark:focus:border-slate-400"
                  />
                  <button
                    type="submit"
                    disabled={!newRowTagLabel.trim()}
                    className="btn-brand-primary h-7 px-2.5 text-xs font-medium rounded-md disabled:opacity-40 whitespace-nowrap"
                  >
                    Add
                  </button>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {TAG_COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.hex}
                      type="button"
                      onClick={() => setNewRowTagColor(preset.hex)}
                      title={preset.name}
                      aria-label={`Select ${preset.name} tag color`}
                      style={{ backgroundColor: preset.hex }}
                      className={`h-4 w-4 rounded-full transition-transform ${
                        newRowTagColor.toLowerCase() ===
                        preset.hex.toLowerCase()
                          ? 'ring-2 ring-offset-1 ring-slate-900 dark:ring-slate-100 dark:ring-offset-slate-900 scale-110'
                          : 'hover:scale-105'
                      }`}
                    />
                  ))}
                  <label
                    title="Custom tag color"
                    className="h-4 w-4 rounded-full border border-slate-300 dark:border-slate-600 cursor-pointer overflow-hidden"
                    style={{
                      background:
                        'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ef4444)',
                    }}
                  >
                    <input
                      type="color"
                      value={newRowTagColor}
                      onChange={(e) => setNewRowTagColor(e.target.value)}
                      aria-label="Custom lead tag color"
                      className="sr-only"
                    />
                  </label>
                </div>
              </form>
            </div>
          );
        })()}

      {/* Column Heading Hover Filter Popover */}
      {columnFilterPopover &&
        activeSheet &&
        (() => {
          const targetCol = activeSheet.columns.find(
            (c) => c.id === columnFilterPopover.colId
          );
          if (!targetCol) return null;

          const uniqueValues = Array.from(
            new Set(activeSheet.rows.map((r) => r.cells[targetCol.id] ?? ''))
          ).sort((a, b) => compareCellValues(a, b));

          const searchNeedle = colFilterSearch.trim().toLowerCase();
          const matchingUniqueValues = searchNeedle
            ? uniqueValues.filter((v) =>
                (v || '(Blanks)').toLowerCase().includes(searchNeedle)
              )
            : uniqueValues;

          const needsValueInput =
            colFilterDraftCondition === 'contains' ||
            colFilterDraftCondition === 'equals' ||
            colFilterDraftCondition === 'gt' ||
            colFilterDraftCondition === 'lt';

          return (
            <div
              ref={columnFilterPopoverRef}
              role="dialog"
              aria-label={`Filter column ${targetCol.label}`}
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                top: columnFilterPopover.top,
                left: columnFilterPopover.left,
              }}
              className="fixed z-[75] w-72 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 shadow-2xl space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                  Filter · {targetCol.label}
                </span>
                <button
                  type="button"
                  onClick={() => setColumnFilterPopover(null)}
                  aria-label="Close column filter"
                  className="p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleSortSheetByColumn(targetCol, 'asc')}
                  className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1"
                >
                  <ArrowDownAZ className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sort A → Z</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSortSheetByColumn(targetCol, 'desc')}
                  className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1"
                >
                  <ArrowUpZA className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sort Z → A</span>
                </button>
              </div>

              <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Filter by condition
                </span>
                <select
                  value={colFilterDraftCondition}
                  onChange={(e) =>
                    setColFilterDraftCondition(
                      e.target.value as ColumnFilterCondition
                    )
                  }
                  aria-label="Filter condition"
                  className="w-full h-7 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none"
                >
                  <option value="none">None</option>
                  <option value="empty">Is empty</option>
                  <option value="not_empty">Is not empty</option>
                  <option value="contains">Text contains</option>
                  <option value="equals">Text is exactly</option>
                  <option value="gt">Greater than</option>
                  <option value="lt">Less than</option>
                </select>
                {needsValueInput && (
                  <input
                    type="text"
                    value={colFilterDraftConditionValue}
                    onChange={(e) =>
                      setColFilterDraftConditionValue(e.target.value)
                    }
                    placeholder="Value..."
                    aria-label="Condition value"
                    className="w-full h-7 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none"
                  />
                )}
              </div>

              <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-slate-500 dark:text-slate-400">
                    Filter by values
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setColFilterDraftValues(null)}
                      className="text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      onClick={() => setColFilterDraftValues(new Set())}
                      className="text-slate-500 dark:text-slate-400 hover:underline"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  value={colFilterSearch}
                  onChange={(e) => setColFilterSearch(e.target.value)}
                  placeholder="Search values..."
                  aria-label="Search filter values"
                  className="w-full h-7 px-2 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none"
                />
                <div className="max-h-36 overflow-y-auto rounded-md border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800/70">
                  {matchingUniqueValues.length === 0 ? (
                    <p className="p-2 text-[11px] text-slate-400 text-center">
                      No matching values
                    </p>
                  ) : (
                    matchingUniqueValues.map((val) => {
                      const isChecked =
                        colFilterDraftValues === null ||
                        colFilterDraftValues.has(val);
                      return (
                        <label
                          key={val || '__blank__'}
                          className="flex items-center gap-2 px-2 py-1.5 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => {
                              const next =
                                colFilterDraftValues === null
                                  ? new Set(uniqueValues)
                                  : new Set(colFilterDraftValues);
                              if (next.has(val)) {
                                next.delete(val);
                              } else {
                                next.add(val);
                              }
                              setColFilterDraftValues(
                                next.size === uniqueValues.length ? null : next
                              );
                            }}
                            className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600"
                          />
                          <span className="truncate">
                            {val || (
                              <span className="italic text-slate-400">
                                (Blanks)
                              </span>
                            )}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="pt-1 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setColumnFilters((prev) => {
                      const next = { ...prev };
                      delete next[targetCol.id];
                      return next;
                    });
                    setColumnFilterPopover(null);
                  }}
                  className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
                >
                  Clear filter
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setColumnFilterPopover(null)}
                    className="h-7 px-2.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                    <button
                      type="button"
                      onClick={() => {
                        const hasValueFilter = colFilterDraftValues !== null;
                        const hasCondition = colFilterDraftCondition !== 'none';
                        setColumnFilters((prev) => {
                          const next = { ...prev };
                          if (!hasValueFilter && !hasCondition) {
                            delete next[targetCol.id];
                          } else {
                            next[targetCol.id] = {
                              selectedValues: colFilterDraftValues
                                ? Array.from(colFilterDraftValues)
                                : null,
                              condition: colFilterDraftCondition,
                              conditionValue: colFilterDraftConditionValue,
                            };
                          }
                          return next;
                        });
                        setColumnFilterPopover(null);
                      }}
                      className="btn-brand-primary h-7 px-3 text-xs font-medium rounded-md"
                    >
                    Apply
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Remove Duplicates Modal */}
      {removeDuplicatesOpen && activeSheet && (
        <div
          onClick={() => {
            if (!savingBottomAction) setRemoveDuplicatesOpen(false);
          }}
          className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-slate-900/40 dark:bg-black/60"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="remove-duplicates-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl"
          >
            <div className="flex items-center justify-between pb-3.5 border-b border-slate-200 dark:border-slate-800">
              <h2
                id="remove-duplicates-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100"
              >
                Remove duplicates
              </h2>
              <button
                type="button"
                disabled={savingBottomAction}
                onClick={() => setRemoveDuplicatesOpen(false)}
                aria-label="Close dialog"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs text-slate-600 dark:text-slate-300">
              <p>
                {normalizedRange && normalizedRange.rowCount > 1
                  ? `Checking ${duplicatePreviewStats.totalInScope} selected rows (${activeCellInfo?.rangeLabel}).`
                  : `Checking all ${duplicatePreviewStats.totalInScope} rows in ${activeSheet.name}.`}
              </p>

              <div className="flex items-center justify-between">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  Columns to analyze
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setDedupeColIds(
                        new Set(activeSheet.columns.map((c) => c.id))
                      )
                    }
                    className="text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => setDedupeColIds(new Set())}
                    className="text-slate-500 hover:underline"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                {activeSheet.columns.map((col, idx) => (
                  <label
                    key={col.id}
                    className="flex items-center gap-2.5 px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={dedupeColIds.has(col.id)}
                      onChange={() =>
                        setDedupeColIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(col.id)) {
                            next.delete(col.id);
                          } else {
                            next.add(col.id);
                          }
                          return next;
                        })
                      }
                      className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600"
                    />
                    <span className="font-mono text-[11px] text-slate-400 w-5">
                      {colIndexToLetter(idx)}
                    </span>
                    <span className="text-slate-800 dark:text-slate-100 truncate">
                      {col.label}
                    </span>
                  </label>
                ))}
              </div>

              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs text-slate-700 dark:text-slate-200">
                {dedupeColIds.size === 0 ? (
                  <span>Select at least one column to check for duplicates.</span>
                ) : (
                  <span>
                    <strong className="font-semibold">
                      {duplicatePreviewStats.duplicateCount}
                    </strong>{' '}
                    duplicate row
                    {duplicatePreviewStats.duplicateCount === 1 ? '' : 's'} found ·{' '}
                    <strong className="font-semibold">
                      {duplicatePreviewStats.remainingCount}
                    </strong>{' '}
                    unique row
                    {duplicatePreviewStats.remainingCount === 1 ? '' : 's'} will remain.
                  </span>
                )}
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={savingBottomAction}
                onClick={() => setRemoveDuplicatesOpen(false)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  savingBottomAction ||
                  dedupeColIds.size === 0 ||
                  duplicatePreviewStats.duplicateCount === 0
                }
                onClick={() => void handleConfirmRemoveDuplicates()}
                className="btn-brand-primary px-3.5 py-2 text-xs font-medium rounded-lg disabled:opacity-40"
              >
                {savingBottomAction ? 'Removing...' : 'Remove duplicates'}
              </button>
            </div>
          </div>
        </div>
      )}
      {unsavedExitModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-[1px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-changes-title"
          onClick={() => setUnsavedExitModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2
              id="unsaved-changes-title"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              Unsaved changes
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              You have{' '}
              <strong className="font-semibold text-slate-900 dark:text-slate-100">
                {pendingChangeCount}
              </strong>{' '}
              unsaved change{pendingChangeCount === 1 ? '' : 's'} in{' '}
              <span className="font-medium text-slate-900 dark:text-slate-100">
                {activeSheet?.name ?? 'this sheet'}
              </span>
              . Save them before closing or discard them.
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={dirtyTracker.saving}
                onClick={() => setUnsavedExitModalOpen(false)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Keep editing
              </button>
              <button
                type="button"
                disabled={dirtyTracker.saving}
                onClick={() => {
                  handleDiscardChanges();
                  executeCloseSheetOverlay();
                }}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
              >
                Discard &amp; close
              </button>
              <button
                type="button"
                disabled={dirtyTracker.saving}
                onClick={async () => {
                  const ok = await handleSaveSheetChanges();
                  if (ok) {
                    executeCloseSheetOverlay();
                  }
                }}
                className="btn-brand-primary px-3.5 py-2 text-xs font-medium rounded-lg disabled:opacity-40"
              >
                {dirtyTracker.saving ? 'Saving...' : 'Save & close'}
              </button>
            </div>
          </div>
        </div>
      )}
      {configuringColumn && activeSheet && (
        <ColumnSettingsModal
          column={configuringColumn}
          rows={activeSheet.rows}
          onSave={handleSaveColumnSettings}
          onClose={() => setConfiguringColumn(null)}
        />
      )}

      {dataToolsTab && activeSheet && (
        <DataToolsModal
          initialTab={dataToolsTab}
          columns={activeSheet.columns}
          rows={activeSheet.rows}
          selectedRowCount={normalizedRange ? normalizedRange.rowCount : 0}
          selectedRangeLabel={activeCellInfo?.rangeLabel ?? null}
          sortRules={multiSortRules}
          conditionalRules={conditionalRules}
          canEdit={canEdit}
          onApplyMultiSort={handleApplyMultiSort}
          onSaveConditionalRules={handleSaveConditionalRules}
          onDeleteDuplicateRows={(ids) =>
            handleDeleteRowsByIds(ids, 'Removed duplicate email rows')
          }
          onBulkEditColumn={handleBulkEditColumn}
          onBulkClearSelection={handleBulkClearSelection}
          onRequestBulkDeleteSelection={() => setBulkDeleteConfirmOpen(true)}
          onClose={() => setDataToolsTab(null)}
        />
      )}

      {bulkDeleteConfirmOpen && activeSheet && normalizedRange && (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center bg-slate-950/50 backdrop-blur-[1px] p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bulk-delete-title"
          onClick={() => setBulkDeleteConfirmOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2
              id="bulk-delete-title"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              Delete {normalizedRange.rowCount} selected row
              {normalizedRange.rowCount === 1 ? '' : 's'}?
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              This removes the selected rows from the current sheet draft. You can undo or discard before saving.
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setBulkDeleteConfirmOpen(false)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const ids = displayedSheetRows
                    .slice(normalizedRange.minRow, normalizedRange.maxRow + 1)
                    .map((r) => r.id);
                  setBulkDeleteConfirmOpen(false);
                  handleDeleteRowsByIds(ids, 'Bulk deleted rows');
                }}
                className="px-3.5 py-2 text-xs font-medium rounded-lg bg-red-600 hover:bg-red-700 text-white"
              >
                Delete rows
              </button>
            </div>
          </div>
        </div>
      )}

      <GmailSyncModal
        open={gmailSyncOpen}
        onClose={() => setGmailSyncOpen(false)}
        summaries={summaries}
        initialPipelineId={selectedSheetId}
        onNavigateSection={onNavigateSection}
      />

      {accessModalPipeline && (
        <PipelineAccessModal
          pipeline={accessModalPipeline}
          canManage={isAdmin || userRole === 'Editor'}
          onClose={() => setAccessModalPipeline(null)}
          onUpdated={(updated) => {
            setSummaries((prev) =>
              prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s))
            );
            setAccessModalPipeline(null);
          }}
        />
      )}
    </>
  );
}
