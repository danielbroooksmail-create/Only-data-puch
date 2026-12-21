import type { SpreadsheetStore } from './types.ts';
import { getRawCellByIndex, setComputedCell } from './model.ts';

// ---------------------------------------------------------------------------
// Error Model
// ---------------------------------------------------------------------------

export type FormulaErrorCode =
  | '#DIV/0!'
  | '#VALUE!'
  | '#REF!'
  | '#NAME?'
  | '#N/A'
  | '#CIRCULAR!'
  | '#ERROR!';

export interface FormulaErrorValue {
  readonly kind: 'error';
  readonly code: FormulaErrorCode;
  readonly message: string;
}

export type FormulaScalar = string | number | boolean | null | FormulaErrorValue;

export function makeFormulaError(
  code: FormulaErrorCode,
  message: string
): FormulaErrorValue {
  return { kind: 'error', code, message };
}

export function isFormulaError(value: FormulaScalar): value is FormulaErrorValue {
  return typeof value === 'object' && value !== null && value.kind === 'error';
}

export function isFormulaErrorText(value: string): boolean {
  return (
    value === '#DIV/0!' ||
    value === '#VALUE!' ||
    value === '#REF!' ||
    value === '#NAME?' ||
    value === '#N/A' ||
    value === '#CIRCULAR!' ||
    value === '#ERROR!'
  );
}

export function isFormulaInput(raw: string | undefined | null): boolean {
  return typeof raw === 'string' && raw.length > 1 && raw[0] === '=';
}

// ---------------------------------------------------------------------------
// Column Letter <-> Index Utilities
// ---------------------------------------------------------------------------

export function columnLettersToIndex(letters: string): number {
  let col = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    const code = upper.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    col = col * 26 + (code - 64);
  }
  return col - 1;
}

export function columnIndexToLetters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export interface CellRef {
  col: number;
  row: number;
  absCol: boolean;
  absRow: boolean;
}

export function parseCellRefToken(raw: string): CellRef | null {
  const m = /^(\$?)([A-Za-z]+)(\$?)(\d+)$/.exec(raw);
  if (!m) return null;
  const col = columnLettersToIndex(m[2]);
  const rowNum = Number(m[4]);
  if (col < 0 || !Number.isInteger(rowNum) || rowNum < 1) return null;
  return {
    col,
    row: rowNum - 1,
    absCol: m[1] === '$',
    absRow: m[3] === '$',
  };
}

/**
 * Shifts relative cell references inside a formula string when copy/filling by (dRow, dCol).
 * Absolute references (`$A`, `$1`, `$A$1`) stay locked.
 */
export function shiftFormulaReferences(
  formula: string,
  dRow: number,
  dCol: number
): string {
  if (!isFormulaInput(formula) || (dRow === 0 && dCol === 0)) return formula;
  let out = '=';
  const src = formula.slice(1);
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') {
      // Skip string literal intact
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      out += src.slice(i, j);
      i = j;
      continue;
    }
    const rest = src.slice(i);
    const refMatch = /^(\$?[A-Za-z]+\$?\d+)(?!\s*\()/.exec(rest);
    if (refMatch) {
      // Ensure not preceded by an identifier character
      const prev = i > 0 ? src[i - 1] : '';
      if (!/[A-Za-z0-9_$]/.test(prev)) {
        const parsed = parseCellRefToken(refMatch[1]);
        if (parsed) {
          const nextCol = parsed.absCol ? parsed.col : Math.max(0, parsed.col + dCol);
          const nextRow = parsed.absRow ? parsed.row : Math.max(0, parsed.row + dRow);
          out += `${parsed.absCol ? '$' : ''}${columnIndexToLetters(nextCol)}${parsed.absRow ? '$' : ''}${nextRow + 1}`;
          i += refMatch[1].length;
          continue;
        }
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------

type TokenKind =
  | 'number'
  | 'string'
  | 'ident'
  | 'cell'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'colon'
  | 'percent'
  | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
}

function tokenize(source: string): { tokens: Token[]; error?: FormulaErrorValue } {
  const tokens: Token[] = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', value: '(' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', value: ')' });
      i += 1;
      continue;
    }
    if (ch === ',' || ch === ';') {
      tokens.push({ kind: 'comma', value: ',' });
      i += 1;
      continue;
    }
    if (ch === ':') {
      tokens.push({ kind: 'colon', value: ':' });
      i += 1;
      continue;
    }
    if (ch === '%') {
      tokens.push({ kind: 'percent', value: '%' });
      i += 1;
      continue;
    }
    if (ch === '"') {
      let str = '';
      i += 1;
      let closed = false;
      while (i < len) {
        if (source[i] === '"') {
          if (source[i + 1] === '"') {
            str += '"';
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        str += source[i];
        i += 1;
      }
      if (!closed) {
        return { tokens, error: makeFormulaError('#ERROR!', 'Unterminated string literal.') };
      }
      tokens.push({ kind: 'string', value: str });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>' || two === '!=') {
      tokens.push({ kind: 'op', value: two === '!=' ? '<>' : two });
      i += 2;
      continue;
    }
    if (
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '^' ||
      ch === '&' ||
      ch === '=' ||
      ch === '<' ||
      ch === '>'
    ) {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < len && /[0-9]/.test(source[i + 1]))) {
      let start = i;
      let hasDot = false;
      while (i < len) {
        const c = source[i];
        if (/[0-9]/.test(c)) {
          i += 1;
        } else if (c === '.' && !hasDot) {
          hasDot = true;
          i += 1;
        } else if ((c === 'e' || c === 'E') && i > start) {
          i += 1;
          if (source[i] === '+' || source[i] === '-') i += 1;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'number', value: source.slice(start, i) });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_.$]/.test(source[i])) {
        i += 1;
      }
      const word = source.slice(start, i);
      if (parseCellRefToken(word)) {
        // Peek ahead: if followed by `(`, treat as identifier/function name
        let k = i;
        while (k < len && source[k] === ' ') k += 1;
        if (source[k] === '(') {
          tokens.push({ kind: 'ident', value: word });
        } else {
          tokens.push({ kind: 'cell', value: word });
        }
      } else {
        tokens.push({ kind: 'ident', value: word });
      }
      continue;
    }
    return {
      tokens,
      error: makeFormulaError('#ERROR!', `Unexpected character "${ch}".`),
    };
  }

  tokens.push({ kind: 'eof', value: '' });
  return { tokens };
}

// ---------------------------------------------------------------------------
// AST & Recursive-Descent Parser
// ---------------------------------------------------------------------------

export type FormulaAst =
  | { kind: 'number'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'cell'; ref: CellRef }
  | { kind: 'range'; start: CellRef; end: CellRef }
  | { kind: 'unary'; op: '+' | '-'; operand: FormulaAst }
  | { kind: 'percent'; operand: FormulaAst }
  | { kind: 'binary'; op: string; left: FormulaAst; right: FormulaAst }
  | { kind: 'call'; name: string; args: FormulaAst[] }
  | { kind: 'error'; error: FormulaErrorValue };

export interface CompiledFormula {
  raw: string;
  ast: FormulaAst;
  directRefs: Array<{ row: number; col: number }>;
  ranges: Array<{ minRow: number; maxRow: number; minCol: number; maxCol: number }>;
}

function collectAstReferences(
  node: FormulaAst,
  directRefs: Array<{ row: number; col: number }>,
  ranges: Array<{ minRow: number; maxRow: number; minCol: number; maxCol: number }>
) {
  switch (node.kind) {
    case 'cell':
      directRefs.push({ row: node.ref.row, col: node.ref.col });
      break;
    case 'range':
      ranges.push({
        minRow: Math.min(node.start.row, node.end.row),
        maxRow: Math.max(node.start.row, node.end.row),
        minCol: Math.min(node.start.col, node.end.col),
        maxCol: Math.max(node.start.col, node.end.col),
      });
      break;
    case 'unary':
    case 'percent':
      collectAstReferences(node.operand, directRefs, ranges);
      break;
    case 'binary':
      collectAstReferences(node.left, directRefs, ranges);
      collectAstReferences(node.right, directRefs, ranges);
      break;
    case 'call':
      for (let i = 0; i < node.args.length; i += 1) {
        collectAstReferences(node.args[i], directRefs, ranges);
      }
      break;
    default:
      break;
  }
}

export function compileFormula(raw: string): CompiledFormula {
  const expr = raw.startsWith('=') ? raw.slice(1) : raw;
  const lex = tokenize(expr);
  if (lex.error) {
    return { raw, ast: { kind: 'error', error: lex.error }, directRefs: [], ranges: [] };
  }
  const tokens = lex.tokens;
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseComparison = (): FormulaAst => {
    let left = parseConcat();
    while (
      peek().kind === 'op' &&
      (peek().value === '=' ||
        peek().value === '<>' ||
        peek().value === '<' ||
        peek().value === '<=' ||
        peek().value === '>' ||
        peek().value === '>=')
    ) {
      const op = consume().value;
      const right = parseConcat();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseConcat = (): FormulaAst => {
    let left = parseAdditive();
    while (peek().kind === 'op' && peek().value === '&') {
      const op = consume().value;
      const right = parseAdditive();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseAdditive = (): FormulaAst => {
    let left = parseMultiplicative();
    while (peek().kind === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseMultiplicative();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parseMultiplicative = (): FormulaAst => {
    let left = parsePower();
    while (peek().kind === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = consume().value;
      const right = parsePower();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  };

  const parsePower = (): FormulaAst => {
    const left = parseUnary();
    if (peek().kind === 'op' && peek().value === '^') {
      consume();
      const right = parsePower();
      return { kind: 'binary', op: '^', left, right };
    }
    return left;
  };

  const parseUnary = (): FormulaAst => {
    if (peek().kind === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value as '+' | '-';
      const operand = parseUnary();
      return { kind: 'unary', op, operand };
    }
    return parsePostfix();
  };

  const parsePostfix = (): FormulaAst => {
    let exprNode = parsePrimary();
    while (peek().kind === 'percent') {
      consume();
      exprNode = { kind: 'percent', operand: exprNode };
    }
    return exprNode;
  };

  const parsePrimary = (): FormulaAst => {
    const tok = peek();
    if (tok.kind === 'number') {
      consume();
      const n = Number(tok.value);
      if (!Number.isFinite(n)) {
        return { kind: 'error', error: makeFormulaError('#VALUE!', 'Invalid number literal.') };
      }
      return { kind: 'number', value: n };
    }
    if (tok.kind === 'string') {
      consume();
      return { kind: 'string', value: tok.value };
    }
    if (tok.kind === 'cell') {
      consume();
      const start = parseCellRefToken(tok.value);
      if (!start) {
        return { kind: 'error', error: makeFormulaError('#REF!', `Invalid cell reference "${tok.value}".`) };
      }
      if (peek().kind === 'colon') {
        consume();
        const endTok = peek();
        if (endTok.kind !== 'cell') {
          return { kind: 'error', error: makeFormulaError('#REF!', 'Expected valid end cell in range.') };
        }
        consume();
        const end = parseCellRefToken(endTok.value);
        if (!end) {
          return { kind: 'error', error: makeFormulaError('#REF!', `Invalid range end "${endTok.value}".`) };
        }
        return { kind: 'range', start, end };
      }
      return { kind: 'cell', ref: start };
    }
    if (tok.kind === 'ident') {
      consume();
      const upper = tok.value.toUpperCase();
      if (peek().kind === 'lparen') {
        consume();
        const args: FormulaAst[] = [];
        if (peek().kind !== 'rparen') {
          while (true) {
            args.push(parseComparison());
            if (peek().kind === 'comma') {
              consume();
              continue;
            }
            break;
          }
        }
        if (peek().kind !== 'rparen') {
          return { kind: 'error', error: makeFormulaError('#ERROR!', `Missing ")" for function ${upper}.`) };
        }
        consume();
        return { kind: 'call', name: upper, args };
      }
      if (upper === 'TRUE') return { kind: 'boolean', value: true };
      if (upper === 'FALSE') return { kind: 'boolean', value: false };
      return {
        kind: 'error',
        error: makeFormulaError('#NAME?', `Unrecognized name "${tok.value}".`),
      };
    }
    if (tok.kind === 'lparen') {
      consume();
      const inner = parseComparison();
      if (peek().kind !== 'rparen') {
        return { kind: 'error', error: makeFormulaError('#ERROR!', 'Missing closing parenthesis ")".') };
      }
      consume();
      return inner;
    }
    return {
      kind: 'error',
      error: makeFormulaError(
        '#ERROR!',
        tok.kind === 'eof' ? 'Unexpected end of formula.' : `Unexpected token "${tok.value}".`
      ),
    };
  };

  let ast: FormulaAst;
  try {
    ast = parseComparison();
    if (peek().kind !== 'eof') {
      ast = {
        kind: 'error',
        error: makeFormulaError('#ERROR!', `Unexpected token "${peek().value}".`),
      };
    }
  } catch (err) {
    ast = {
      kind: 'error',
      error: makeFormulaError('#ERROR!', err instanceof Error ? err.message : 'Invalid formula syntax.'),
    };
  }

  const directRefs: Array<{ row: number; col: number }> = [];
  const ranges: Array<{ minRow: number; maxRow: number; minCol: number; maxCol: number }> = [];
  collectAstReferences(ast, directRefs, ranges);

  return { raw, ast, directRefs, ranges };
}

// ---------------------------------------------------------------------------
// Value Conversion & Criteria Matching
// ---------------------------------------------------------------------------

function toStrictNumber(val: FormulaScalar): number | null {
  if (val === null || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'object') return null;
  const trimmed = val.trim();
  if (trimmed === '') return 0;
  const isPercent = trimmed.endsWith('%');
  const cleaned = trimmed
    .replace(/[$€£¥₹%,\s_]/g, '')
    .replace(/^\((.+)\)$/, '-$1');
  if (!cleaned || !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(cleaned)) {
    return null;
  }
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return isPercent ? n / 100 : n;
}

function toBoolean(val: FormulaScalar): boolean | null {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  if (val === null || val === '') return false;
  if (typeof val === 'object') return null;
  const lower = val.trim().toLowerCase();
  if (lower === 'true' || lower === 'yes') return true;
  if (lower === 'false' || lower === 'no' || lower === '') return false;
  const num = toStrictNumber(val);
  return num !== null ? num !== 0 : null;
}

function toDisplayString(val: FormulaScalar): string {
  if (val === null) return '';
  if (isFormulaError(val)) return val.code;
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '#ERROR!';
    // Avoid floating point noise like 0.30000000000000004
    const rounded = Math.abs(val) > 1e-12 ? Number(val.toPrecision(12)) : 0;
    return String(rounded);
  }
  return val;
}

function parseRawCellAsScalar(raw: string): FormulaScalar {
  if (raw === '') return '';
  if (isFormulaErrorText(raw)) {
    return makeFormulaError(raw as FormulaErrorCode, `Formula error ${raw}`);
  }
  const upper = raw.trim().toUpperCase();
  if (upper === 'TRUE') return true;
  if (upper === 'FALSE') return false;
  const trimmed = raw.trim();
  // Plain numeric strings (avoid coercing dates or phone numbers)
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return raw;
}

function parseDateParts(raw: FormulaScalar): { year: number; month: number; day: number } | null {
  const s = toDisplayString(raw).trim();
  if (!s) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (
      probe.getUTCFullYear() === year &&
      probe.getUTCMonth() === month - 1 &&
      probe.getUTCDate() === day
    ) {
      return { year, month, day };
    }
    return null;
  }
  const ts = Date.parse(s);
  if (!Number.isFinite(ts)) return null;
  const dt = new Date(ts);
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

function compareScalars(a: FormulaScalar, b: FormulaScalar): number {
  const na = toStrictNumber(a);
  const nb = toStrictNumber(b);
  const aIsNumLike = typeof a === 'number' || (typeof a === 'string' && a.trim() !== '' && na !== null);
  const bIsNumLike = typeof b === 'number' || (typeof b === 'string' && b.trim() !== '' && nb !== null);
  if (aIsNumLike && bIsNumLike && na !== null && nb !== null) {
    return na - nb;
  }
  const sa = toDisplayString(a).toLowerCase();
  const sb = toDisplayString(b).toLowerCase();
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

function matchesCriteria(cellVal: FormulaScalar, criteria: FormulaScalar): boolean {
  if (isFormulaError(cellVal) || isFormulaError(criteria)) return false;
  if (typeof criteria === 'number') {
    const n = toStrictNumber(cellVal);
    return cellVal !== '' && n !== null && n === criteria;
  }
  if (typeof criteria === 'boolean') {
    return toBoolean(cellVal) === criteria;
  }
  const critStr = toDisplayString(criteria).trim();
  const opMatch = /^(>=|<=|<>|!=|>|<|=)(.*)$/.exec(critStr);
  if (opMatch) {
    const op = opMatch[1] === '!=' ? '<>' : opMatch[1];
    const rhsRaw = opMatch[2].trim();
    const rhsNum = toStrictNumber(rhsRaw);
    const cellNum = toStrictNumber(cellVal);
    const bothNumeric =
      rhsRaw !== '' &&
      rhsNum !== null &&
      cellVal !== '' &&
      cellNum !== null &&
      !/^\d{4}-\d{2}-\d{2}/.test(rhsRaw);

    if (bothNumeric) {
      if (op === '>') return cellNum > rhsNum;
      if (op === '>=') return cellNum >= rhsNum;
      if (op === '<') return cellNum < rhsNum;
      if (op === '<=') return cellNum <= rhsNum;
      if (op === '=') return cellNum === rhsNum;
      if (op === '<>') return cellNum !== rhsNum;
    } else {
      const cmp = toDisplayString(cellVal).toLowerCase().localeCompare(rhsRaw.toLowerCase());
      if (op === '>') return cmp > 0;
      if (op === '>=') return cmp >= 0;
      if (op === '<') return cmp < 0;
      if (op === '<=') return cmp <= 0;
      if (op === '=') return cmp === 0;
      if (op === '<>') return cmp !== 0;
    }
  }

  // Wildcard matching (* and ?) case-insensitive
  if (critStr.includes('*') || critStr.includes('?')) {
    const escaped = critStr
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    return new RegExp(`^${escaped}$`, 'i').test(toDisplayString(cellVal));
  }

  if (critStr === '') {
    return cellVal === null || toDisplayString(cellVal).trim() === '';
  }

  const critNum = toStrictNumber(critStr);
  const cellNum = toStrictNumber(cellVal);
  if (critNum !== null && cellVal !== '' && cellNum !== null && !/^\d{4}-\d{2}-\d{2}/.test(critStr)) {
    return cellNum === critNum;
  }

  return toDisplayString(cellVal).trim().toLowerCase() === critStr.toLowerCase();
}

// ---------------------------------------------------------------------------
// Evaluator Context
// ---------------------------------------------------------------------------

export interface FormulaEvalContext {
  rowCount: number;
  colCount: number;
  getCellScalar: (row: number, col: number) => FormulaScalar;
  now?: () => Date;
}

const KNOWN_FUNCTIONS = new Set([
  'SUM',
  'AVERAGE',
  'MIN',
  'MAX',
  'COUNT',
  'ROUND',
  'IF',
  'AND',
  'OR',
  'IFERROR',
  'CONCAT',
  'LEFT',
  'RIGHT',
  'LEN',
  'TRIM',
  'UPPER',
  'LOWER',
  'COUNTIF',
  'SUMIF',
  'TODAY',
  'NOW',
  'YEAR',
  'MONTH',
  'DAY',
]);

function flattenArgs(
  args: readonly FormulaAst[],
  ctx: FormulaEvalContext
): { values: FormulaScalar[]; error?: FormulaErrorValue } {
  const values: FormulaScalar[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.kind === 'range') {
      const minR = Math.min(arg.start.row, arg.end.row);
      const maxR = Math.max(arg.start.row, arg.end.row);
      const minC = Math.min(arg.start.col, arg.end.col);
      const maxC = Math.max(arg.start.col, arg.end.col);
      if (minR < 0 || minC < 0 || maxR >= ctx.rowCount || maxC >= ctx.colCount) {
        return {
          values,
          error: makeFormulaError('#REF!', 'Range reference is out of sheet bounds.'),
        };
      }
      for (let r = minR; r <= maxR; r += 1) {
        for (let c = minC; c <= maxC; c += 1) {
          values.push(ctx.getCellScalar(r, c));
        }
      }
    } else {
      values.push(evalAst(arg, ctx));
    }
  }
  return { values };
}

function collectRangeScalars(
  arg: FormulaAst,
  ctx: FormulaEvalContext
): { values: FormulaScalar[]; error?: FormulaErrorValue } {
  if (arg.kind === 'range') {
    const minR = Math.min(arg.start.row, arg.end.row);
    const maxR = Math.max(arg.start.row, arg.end.row);
    const minC = Math.min(arg.start.col, arg.end.col);
    const maxC = Math.max(arg.start.col, arg.end.col);
    if (minR < 0 || minC < 0 || maxR >= ctx.rowCount || maxC >= ctx.colCount) {
      return { values: [], error: makeFormulaError('#REF!', 'Range reference is out of sheet bounds.') };
    }
    const out: FormulaScalar[] = [];
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        out.push(ctx.getCellScalar(r, c));
      }
    }
    return { values: out };
  }
  return { values: [evalAst(arg, ctx)] };
}

export function evalAst(node: FormulaAst, ctx: FormulaEvalContext): FormulaScalar {
  switch (node.kind) {
    case 'error':
      return node.error;
    case 'number':
      return node.value;
    case 'string':
      return node.value;
    case 'boolean':
      return node.value;
    case 'cell': {
      const { row, col } = node.ref;
      if (row < 0 || col < 0 || row >= ctx.rowCount || col >= ctx.colCount) {
        return makeFormulaError(
          '#REF!',
          `Reference ${columnIndexToLetters(col)}${row + 1} is out of sheet bounds.`
        );
      }
      return ctx.getCellScalar(row, col);
    }
    case 'range':
      return makeFormulaError('#VALUE!', 'Range cannot be used as a single value here.');
    case 'unary': {
      const v = evalAst(node.operand, ctx);
      if (isFormulaError(v)) return v;
      const n = toStrictNumber(v);
      if (n === null) return makeFormulaError('#VALUE!', 'Expected a numeric value.');
      return node.op === '-' ? -n : n;
    }
    case 'percent': {
      const v = evalAst(node.operand, ctx);
      if (isFormulaError(v)) return v;
      const n = toStrictNumber(v);
      if (n === null) return makeFormulaError('#VALUE!', 'Expected a numeric value before %.');
      return n / 100;
    }
    case 'binary': {
      const left = evalAst(node.left, ctx);
      if (isFormulaError(left)) return left;
      const right = evalAst(node.right, ctx);
      if (isFormulaError(right)) return right;

      if (node.op === '&') {
        return toDisplayString(left) + toDisplayString(right);
      }
      if (node.op === '=' || node.op === '<>' || node.op === '<' || node.op === '<=' || node.op === '>' || node.op === '>=') {
        const cmp = compareScalars(left, right);
        if (node.op === '=') return cmp === 0;
        if (node.op === '<>') return cmp !== 0;
        if (node.op === '<') return cmp < 0;
        if (node.op === '<=') return cmp <= 0;
        if (node.op === '>') return cmp > 0;
        if (node.op === '>=') return cmp >= 0;
      }

      const ln = toStrictNumber(left);
      const rn = toStrictNumber(right);
      if (ln === null || rn === null) {
        return makeFormulaError('#VALUE!', `Operator "${node.op}" requires numeric values.`);
      }
      switch (node.op) {
        case '+':
          return ln + rn;
        case '-':
          return ln - rn;
        case '*':
          return ln * rn;
        case '/':
          if (rn === 0) return makeFormulaError('#DIV/0!', 'Division by zero.');
          return ln / rn;
        case '^': {
          const res = Math.pow(ln, rn);
          return Number.isFinite(res) ? res : makeFormulaError('#ERROR!', 'Numeric overflow.');
        }
        default:
          return makeFormulaError('#ERROR!', `Unsupported operator "${node.op}".`);
      }
    }
    case 'call': {
      const name = node.name.toUpperCase();
      if (!KNOWN_FUNCTIONS.has(name)) {
        return makeFormulaError('#NAME?', `Unknown function "${name}".`);
      }

      // Lazy logical helpers
      if (name === 'IFERROR') {
        if (node.args.length !== 2) {
          return makeFormulaError('#ERROR!', 'IFERROR expects exactly 2 arguments.');
        }
        const primary = evalAst(node.args[0], ctx);
        if (isFormulaError(primary)) {
          return evalAst(node.args[1], ctx);
        }
        return primary;
      }

      if (name === 'IF') {
        if (node.args.length < 2 || node.args.length > 3) {
          return makeFormulaError('#ERROR!', 'IF expects 2 or 3 arguments.');
        }
        const cond = evalAst(node.args[0], ctx);
        if (isFormulaError(cond)) return cond;
        const bool = toBoolean(cond);
        if (bool === null) return makeFormulaError('#VALUE!', 'IF condition is not valid.');
        if (bool) return evalAst(node.args[1], ctx);
        return node.args.length === 3 ? evalAst(node.args[2], ctx) : false;
      }

      if (name === 'AND' || name === 'OR') {
        if (node.args.length === 0) {
          return makeFormulaError('#ERROR!', `${name} expects at least 1 argument.`);
        }
        const flat = flattenArgs(node.args, ctx);
        if (flat.error) return flat.error;
        let result = name === 'AND';
        let sawValue = false;
        for (let i = 0; i < flat.values.length; i += 1) {
          const v = flat.values[i];
          if (isFormulaError(v)) return v;
          if (v === '' || v === null) continue;
          const b = toBoolean(v);
          if (b === null) continue;
          sawValue = true;
          if (name === 'AND' && !b) return false;
          if (name === 'OR' && b) return true;
        }
        return sawValue ? result : false;
      }

      // Conditional range functions
      if (name === 'COUNTIF') {
        if (node.args.length !== 2) {
          return makeFormulaError('#ERROR!', 'COUNTIF expects 2 arguments (range, criteria).');
        }
        const rangeRes = collectRangeScalars(node.args[0], ctx);
        if (rangeRes.error) return rangeRes.error;
        const criteria = evalAst(node.args[1], ctx);
        if (isFormulaError(criteria)) return criteria;
        let count = 0;
        for (let i = 0; i < rangeRes.values.length; i += 1) {
          if (matchesCriteria(rangeRes.values[i], criteria)) count += 1;
        }
        return count;
      }

      if (name === 'SUMIF') {
        if (node.args.length < 2 || node.args.length > 3) {
          return makeFormulaError('#ERROR!', 'SUMIF expects 2 or 3 arguments (range, criteria, [sum_range]).');
        }
        const critRange = collectRangeScalars(node.args[0], ctx);
        if (critRange.error) return critRange.error;
        const criteria = evalAst(node.args[1], ctx);
        if (isFormulaError(criteria)) return criteria;
        const sumRange =
          node.args.length === 3 ? collectRangeScalars(node.args[2], ctx) : critRange;
        if (sumRange.error) return sumRange.error;

        let total = 0;
        const len = Math.min(critRange.values.length, sumRange.values.length);
        for (let i = 0; i < len; i += 1) {
          if (matchesCriteria(critRange.values[i], criteria)) {
            const sv = sumRange.values[i];
            if (isFormulaError(sv)) return sv;
            if (sv === '' || sv === null) continue;
            const n = toStrictNumber(sv);
            if (n !== null) total += n;
          }
        }
        return total;
      }

      // Date functions
      if (name === 'TODAY') {
        if (node.args.length !== 0) {
          return makeFormulaError('#ERROR!', 'TODAY takes no arguments.');
        }
        const d = ctx.now ? ctx.now() : new Date();
        const y = String(d.getFullYear()).padStart(4, '0');
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      }

      if (name === 'NOW') {
        if (node.args.length !== 0) {
          return makeFormulaError('#ERROR!', 'NOW takes no arguments.');
        }
        const d = ctx.now ? ctx.now() : new Date();
        const y = String(d.getFullYear()).padStart(4, '0');
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        const ss = String(d.getSeconds()).padStart(2, '0');
        return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
      }

      if (name === 'YEAR' || name === 'MONTH' || name === 'DAY') {
        if (node.args.length !== 1) {
          return makeFormulaError('#ERROR!', `${name} expects 1 date argument.`);
        }
        const v = evalAst(node.args[0], ctx);
        if (isFormulaError(v)) return v;
        const parts = parseDateParts(v);
        if (!parts) return makeFormulaError('#VALUE!', `${name} requires a valid date.`);
        if (name === 'YEAR') return parts.year;
        if (name === 'MONTH') return parts.month;
        return parts.day;
      }

      // Math aggregations
      if (name === 'SUM' || name === 'AVERAGE' || name === 'MIN' || name === 'MAX' || name === 'COUNT') {
        const flat = flattenArgs(node.args, ctx);
        if (flat.error) return flat.error;
        let sum = 0;
        let count = 0;
        let min = Number.POSITIVE_INFINITY;
        let max = Number.NEGATIVE_INFINITY;
        for (let i = 0; i < flat.values.length; i += 1) {
          const v = flat.values[i];
          if (isFormulaError(v)) {
            if (name === 'COUNT') continue;
            return v;
          }
          if (v === '' || v === null || typeof v === 'boolean') continue;
          const n = toStrictNumber(v);
          if (n === null) continue;
          // Exclude non-numeric strings from aggregations when passed via range
          if (typeof v === 'string' && v.trim() === '') continue;
          sum += n;
          count += 1;
          if (n < min) min = n;
          if (n > max) max = n;
        }
        if (name === 'COUNT') return count;
        if (name === 'SUM') return sum;
        if (name === 'AVERAGE') {
          return count === 0 ? makeFormulaError('#DIV/0!', 'AVERAGE has no numeric values.') : sum / count;
        }
        if (name === 'MIN') return count === 0 ? 0 : min;
        return count === 0 ? 0 : max;
      }

      if (name === 'ROUND') {
        if (node.args.length < 1 || node.args.length > 2) {
          return makeFormulaError('#ERROR!', 'ROUND expects 1 or 2 arguments.');
        }
        const v = evalAst(node.args[0], ctx);
        if (isFormulaError(v)) return v;
        const n = toStrictNumber(v);
        if (n === null) return makeFormulaError('#VALUE!', 'ROUND requires a numeric value.');
        let digits = 0;
        if (node.args.length === 2) {
          const dVal = evalAst(node.args[1], ctx);
          if (isFormulaError(dVal)) return dVal;
          const dNum = toStrictNumber(dVal);
          if (dNum === null) return makeFormulaError('#VALUE!', 'ROUND digits must be numeric.');
          digits = Math.trunc(dNum);
        }
        const factor = Math.pow(10, digits);
        return Math.round((n + Number.EPSILON) * factor) / factor;
      }

      // Text functions
      if (name === 'CONCAT') {
        const flat = flattenArgs(node.args, ctx);
        if (flat.error) return flat.error;
        let out = '';
        for (let i = 0; i < flat.values.length; i += 1) {
          const v = flat.values[i];
          if (isFormulaError(v)) return v;
          out += toDisplayString(v);
        }
        return out;
      }

      if (name === 'LEN' || name === 'TRIM' || name === 'UPPER' || name === 'LOWER') {
        if (node.args.length !== 1) {
          return makeFormulaError('#ERROR!', `${name} expects 1 argument.`);
        }
        const v = evalAst(node.args[0], ctx);
        if (isFormulaError(v)) return v;
        const s = toDisplayString(v);
        if (name === 'LEN') return s.length;
        if (name === 'TRIM') return s.trim().replace(/\s+/g, ' ');
        if (name === 'UPPER') return s.toUpperCase();
        return s.toLowerCase();
      }

      if (name === 'LEFT' || name === 'RIGHT') {
        if (node.args.length < 1 || node.args.length > 2) {
          return makeFormulaError('#ERROR!', `${name} expects 1 or 2 arguments.`);
        }
        const v = evalAst(node.args[0], ctx);
        if (isFormulaError(v)) return v;
        const s = toDisplayString(v);
        let count = 1;
        if (node.args.length === 2) {
          const cVal = evalAst(node.args[1], ctx);
          if (isFormulaError(cVal)) return cVal;
          const cNum = toStrictNumber(cVal);
          if (cNum === null || cNum < 0) {
            return makeFormulaError('#VALUE!', `${name} count must be a non-negative number.`);
          }
          count = Math.floor(cNum);
        }
        return name === 'LEFT' ? s.slice(0, count) : count === 0 ? '' : s.slice(-count);
      }

      return makeFormulaError('#NAME?', `Unknown function "${name}".`);
    }
  }
}

// ---------------------------------------------------------------------------
// Incremental Dependency Graph & SpreadsheetStore Integration
// ---------------------------------------------------------------------------

interface RangeSubscription {
  formulaKey: string;
  minRow: number;
  maxRow: number;
}

export interface FormulaEngineState {
  /** Compiled ASTs keyed by "rowId::colId". */
  formulas: Map<string, CompiledFormula>;
  /** Exact cell key -> formula cell keys referencing it directly. */
  cellDependents: Map<string, Set<string>>;
  /** Formula key -> exact cell keys it directly references (for clean unsubscribe). */
  cellPrecedents: Map<string, Set<string>>;
  /** Column index -> range subscriptions covering cells in that column. */
  rangeSubsByCol: Map<number, RangeSubscription[]>;
  /** Cached evaluated scalar per formula key. */
  values: Map<string, FormulaScalar>;
  /** Human-readable error messages per formula key (only for error cells). */
  errors: Map<string, string>;
  /** Optional clock override for deterministic tests. */
  now?: () => Date;
}

function makeCellKey(rowId: string, colId: string): string {
  return `${rowId}::${colId}`;
}

function splitCellKey(key: string): { rowId: string; colId: string } {
  const idx = key.indexOf('::');
  return { rowId: key.slice(0, idx), colId: key.slice(idx + 2) };
}

export function createFormulaEngineState(now?: () => Date): FormulaEngineState {
  return {
    formulas: new Map(),
    cellDependents: new Map(),
    cellPrecedents: new Map(),
    rangeSubsByCol: new Map(),
    values: new Map(),
    errors: new Map(),
    ...(now ? { now } : {}),
  };
}

function unregisterFormulaDeps(state: FormulaEngineState, formulaKey: string) {
  const prevPrecs = state.cellPrecedents.get(formulaKey);
  if (prevPrecs) {
    for (const precKey of prevPrecs) {
      const set = state.cellDependents.get(precKey);
      if (set) {
        set.delete(formulaKey);
        if (set.size === 0) state.cellDependents.delete(precKey);
      }
    }
    state.cellPrecedents.delete(formulaKey);
  }
  const prevCompiled = state.formulas.get(formulaKey);
  if (prevCompiled && prevCompiled.ranges.length > 0) {
    for (const range of prevCompiled.ranges) {
      for (let c = range.minCol; c <= range.maxCol; c += 1) {
        const list = state.rangeSubsByCol.get(c);
        if (!list) continue;
        const next = list.filter((sub) => sub.formulaKey !== formulaKey);
        if (next.length === 0) state.rangeSubsByCol.delete(c);
        else state.rangeSubsByCol.set(c, next);
      }
    }
  }
}

function registerFormulaDeps(
  store: SpreadsheetStore,
  state: FormulaEngineState,
  formulaKey: string,
  compiled: CompiledFormula
) {
  const precSet = new Set<string>();
  for (let i = 0; i < compiled.directRefs.length; i += 1) {
    const ref = compiled.directRefs[i];
    const rowId = store.rowIds[ref.row];
    const col = store.columns[ref.col];
    if (!rowId || !col) continue;
    const precKey = makeCellKey(rowId, col.id);
    precSet.add(precKey);
    let depSet = state.cellDependents.get(precKey);
    if (!depSet) {
      depSet = new Set();
      state.cellDependents.set(precKey, depSet);
    }
    depSet.add(formulaKey);
  }
  if (precSet.size > 0) {
    state.cellPrecedents.set(formulaKey, precSet);
  }

  for (let i = 0; i < compiled.ranges.length; i += 1) {
    const range = compiled.ranges[i];
    const clampedMinC = Math.max(0, range.minCol);
    const clampedMaxC = Math.min(store.columns.length - 1, range.maxCol);
    for (let c = clampedMinC; c <= clampedMaxC; c += 1) {
      let list = state.rangeSubsByCol.get(c);
      if (!list) {
        list = [];
        state.rangeSubsByCol.set(c, list);
      }
      list.push({ formulaKey, minRow: range.minRow, maxRow: range.maxRow });
    }
  }
}

function collectDirectDependents(
  store: SpreadsheetStore,
  state: FormulaEngineState,
  rowId: string,
  colId: string,
  out: Set<string>
) {
  const cellKey = makeCellKey(rowId, colId);
  const direct = state.cellDependents.get(cellKey);
  if (direct) {
    for (const fk of direct) out.add(fk);
  }
  const colIdx = store.columnIndexById.get(colId);
  const rowIdx = store.rowIndexById.get(rowId);
  if (colIdx !== undefined && rowIdx !== undefined) {
    const subs = state.rangeSubsByCol.get(colIdx);
    if (subs) {
      for (let i = 0; i < subs.length; i += 1) {
        const sub = subs[i];
        if (rowIdx >= sub.minRow && rowIdx <= sub.maxRow) {
          out.add(sub.formulaKey);
        }
      }
    }
  }
}

/**
 * Evaluates a targeted subset of formula cells with three-color DFS cycle detection,
 * writing computed string values into `store.computedColumns`.
 */
function evaluateFormulaKeys(
  store: SpreadsheetStore,
  state: FormulaEngineState,
  targets: readonly string[]
): number {
  if (targets.length === 0) return 0;

  // Color map for cycle detection: 1 = visiting, 2 = visited
  const color = new Map<string, 1 | 2>();
  const evalCache = new Map<string, FormulaScalar>();
  let evaluatedCount = 0;

  const evalCellByKey = (key: string): FormulaScalar => {
    if (evalCache.has(key)) return evalCache.get(key)!;
    const compiled = state.formulas.get(key);
    if (!compiled) {
      const { rowId, colId } = splitCellKey(key);
      const rIdx = store.rowIndexById.get(rowId);
      return rIdx !== undefined ? parseRawCellAsScalar(getRawCellByIndex(store, rIdx, colId)) : '';
    }
    const existingColor = color.get(key);
    if (existingColor === 1) {
      const err = makeFormulaError('#CIRCULAR!', 'Circular reference detected.');
      evalCache.set(key, err);
      state.errors.set(key, err.message);
      return err;
    }
    if (existingColor === 2 && state.values.has(key)) {
      return state.values.get(key)!;
    }

    color.set(key, 1);
    evaluatedCount += 1;
    const ctx: FormulaEvalContext = {
      rowCount: store.rowIds.length,
      colCount: store.columns.length,
      now: state.now,
      getCellScalar: (r, c) => {
        const rId = store.rowIds[r];
        const col = store.columns[c];
        if (!rId || !col) {
          return makeFormulaError('#REF!', 'Reference out of bounds.');
        }
        const depKey = makeCellKey(rId, col.id);
        if (state.formulas.has(depKey)) {
          // Only recurse actively if the dependency is currently on the stack (cycle) or uncomputed
          if (color.get(depKey) === 1) {
            return makeFormulaError('#CIRCULAR!', 'Circular reference detected.');
          }
          if (targetsSet.has(depKey) || !state.values.has(depKey)) {
            return evalCellByKey(depKey);
          }
          return state.values.get(depKey)!;
        }
        return parseRawCellAsScalar(getRawCellByIndex(store, r, col.id));
      },
    };

    const result = evalAst(compiled.ast, ctx);
    color.set(key, 2);
    evalCache.set(key, result);
    state.values.set(key, result);
    if (isFormulaError(result)) {
      state.errors.set(key, result.message);
    } else {
      state.errors.delete(key);
    }
    return result;
  };

  const targetsSet = new Set(targets);
  for (let i = 0; i < targets.length; i += 1) {
    const key = targets[i];
    if (!state.formulas.has(key)) continue;
    const result = evalCellByKey(key);
    const { rowId, colId } = splitCellKey(key);
    setComputedCell(store, rowId, colId, toDisplayString(result));
  }

  return evaluatedCount;
}

/**
 * Full initial scan of all cells in the store to index formulas (starting with `=`)
 * and evaluate all calculated values into `store.computedColumns`.
 * Fast on 100k+ rows because non-formula strings short-circuit on `raw[0] === '='`.
 */
export function buildAndEvaluateFormulas(
  store: SpreadsheetStore,
  now?: () => Date
): FormulaEngineState {
  const state = createFormulaEngineState(now);
  const allFormulaKeys: string[] = [];

  for (let c = 0; c < store.columns.length; c += 1) {
    const col = store.columns[c];
    const colArr = store.rawColumns.get(col.id);
    if (!colArr) continue;
    for (let r = 0; r < store.rowIds.length; r += 1) {
      const raw = colArr[r];
      if (!isFormulaInput(raw)) continue;
      const rowId = store.rowIds[r];
      const key = makeCellKey(rowId, col.id);
      const compiled = compileFormula(raw);
      state.formulas.set(key, compiled);
      registerFormulaDeps(store, state, key, compiled);
      allFormulaKeys.push(key);
    }
  }

  // Clear stale computed entries if a sheet previously had computed overrides
  if (allFormulaKeys.length === 0 && store.computedColumns.size > 0) {
    store.computedColumns.clear();
  }

  evaluateFormulaKeys(store, state, allFormulaKeys);
  return state;
}

/**
 * Incrementally updates formula indexes and recalculates ONLY the changed formula cells
 * and their transitive dependents. Unrelated formulas are untouched.
 */
export function recalculateChangedCells(
  store: SpreadsheetStore,
  state: FormulaEngineState,
  changedCells: ReadonlyArray<{ rowId: string; colId: string }>
): { recalculatedCount: number } {
  if (changedCells.length === 0) return { recalculatedCount: 0 };

  const affected = new Set<string>();
  const queue: string[] = [];

  const enqueue = (fk: string) => {
    if (!affected.has(fk) && state.formulas.has(fk)) {
      affected.add(fk);
      queue.push(fk);
    }
  };

  for (let i = 0; i < changedCells.length; i += 1) {
    const { rowId, colId } = changedCells[i];
    const key = makeCellKey(rowId, colId);
    const rIdx = store.rowIndexById.get(rowId);
    const raw = rIdx !== undefined ? getRawCellByIndex(store, rIdx, colId) : '';

    // Always unregister previous deps for this cell if it used to be a formula
    if (state.formulas.has(key)) {
      unregisterFormulaDeps(state, key);
      state.formulas.delete(key);
      state.values.delete(key);
      state.errors.delete(key);
      setComputedCell(store, rowId, colId, undefined);
    }

    if (isFormulaInput(raw)) {
      const compiled = compileFormula(raw);
      state.formulas.set(key, compiled);
      registerFormulaDeps(store, state, key, compiled);
      enqueue(key);
    }

    const directDeps = new Set<string>();
    collectDirectDependents(store, state, rowId, colId, directDeps);
    for (const dep of directDeps) enqueue(dep);
  }

  // Expand transitive dependents via BFS
  while (queue.length > 0) {
    const fk = queue.shift()!;
    const { rowId, colId } = splitCellKey(fk);
    const nextDeps = new Set<string>();
    collectDirectDependents(store, state, rowId, colId, nextDeps);
    for (const dep of nextDeps) {
      if (!affected.has(dep) && state.formulas.has(dep)) {
        affected.add(dep);
        queue.push(dep);
      }
    }
  }

  const recalculatedCount = evaluateFormulaKeys(store, state, Array.from(affected));
  return { recalculatedCount };
}

export function getFormulaErrorTooltip(
  state: FormulaEngineState | null | undefined,
  rowId: string,
  colId: string
): string | undefined {
  if (!state) return undefined;
  return state.errors.get(makeCellKey(rowId, colId));
}
