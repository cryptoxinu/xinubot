import { short } from './answer.ts';
import { type RowsPlan, coverAfter, planRows, reachAfter, rowAfter, staleTotals } from './append.ts';
import type { AppendRows, DiffLine } from './edits.ts';
import { EMPTY, type Grid } from './grid.ts';
import { failed } from './limits.ts';
import type { Package } from './package.ts';
import { type Range, isIn, letterOf, parseRange, parseRef, rangeText, refOf } from './refs.ts';
import { type Table, tableBy } from './tables.ts';
import {
  MOST_LINES,
  type Seen,
  type Side,
  type StatedSpan,
  type Verified,
  cellsOf,
  checkOutside,
  checkPlaces,
  checkSums,
  isAsked,
  valueOf,
} from './verify.ts';
import { SumCheck } from './xlsx/check.ts';
import { moved } from './xlsx/formula.ts';
import type { Book } from './xlsx/workbook.ts';
import { type Attributes, readXml } from './xml.ts';

type From = { row: number; column: number } | null;
/** How a reference is meant: that of a cell, of a name, or of a rule that is written for its first cell. */
type Meant = { from: From } | { isFixed: true } | { by: number };

/** A text, a reference with the sheet before it, or something in brackets. */
const PIECES =
  /"(?:[^"]|"")*"|(?:(?<sheet>'(?:[^']|'')+'|[\p{L}\p{N}_.[\]:]+)!)?(?<![\p{L}\p{N}_.$\]])(?<cells>\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?|\$?\d{1,7}:\$?\d{1,7})(?![\p{L}\p{N}_.(!$[])|\[(?:[^[\]]|\[[^\]]*\])*\]/gu;

/** What the formulas and places of the old file have to say in the new one. It shares nothing with the writer but the plan. */
class Expected {
  readonly #plan: RowsPlan;
  constructor(plan: RowsPlan) {
    this.#plan = plan;
  }
  isOurs(sheet: string): boolean {
    return sheet.toLowerCase() === this.#plan.sheet.toLowerCase();
  }
  row(sheet: string, row: number): number {
    return this.isOurs(sheet) ? rowAfter(this.#plan, row) : row;
  }

  /** `isLonger`: it reads the new rows as well, so its old result is none any more. */
  formula(text: string, sheet: string, meant: Meant): { text: string; isLonger: boolean } {
    let isLonger = false;
    const next = text.replaceAll(PIECES, (...found) => {
      const all = found[0];
      const { sheet: named, cells } = found.at(-1) as { sheet?: string; cells?: string };
      const on = named?.replaceAll(/^'|'$/g, '').replaceAll("''", "'") ?? sheet;
      if (cells === undefined || !this.isOurs(on)) return all;
      const rows = this.#rows(cells, this.isOurs(sheet) ? meant : 'from' in meant ? { from: null } : meant);
      isLonger ||= rows.isLonger;
      let i = 0;
      return `${named === undefined ? '' : `${named}!`}${cells.replaceAll(/\d+/g, () => String(rows.ends[i++]))}`;
    });
    return { text: next, isLonger };
  }
  #rows(cells: string, meant: Meant): { ends: number[]; isLonger: boolean } {
    const plan = this.#plan;
    const old = [...cells.matchAll(/(?<fast>^\$|:\$|[A-Za-z]\$)?(?<row>\d+)/g)].map((m) => ({
      row: Number(m.groups?.['row']),
      isFast: m.groups?.['fast'] !== undefined,
    }));
    const range = parseRange(cells.replaceAll('$', ''));
    if (range === null) return { ends: old.map((o) => o.row), isLonger: false };
    const reach = { ...range, isRange: old.length > 1, isFixed: old.every((o) => o.isFast) };
    const isOpen = 'from' in meant || reach.isFixed;
    const [top, bottom] = reachAfter(plan, reach, 'from' in meant ? meant.from : null);
    const isLonger = isOpen && bottom !== rowAfter(plan, reach.bottom);
    return {
      ends: old.map(({ row, isFast }, i) => {
        if ('by' in meant && !isFast) return row + meant.by;
        if (!isLonger) return rowAfter(plan, row);
        // The second end of a range of one row is its last one.
        const isLast = reach.top === reach.bottom ? i > 0 : row === reach.bottom;
        return isLast ? bottom : top;
      }),
      isLonger,
    };
  }
}

/** The new cells of the table, by their place in the sheet. */
interface Fresh {
  given: ReadonlyMap<string, RowsPlan['cells'][number]['value']>;
  formulas: ReadonlyMap<string, string>;
}
const FAR = 'differs, and nobody asked for it';

/** Every cell of a sheet stands where it has to, with its value and its formula, and nothing else does. */
function checkGrid(
  o: { old: Grid; next: Grid; plan: RowsPlan; expected: Expected; derived: ReadonlySet<string> },
  longer: { ref: string; before: string; after: string }[],
): void {
  const { old, next, plan, expected, derived } = o;
  const isOurs = expected.isOurs(old.name);
  const isFresh = ({ row, column }: Seen): boolean =>
    isOurs && row > plan.last && row <= plan.last + plan.count && column >= plan.left && column <= plan.right;
  const [a, b] = [cellsOf(old), cellsOf(next)];
  const step = (): Seen | null => {
    for (let x = b.next(); x.done !== true; x = b.next()) if (!isFresh(x.value)) return x.value;
    return null;
  };
  let q = step();
  for (const p of a) {
    const row = expected.row(old.name, p.row);
    const ref = refOf(row, p.column);
    const formula = old.formulas.get(p.cell);
    const isEmptied = derived.has(ref);
    const isThere = q?.row === row && q.column === p.column;
    // A cell that an array formula fills has no formula of its own, so nothing of it is left.
    if (!isThere && isEmptied && formula === undefined) continue;
    if (!isThere || q === null) throw failed(`${old.name}!${ref} ${FAR}`);
    const now = next.formulas.get(q.cell);
    if (formula === undefined) {
      if (now !== undefined || isEmptied || valueOf(old, p.cell) !== valueOf(next, q.cell))
        throw failed(`${old.name}!${ref} ${FAR}`);
    } else {
      const wanted = expected.formula(formula, old.name, { from: { row: p.row, column: p.column } });
      if (now?.toUpperCase() !== wanted.text.toUpperCase())
        throw failed(`the formula of ${old.name}!${ref} would not read the cells that it should`);
      const isOpen = next.value(q.cell).status === 'no_value';
      if (wanted.isLonger && !isOpen)
        throw failed(`${old.name}!${ref} would show a result without the new rows`);
      if (isEmptied ? !isOpen : valueOf(old, p.cell) !== valueOf(next, q.cell))
        throw failed(`${old.name}!${ref} ${FAR}`);
      if (wanted.isLonger) longer.push({ ref, before: `=${formula}`, after: `=${now}` });
    }
    q = step();
  }
  if (q !== null) throw failed(`${old.name}!${refOf(q.row, q.column)} is a new cell`);
}

const LISTS = new Set(['conditionalFormatting', 'dataValidation', 'sparkline']);
const FORMULAS = new Set(['formula', 'formula1', 'formula2', 'f']);

/** One element of a part: its name, its attributes, and its own text. */
interface Mark {
  name: string;
  attributes: Attributes;
  text: string;
  /** Its place in the list of the element around it. */
  parent: number;
}
async function marksOf(p: Package, part: string): Promise<Mark[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of p.stream(part)) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  // The cells are compared by the grids.
  const start = text.search(/<(?:[\w.-]+:)?sheetData[\s/>]/);
  const end = /<\/(?:[\w.-]+:)?sheetData\s*>/.exec(text);
  const rest =
    start < 0 || end === null ? text : text.slice(0, start) + text.slice(end.index + end[0].length);
  const marks: Mark[] = [];
  const open: number[] = [];
  // eslint-disable-next-line @typescript-eslint/require-await -- the same shape as a part that unpacks
  const stream = async function* (): AsyncGenerator<Buffer> {
    yield Buffer.from(rest);
  };
  await readXml(part, stream(), {
    open: (name, attributes) => {
      marks.push({ name, attributes: { ...attributes }, text: '', parent: open.at(-1) ?? -1 });
      open.push(marks.length - 1);
    },
    text: (t) => {
      const own = marks[open.at(-1) ?? -1];
      if (own !== undefined) own.text += t;
    },
    close: () => open.pop(),
  });
  return marks;
}

const cellsText = (r: Range, [top, bottom]: readonly [number, number]): string =>
  rangeText({ ...r, top, bottom });
const mapList = (text: string, rows: (r: Range) => readonly [number, number]): string =>
  text
    .trim()
    .split(/\s+/)
    .map((x) => {
      const range = parseRange(x);
      if (range === null) return x;
      const [top, bottom] = rows(range);
      return top === range.top && bottom === range.bottom ? x : cellsText(range, [top, bottom]);
    })
    .join(' ');

/** The marks of a sheet as they have to be. */
function sheetAfter(marks: readonly Mark[], sheet: string, plan: RowsPlan, expected: Expected): Mark[] {
  const isOurs = expected.isOurs(sheet);
  const down = (r: Range): [number, number] => [rowAfter(plan, r.top), rowAfter(plan, r.bottom)];
  const cover = (r: Range): [number, number] => coverAfter(plan, r);
  const reach = (r: Range): [number, number] =>
    reachAfter(plan, { ...r, isRange: true, isFixed: true }, null);
  const size = (r: Range): [number, number] => [
    rowAfter(plan, r.top),
    Math.max(rowAfter(plan, r.bottom), plan.last + plan.count),
  ];
  const REFS: Record<string, [string, (r: Range) => [number, number]] | undefined> = {
    dimension: ['ref', size],
    ...{ mergeCell: ['ref', down], hyperlink: ['ref', down], protectedRange: ['sqref', down] },
    ignoredError: ['sqref', cover],
    ...{ autoFilter: ['ref', reach], sortState: ['ref', reach], sortCondition: ['ref', reach] },
    ...{ conditionalFormatting: ['sqref', cover], dataValidation: ['sqref', cover] },
  };
  const listOf = (i: number): number => {
    for (let at = i; at >= 0; at = marks[at]?.parent ?? -1) if (LISTS.has(marks[at]?.name ?? '')) return at;
    return -1;
  };
  /** How far the first cell of a rule goes down. */
  const byOf = new Map<number, number>();
  marks.forEach((m, i) => {
    const said = m.name === 'sqref' ? m.text : LISTS.has(m.name) ? m.attributes['sqref'] : undefined;
    const at = said === undefined ? -1 : listOf(i);
    const tops = (said ?? '')
      .trim()
      .split(/\s+/)
      .flatMap((x) => parseRange(x)?.top ?? []);
    if (at >= 0 && isOurs && tops.length > 0) {
      const first = Math.min(...tops);
      byOf.set(at, rowAfter(plan, first) - first);
    }
  });
  return marks.map((m, i): Mark => {
    const at = listOf(i);
    const kind = marks[at]?.name;
    const meant: Meant =
      kind === 'sparkline' ? { from: null } : isOurs ? { by: byOf.get(at) ?? 0 } : { isFixed: true };
    const next = { ...m, attributes: { ...m.attributes } };
    const [name = '', rows = down] = (isOurs ? REFS[m.name] : undefined) ?? [];
    const said = m.attributes[name];
    if (said !== undefined) next.attributes[name] = mapList(said, rows);
    if (isOurs && m.name === 'sqref') next.text = mapList(m.text, kind === 'sparkline' ? down : cover);
    if (at >= 0 && FORMULAS.has(m.name)) next.text = expected.formula(m.text, sheet, meant).text;
    const val = m.attributes['val'];
    if (m.name === 'cfvo' && val !== undefined && /[A-Za-z]/.test(val))
      next.attributes['val'] = expected.formula(val, sheet, meant).text;
    const location = m.attributes['location'];
    if (m.name === 'hyperlink' && location?.includes('!') === true)
      next.attributes['location'] = expected.formula(location, sheet, { from: null }).text;
    return next;
  });
}

function tableAfter(marks: readonly Mark[], sheet: string, plan: RowsPlan, expected: Expected): Mark[] {
  const head = marks[0];
  const at = parseRange(head?.attributes['ref'] ?? '');
  if (at === null) return [...marks];
  const totals = Number(head?.attributes['totalsRowCount'] ?? 0);
  const isOurs = expected.isOurs(sheet);
  const isOwn = isOurs && isIn(at, plan.last, plan.left);
  const down = (r: Range): [number, number] => [expected.row(sheet, r.top), expected.row(sheet, r.bottom)];
  const bottom = plan.isMoved ? at.bottom + plan.count : Math.max(at.bottom, plan.last + plan.count);
  return marks.map((m): Mark => {
    const ref = m.attributes['ref'];
    const next = { ...m, attributes: { ...m.attributes } };
    if (ref !== undefined && ['table', 'autoFilter', 'sortState', 'sortCondition'].includes(m.name)) {
      const own = m === head ? 0 : totals;
      next.attributes['ref'] = mapList(ref, (r) =>
        isOwn && r.bottom === at.bottom - own ? [r.top, bottom - own] : down(r),
      );
    }
    if (m.name === 'calculatedColumnFormula')
      next.text = expected.formula(m.text, sheet, { isFixed: true }).text;
    if (m.name === 'totalsRowFormula')
      next.text = expected.formula(m.text, sheet, { from: { row: at.bottom, column: at.left } }).text;
    return next;
  });
}
function drawingAfter(marks: readonly Mark[], { isMoved, last, count }: RowsPlan): Mark[] {
  let goesDown = false;
  return marks.map((m): Mark => {
    const around = marks[m.parent]?.name;
    if (m.name !== 'row' || (around !== 'from' && around !== 'to')) return m;
    if (around === 'from') goesDown = isMoved && Number(m.text) >= last;
    return goesDown ? { ...m, text: String(Number(m.text) + count) } : m;
  });
}

const sayOf = (m: Mark | undefined): string =>
  JSON.stringify(
    m === undefined ? null : [m.name, Object.entries(m.attributes).sort(), m.text.replaceAll(/\r\n?/g, '\n')],
  );
function compareMarks(
  part: string,
  wanted: readonly Mark[],
  old: readonly Mark[],
  now: readonly Mark[],
): void {
  for (let i = 0; i < Math.max(wanted.length, now.length); i++) {
    if (sayOf(wanted[i]) === sayOf(now[i])) continue;
    // Two rules for one cell are a damaged file, so one of them may stay as it is.
    const m = now[i];
    const list = m?.name === 'sqref' ? now[m.parent] : m;
    if (list?.name === 'dataValidation' && sayOf(old[i]) === sayOf(m)) continue;
    throw failed(`<${(wanted[i] ?? now[i])?.name ?? ''}> in ${part} is not what the new rows make of it`);
  }
}

/** All that names cells beside the cells themselves: rules, names, tables, pictures, and the order of the formulas. */
async function checkAround(
  o: { old: Package; next: Package; main: string; plan: RowsPlan; expected: Expected },
  book: Book,
  next: Book,
): Promise<void> {
  const { plan, expected, main } = o;
  const check = async (part: string, after: (marks: Mark[]) => Mark[]): Promise<void> => {
    const old = await marksOf(o.old, part);
    compareMarks(part, after(old), old, await marksOf(o.next, part));
  };
  const said = await marksOf(o.old, main);
  const names = said.filter((m) => m.name === 'sheet').map((m) => m.attributes['name'] ?? '');
  const isKept = (m: Mark): boolean => m.name !== 'calcPr';
  const wanted = said.filter(isKept).map((m): Mark => {
    if (m.name !== 'definedName') return m;
    const scope = names[Number(m.attributes['localSheetId'] ?? 0)] ?? '';
    return { ...m, text: expected.formula(m.text, scope, { isFixed: true }).text };
  });
  const now = (await marksOf(o.next, main)).filter(isKept);
  compareMarks(main, wanted, wanted, now);
  for (const { name, part } of book.entries) {
    if (part === null) continue;
    await check(part, (marks) => sheetAfter(marks, name, plan, expected));
    for (const { type, part: to } of o.old.relations(part)) {
      if (to === null) continue;
      if (type === 'table') await check(to, (marks) => tableAfter(marks, name, plan, expected));
      if (type === 'drawing' && expected.isOurs(name)) await check(to, (marks) => drawingAfter(marks, plan));
    }
  }
  const chain = o.old.related(main, 'calcChain');
  const id = said.find((m) => m.name === 'sheet' && expected.isOurs(m.attributes['name'] ?? ''))?.attributes[
    'sheetId'
  ];
  if (chain === null || !o.old.has(chain)) return;
  /** Entries of our sheet for a cell without a formula: the app takes the file for damaged. */
  const lost = async (p: Package, b: Book): Promise<number> => {
    const grid = (await b.sheet(plan.sheet))?.grid;
    let own = '';
    let count = 0;
    for (const m of await marksOf(p, chain)) {
      if (m.name !== 'c') continue;
      own = m.attributes['i'] ?? own;
      const at = own === id ? parseRef(m.attributes['r'] ?? '') : null;
      if (at !== null && grid?.formulas.has(grid.find(at.row, at.column)) !== true) count++;
    }
    return count;
  };
  if ((await lost(o.next, next)) > (await lost(o.old, book)))
    throw failed('the order of its formulas names a cell without one');
}

/** Whether a place holds what an edit that adds rows may write there. */
function isOwnPlace(
  plan: RowsPlan,
  { span, was, now }: { span: StatedSpan; was: string; now: string },
): boolean {
  switch (span.kind) {
    case 'place': {
      const [a, b] = [was, now].map((x) => /^([A-Z]*)(\d+)$/.exec(x));
      return (
        a != null && b != null && a[1] === b[1] && Number(b[2]) - Number(a[2]) === plan.count && plan.isMoved
      );
    }
    case 'range':
      return !/[<>"]/.test(now) && was !== '';
    case 'formula':
      return /^(?:[^<>]*|<(?:[\w.-]+:)?f(?:\s[^<>]*)?>[^<>]*<\/(?:[\w.-]+:)?f>)$/.test(now) && was !== '';
    case 'row': {
      // An empty row that was there already keeps what stands beside the table.
      const beside = [...was.matchAll(/<(?:[\w.-]+:)?c\s[^>]*?\br="([A-Z]+\d+)"[^>]*>/g)].filter(
        ([, ref = '']) => {
          const at = parseRef(ref);
          return at !== null && (at.column < plan.left || at.column > plan.right);
        },
      );
      if (!beside.every(([cell]) => now.includes(cell))) return false;
      const isRow = /^(?:<(?:[\w.-]+:)?row\s[^>]*>[^]*?<\/(?:[\w.-]+:)?row>)+$/.test(now);
      const isHidden = /<(?:[\w.-]+:)?row\s[^>]*\shidden\s*=\s*["'](?:1|true)/.test(now);
      return (
        (isRow && !isHidden) || (was === '' && /^(?:<(?:[\w.-]+:)?c r="[A-Z]+\d+" i="\d*"\/>)+$/.test(now))
      );
    }
    default:
      return false;
  }
}

/**
 * Compares a file with new rows with the old one (rule 18): the new cells hold what was asked for, each old cell stands
 * where it has to, and every formula, name and rule speaks of the same cells and of the new ones where they belong to it.
 */
export async function verifyRows(o: {
  old: Book;
  next: Book;
  sides: { old: Side; next: Side };
  /** Missing for a text file. */
  packages?: { old: Package; next: Package };
  main: string;
  change: AppendRows;
  manifest: readonly StatedSpan[];
  derived: readonly { sheet: string; ref: string }[];
  /** Parts that went with a signature. */
  gone?: ReadonlySet<string>;
}): Promise<Verified> {
  const { old, next, change, manifest, derived, packages } = o;
  const isText = old.fields !== undefined;
  const plan = await planRows(old, change);
  const expected = new Expected(plan);
  const places = await checkOutside(o.sides.old, o.sides.next, manifest, o.gone);
  if (isText) {
    if (places.length !== 1 || places[0]?.was !== '')
      throw failed('more than one place of the text was changed');
  } else checkPlaces(places, o.main, (p) => isOwnPlace(plan, p));

  const longer: { sheet: string; ref: string; before: string; after: string }[] = [];
  for (const { name, part } of old.entries) {
    if (part === null && !isText) continue;
    const [a, b] = [await old.sheet(name), await next.sheet(name)];
    if (a === null || b === null) throw failed(`the sheet "${name}" is gone`);
    const own: { ref: string; before: string; after: string }[] = [];
    const emptied = new Set(derived.filter((d) => d.sheet === name).map((d) => d.ref));
    checkGrid({ old: a.grid, next: b.grid, plan, expected, derived: emptied }, own);
    longer.push(...own.map((x) => ({ sheet: name, ...x })));
  }
  if (packages !== undefined) await checkAround({ ...packages, main: o.main, plan, expected }, old, next);
  await checkSums(old, next, (sheet, ref) => {
    const at = parseRef(ref);
    return at === null ? ref : refOf(expected.row(sheet, at.row), at.column);
  });

  const fresh = await newLines(next, plan, expected, isText);
  const diff = [...fresh];
  const room = (): number => Math.max(0, MOST_LINES - diff.length);
  diff.push(
    ...longer
      .slice(0, room())
      .map((x) => ({ ...x, before: short(x.before, 200), after: short(x.after, 200) })),
  );
  const said = new Set(longer.map((x) => `${x.sheet}!${x.ref}`));
  for (const d of derived.filter((x) => !said.has(`${x.sheet}!${x.ref}`)).slice(0, room())) {
    const grid = (await old.sheet(d.sheet))?.grid;
    const at = parseRef(d.ref);
    if (grid === undefined || at === null) continue;
    const row = expected.isOurs(d.sheet) && at.row > plan.last && plan.isMoved ? at.row - plan.count : at.row;
    const before = short(grid.shown(grid.find(row, at.column)), 200);
    diff.push({ ...d, before, after: '', derived: 'value_removed' });
  }
  return { diff, counts: { cells: fresh.length, derived: derived.length }, stale: staleTotals(plan) };
}

/** The new cells as they read back, each with the names of its column and its row. */
async function newLines(
  next: Book,
  plan: RowsPlan,
  expected: Expected,
  isText: boolean,
): Promise<DiffLine[]> {
  const { table: was, last, left, right, count } = plan;
  const bottom = last + count;
  const range = rangeText({ ...was.range, bottom });
  const ref = { sheet: plan.sheet, range, headerRows: was.headerRows };
  const table: Table = await tableBy(next, ref, new SumCheck(next));
  const { grid } = table;
  const fresh: Fresh = {
    given: new Map(plan.cells.map((c) => [refOf(c.row, c.column), c.value])),
    formulas: new Map(
      plan.carried.flatMap((column) => {
        const own = was.grid.formulas.get(was.grid.find(last, column)) ?? '';
        const { text } = expected.formula(own, plan.sheet, { from: { row: last, column } });
        return Array.from(
          { length: count },
          (_, k) => [refOf(last + 1 + k, column), moved(text, k + 1, 0)] as const,
        );
      }),
    ),
  };
  const out: DiffLine[] = [];
  for (let row = last + 1; row <= bottom; row++) {
    let key = '';
    for (let c = left; c <= right && key === ''; c++) key = grid.textOf(grid.find(row, c)) ?? '';
    for (let column = left; column <= right; column++) {
      const at = refOf(row, column);
      const place = `${plan.sheet}!${at}`;
      const cell = grid.find(row, column);
      const name = was.names[column - left];
      const line = {
        ...{ sheet: plan.sheet, ref: at, before: '' },
        ...(name === undefined ? {} : { column: short(name, 80) }),
        ...(key === '' || key === grid.textOf(cell) ? {} : { row: short(key, 80) }),
      };
      const formula = fresh.formulas.get(at);
      const value = fresh.given.get(at) ?? null;
      const model = was.grid.find(last, column);
      const isAlike =
        isText || cell < 0 || model < 0 || grid.format(cell).code === was.grid.format(model).code;
      if (!isAlike) throw failed(`${place} has not the format of the row above`);
      if (formula !== undefined) {
        const now = grid.formulas.get(cell);
        if (now?.toUpperCase() !== formula.toUpperCase() || grid.status(cell) !== 'no_value')
          throw failed(`${place} has not the formula of its column`);
        out.push({ ...line, after: short(`=${now}`, 200) });
        continue;
      }
      if (value === null) {
        if (cell >= 0 && grid.value(cell).kind !== 'empty')
          throw failed(`${letterOf(column)}${row} is a new cell`);
        continue;
      }
      const isWritten = isText && typeof value === 'string' && grid.textOf(cell) === value;
      const read = table.column(column - left).value(cell);
      if (!isWritten && !isAsked(read, value, isText, EMPTY))
        throw failed(`${place} does not read back as it was asked for`);
      out.push({ ...line, after: short(grid.shown(cell), 200) });
    }
  }
  return out;
}
