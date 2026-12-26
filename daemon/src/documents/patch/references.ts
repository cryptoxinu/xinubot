import { plainNameOf, readsWhatItNames } from './functions.ts';
import { plain, utf8 } from './zip.ts';

export const MAX_ROW = 1_048_576;
export const MAX_COLUMN = 16_384;

/** Cells of one sheet, by its place in the workbook. Rows and columns count from 1, and both ends belong to it. */
export interface Area {
  sheet: number;
  top: number;
  left: number;
  bottom: number;
  right: number;
}
/** A reference in a formula: which of its four ends move with the cell, or the row of the cell itself. */
export interface Reference extends Area {
  moves: readonly [top: boolean, left: boolean, bottom: boolean, right: boolean];
  ownRow?: boolean;
  /** The range whose shape it takes on, once both stand where the cell puts them. */
  shape?: Reference;
}
export interface NamedTable extends Area {
  header: number;
  totals: number;
  columns: string[];
}
/** What a formula can name, in lower case. */
export interface Names {
  sheets: string[];
  names: Map<string, string>;
  tables: Map<string, NamedTable>;
}

/** Thrown inside for a formula of which nobody can say which cells it reads. It then counts as a dependant (rule 17). */
export class Unbounded extends Error {}
const unbounded = (): never => {
  throw new Unbounded();
};

export const columnNumber = (letters: string): number =>
  [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
export const meets = (a: Area, b: Area): boolean =>
  a.sheet === b.sheet && a.top <= b.bottom && a.bottom >= b.top && a.left <= b.right && a.right >= b.left;
export const holds = (a: Area, sheet: number, row: number, column: number): boolean =>
  a.sheet === sheet && row >= a.top && row <= a.bottom && column >= a.left && column <= a.right;

/** `B2` or `B2:D9`. Null for anything else. */
export function areaOf(sheet: number, a1: string): Area | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?$/i.exec(a1);
  if (m === null) return null;
  const [top, left] = [Number(m[2]), columnNumber(m[1] ?? '')];
  const [bottom, right] = m[3] === undefined ? [top, left] : [Number(m[4]), columnNumber(m[3])];
  return { sheet, top, left, bottom, right };
}

type Token =
  { is: 'references'; all: Reference[] } | { is: 'open'; name: string } | { is: 'mark'; text: string };

const NAME = String.raw`[\p{L}_\\][\p{L}\p{N}_.\\?]*`;
const CELL = String.raw`\$?[A-Za-z]{1,3}\$?[0-9]{1,7}`;
const NEXT = new RegExp(
  [
    '(?<text>"(?:[^"]|"")*")',
    String.raw`(?<error>#(?:REF!|N/A|NAME\?|VALUE!|DIV/0!|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA|FIELD!|BLOCKED!))`,
    String.raw`(?<sheet>(?:'(?:[^']|'')+'|(?:\[\d+\])?[\p{L}\p{N}_.]*(?::[\p{L}\p{N}_.]+)?)!)`,
    String.raw`(?<cells>${CELL}(?::${CELL})?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?[0-9]{1,7}:\$?[0-9]{1,7})(?![\p{L}\p{N}_.(\[!])`,
    String.raw`(?<number>(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)`,
    String.raw`(?<call>${NAME})\(`,
    String.raw`(?<name>${NAME})(?<columns>\[(?:[^\[\]']|'.|\[(?:[^\[\]']|'.)*\])*\])?`,
    String.raw`(?<mark>[-+*/^&=<>(),;%{}@\s])`,
  ].join('|'),
  'uy',
);
const CONSTANT = /^(?:TRUE|FALSE)$/i;

function referenceOf(sheet: number, text: string): Reference {
  const [a = '', b = a] = text.split(':');
  const end = (x: string): { column: number; row: number; columnMoves: boolean; rowMoves: boolean } => {
    const [, first = '', letters = '', second = '', digits = ''] =
      /^(\$?)([A-Za-z]*)(\$?)([0-9]*)$/.exec(x) ?? [];
    // In `$5` the first mark belongs to the row, since there is no column.
    const isRowFixed = digits === '' || (letters === '' ? first === '$' : second === '$');
    return {
      ...{ column: letters === '' ? 0 : columnNumber(letters), row: digits === '' ? 0 : Number(digits) },
      ...{ columnMoves: letters !== '' && first !== '$', rowMoves: !isRowFixed },
    };
  };
  const [p, q] = [end(a), end(b)];
  return {
    ...{
      sheet,
      top: p.row || 1,
      left: p.column || 1,
      bottom: q.row || MAX_ROW,
      right: q.column || MAX_COLUMN,
    },
    moves: [p.rowMoves, p.columnMoves, q.rowMoves, q.columnMoves],
  };
}

const FIXED = [false, false, false, false] as const;
function columnsOf(t: NamedTable, text: string | undefined): Reference {
  const { sheet, left, right } = t;
  const body: Reference = {
    ...{ sheet, left, right, top: t.top + t.header, bottom: t.bottom - t.totals },
    moves: FIXED,
  };
  if (text === undefined || text === '[]') return body;
  const items = [...text.slice(1, -1).matchAll(/\[((?:[^[\]']|'.)*)\]/g)].map((m) => m[1] ?? '');
  const columns: number[] = [];
  let out = body;
  for (const part of items.length > 0 ? items : [text.slice(1, -1)]) {
    if (part === '#This Row' || part.startsWith('@')) out = { ...out, ownRow: true };
    // More than it names, and never less.
    else if (part.startsWith('#')) out = { ...out, top: t.top, bottom: t.bottom };
    if (part.startsWith('#') || part === '@') continue;
    const name = part.replace(/^@/, '').replaceAll(/'(.)/g, '$1').toLowerCase();
    const at = t.columns.indexOf(name);
    if (at < 0) unbounded();
    columns.push(left + at);
  }
  return columns.length === 0 ? out : { ...out, left: Math.min(...columns), right: Math.max(...columns) };
}

/**
 * The formula with each of its references as `write` gives it back. `sheets`: those that it names, by their place in the
 * workbook. Throws `Unbounded` for a text that is not understood.
 */
export function rewritten(
  formula: string,
  sheet: number,
  known: Names,
  write: (cells: string, sheets: readonly number[] | 'outside') => string,
): string {
  let out = '';
  let on: number[] | 'outside' | undefined;
  for (let at = 0; at < formula.length;) {
    NEXT.lastIndex = at;
    const m = NEXT.exec(formula);
    if (m?.groups === undefined) return unbounded();
    const { sheet: named, cells } = m.groups;
    at = NEXT.lastIndex;
    const sheets = on ?? [sheet];
    out += cells === undefined ? m[0] : write(cells, sheets);
    on = named === undefined ? undefined : sheetsOf(named, known);
  }
  return out;
}

/** Every range that a formula reads. Throws `Unbounded` for one that can read more than it names. */
export function references(
  formula: string,
  sheet: number,
  known: Names,
  seen: readonly string[] = [],
): Reference[] {
  const tokens: Token[] = [];
  let on: number[] | 'outside' | undefined;
  for (let at = 0; at < formula.length;) {
    NEXT.lastIndex = at;
    const g = NEXT.exec(formula)?.groups;
    if (g === undefined) return unbounded();
    at = NEXT.lastIndex;
    const sheets: number[] | 'outside' = on ?? [sheet];
    if (g['sheet'] !== undefined) {
      on = sheetsOf(g['sheet'], known);
      continue;
    }
    on = undefined;
    const { cells, call, name, mark } = g;
    if (cells !== undefined)
      tokens.push({
        is: 'references',
        all: sheets === 'outside' ? [] : sheets.map((s) => referenceOf(s, cells)),
      });
    else if (call !== undefined) {
      const plainName = plainNameOf(call);
      if (sheets === 'outside') unbounded();
      // A function that the workbook has by a name of its own reads what its text names. A parameter is a value here.
      if (!readsWhatItNames(plainName) && !plainName.startsWith('_XLPM.'))
        tokens.push(nameOf(call, undefined, (sheets as number[])[0] ?? sheet, known, seen));
      tokens.push({ is: 'open', name: plainName });
    } else if (name !== undefined)
      tokens.push(
        sheets === 'outside'
          ? { is: 'references', all: [] }
          : nameOf(name, g['columns'], sheets[0] ?? sheet, known, seen),
      );
    else if (mark !== undefined) {
      if (mark.trim() !== '') tokens.push({ is: 'mark', text: mark });
    } else if (g['error'] === undefined) tokens.push({ is: 'mark', text: 'value' });
  }
  tokens.forEach((t, i) => {
    if (t.is === 'open' && /^(?:SUM|AVERAGE)IF$/.test(t.name)) stretch(tokens, i);
  });
  return tokens.flatMap((t) => (t.is === 'references' ? t.all : []));
}

function sheetsOf(text: string, known: Names): number[] | 'outside' {
  const raw = text.slice(0, -1).replaceAll(/^'|'$/g, '').replaceAll("''", "'");
  // The workbook itself, in front of a name of it.
  if (raw.startsWith('[0]')) unbounded();
  if (raw.includes('[')) return 'outside';
  const [a = '', b = a] = raw.split(':');
  const [from, to] = [a, b].map((s) => known.sheets.indexOf(s.toLowerCase())) as [number, number];
  if (from < 0 || to < 0) unbounded();
  const first = Math.min(from, to);
  return Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => first + i);
}

function nameOf(
  given: string,
  columns: string | undefined,
  sheet: number,
  known: Names,
  seen: readonly string[],
): Token {
  const name = given.toLowerCase();
  if (columns === undefined && (CONSTANT.test(name) || name.startsWith('_xlpm.')))
    return { is: 'mark', text: name };
  const table = known.tables.get(name);
  if (table !== undefined) return { is: 'references', all: [columnsOf(table, columns)] };
  const id = [`${sheet}!${name}`, name].find((x) => known.names.has(x));
  if (id === undefined || seen.includes(id)) return unbounded();
  const all = references(known.names.get(id) ?? '', sheet, known, [...seen, id]);
  // A name that moves with the cell that uses it.
  if (all.some((r) => r.moves.includes(true))) unbounded();
  return { is: 'references', all };
}

/** `SUMIF(A1:A9, x, B1)` reads B1:B9: the third range takes the shape of the first. */
function stretch(tokens: readonly Token[], at: number): void {
  const args: Token[][] = [[]];
  let depth = 0;
  for (const t of tokens.slice(at + 1)) {
    const mark = t.is === 'mark' ? t.text : '';
    if (t.is === 'open' || mark === '(' || mark === '{') depth++;
    if ((mark === ')' || mark === '}') && depth-- === 0) break;
    if (mark === ',' && depth === 0) args.push([]);
    else args.at(-1)?.push(t);
  }
  const [first = [], , third = []] = args;
  if (third.length === 0) return;
  const single = ([t, ...more]: readonly Token[]): Reference | undefined =>
    more.length === 0 && t?.is === 'references' && t.all.length === 1 ? t.all[0] : undefined;
  const [test, sum] = [single(first), single(third)];
  if (test === undefined || sum === undefined) return unbounded();
  sum.shape = test;
}

/** A formula with what it reads, as it stands in its cell. */
export interface Formula {
  sheet: number;
  row: number;
  column: number;
  /** Its text; of one that several cells share, that of the first. */
  text: string;
  /** Where its element stands in the part, and its text in that. */
  at: { from: number; body: number; end: number; to: number };
  /** Several cells share it. */
  isShared: boolean;
  /** Null: nobody can say what it reads. */
  reads: Reference[] | null;
  /** How far it stands from the first cell of a formula that several cells share. */
  down: number;
  along: number;
  /** The ways on which it hands what it reads to the outside. */
  waysOut: readonly string[];
  /** The cells that it fills. */
  out: Area;
}

type Cell = Pick<Formula, 'row' | 'down' | 'along'>;
/** The place of a reference for one cell. Null for one that goes over the edge of the sheet and comes in again. */
export function placed(f: Cell, r: Reference): Area | null {
  const [area, shape] = [shifted(f, r), r.shape === undefined ? undefined : shifted(f, r.shape)];
  if (area === null || shape === undefined) return area;
  if (shape === null) return null;
  return {
    ...area,
    bottom: Math.max(area.bottom, Math.min(MAX_ROW, area.top + shape.bottom - shape.top)),
    right: Math.max(area.right, Math.min(MAX_COLUMN, area.left + shape.right - shape.left)),
  };
}
function shifted(f: Cell, r: Reference): Area | null {
  if (r.ownRow === true) return { ...r, top: f.row, bottom: f.row };
  const [a, b, c, d] = r.moves;
  const rows = [r.top + (a ? f.down : 0), r.bottom + (c ? f.down : 0)];
  const columns = [r.left + (b ? f.along : 0), r.right + (d ? f.along : 0)];
  const area = {
    ...{ sheet: r.sheet, top: Math.min(...rows), bottom: Math.max(...rows) },
    ...{ left: Math.min(...columns), right: Math.max(...columns) },
  };
  return area.top < 1 || area.left < 1 || area.bottom > MAX_ROW || area.right > MAX_COLUMN ? null : area;
}

const keyOf = (sheet: number, row: number, column: number): number =>
  (sheet * MAX_ROW + row) * MAX_COLUMN + column - 1;
/** A range with at most so many cells is found by its cells, a larger one by looking at it. */
const NEAR = 32;
/** Steps of the search. Past it the file is too large for an edit that nobody waits minutes for. */
const MOST_WORK = 300_000_000;

/** Every formula that depends on a changed cell, directly or through others. Null when that is too much to work out. */
export function dependants(formulas: readonly Formula[], changed: readonly Area[]): Set<Formula> | null {
  const near = new Map<number, Formula[]>();
  const far = new Map<number, { area: Area; formula: Formula }[]>();
  const found = new Set<Formula>();
  const queue: Area[] = [...changed];
  const add = (f: Formula): void => {
    if (found.has(f)) return;
    found.add(f);
    queue.push(f.out);
  };
  for (const formula of formulas) {
    const areas = formula.reads?.map((r) => placed(formula, r)) ?? [null];
    if (areas.includes(null)) {
      add(formula);
      continue;
    }
    for (const area of areas) {
      if (area === null) continue;
      if ((area.bottom - area.top + 1) * (area.right - area.left + 1) > NEAR) {
        const list = far.get(area.sheet);
        if (list === undefined) far.set(area.sheet, [{ area, formula }]);
        else list.push({ area, formula });
        continue;
      }
      for (let row = area.top; row <= area.bottom; row++)
        for (let column = area.left; column <= area.right; column++) {
          const key = keyOf(area.sheet, row, column);
          const list = near.get(key);
          if (list === undefined) near.set(key, [formula]);
          else list.push(formula);
        }
    }
  }
  let work = 0;
  for (let i = 0; i < queue.length; i++) {
    const q = queue[i] as Area;
    const list = far.get(q.sheet) ?? [];
    let kept = 0;
    for (const x of list) {
      if (found.has(x.formula)) continue;
      if (meets(x.area, q)) add(x.formula);
      else list[kept++] = x;
    }
    work += list.length + (q.bottom - q.top + 1) * (q.right - q.left + 1);
    if (work > MOST_WORK) return null;
    list.length = kept;
    for (let row = q.top; row <= q.bottom; row++)
      for (let column = q.left; column <= q.right; column++)
        near.get(keyOf(q.sheet, row, column))?.forEach(add);
  }
  return found;
}

/** The text of a formula as the file holds it. */
export const written = (raw: string): string => plain(utf8(raw));
