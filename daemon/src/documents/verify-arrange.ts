import { short } from './answer.ts';
import { type ArrangePlan, areaAfter, linesOf, movedIn, planArranged, staleAfter } from './arrange.ts';
import type { ArrangeRows, DiffLine } from './edits.ts';
import type { Grid } from './grid.ts';
import { failed } from './limits.ts';
import type { Package } from './package.ts';
import { type Range, parseRange, parseRef, rangeText, refOf } from './refs.ts';
import {
  MOST_LINES,
  type Side,
  type StatedSpan,
  type Verified,
  cellsOf,
  checkOutside,
  checkPlaces,
  checkSums,
  valueOf,
} from './verify.ts';
import { Expected, type Written, placesIn } from './verify-follow.ts';
import { FORMULAS, LISTS, type Mark, checkChain, compareMarks, mapList, marksOf } from './verify-marks.ts';
import type { Book } from './xlsx/workbook.ts';

type Line = { sheet: string; ref: string; before: string; after: string };

/** Each cell of the old sheet stands at its new place with all that it holds, and no other cell is there. */
function checkGrid(
  o: { old: Grid; next: Grid; plan: ArrangePlan; expected: Expected; emptied: ReadonlySet<string> },
  changed: Line[],
): void {
  const { old, next, plan, expected, emptied } = o;
  const isOurs = expected.isOurs(old.name);
  const { first, last, gone } = plan;
  let [count, open] = [0, 0];
  for (const { row, column, cell } of cellsOf(old)) {
    const now = expected.row(old.name, row);
    if (now === undefined) continue;
    const ref = refOf(now, column);
    const place = `${old.name}!${ref}`;
    const there = next.find(now, column);
    const formula = old.formulas.get(cell);
    const isEmptied = emptied.has(ref);
    if (isEmptied) open++;
    // A cell that an array formula fills has no formula of its own, so nothing of it is left.
    if (there < 0 && isEmptied && formula === undefined) continue;
    count++;
    const isLost = there < 0 || (isEmptied && formula === undefined);
    if (isLost || (!isEmptied && valueOf(old, cell) !== valueOf(next, there)))
      throw failed(`${place} does not hold what stood at ${refOf(row, column)}`);
    const after = next.formulas.get(there);
    if (formula === undefined) {
      if (after !== undefined) throw failed(`${place} has a formula, and had none`);
      continue;
    }
    const own = isOurs && row >= first && row <= last ? row : null;
    const wanted = expected.text(formula, old.name, { is: 'cell', row: own }, place);
    if (after?.toUpperCase() !== wanted.toUpperCase())
      throw failed(`the formula of ${place} would not read the cells that it should`);
    const isMoved = own !== null || now !== row || wanted !== formula;
    const isOld = expected.isOpen(formula, old.name, own, isMoved);
    if (isEmptied ? next.value(there).status !== 'no_value' : isOld)
      throw failed(`${place} would show a result of the rows as they were`);
    if (isOld && gone.length > 0 && wanted !== formula)
      changed.push({ sheet: old.name, ref, before: `=${formula}`, after: `=${after}` });
  }
  if ([...cellsOf(next)].length !== count) throw failed(`"${old.name}" has more cells than before`);
  if (open !== emptied.size) throw failed(`a result was taken from a cell of "${old.name}" that had none`);
}

/** A result that stands reads no cell whose own result was taken away. */
async function checkOpen(next: Book, derived: readonly { sheet: string; ref: string }[]): Promise<void> {
  /** By sheet and column, the rows in their order. */
  const open = new Map<string, number[]>();
  for (const { sheet, ref } of derived) {
    const at = parseRef(ref);
    if (at === null) continue;
    const key = `${at.column} ${sheet.toLowerCase()}`;
    const rows = open.get(key) ?? [];
    if (rows.length === 0) open.set(key, rows);
    rows.push(at.row);
  }
  for (const rows of open.values()) rows.sort((a, b) => a - b);
  const columns = [...open.keys()].map((key) => ({
    ...{ key, column: Number.parseInt(key, 10), sheet: key.slice(key.indexOf(' ') + 1) },
  }));
  const holds = (sheet: string, r: Range): boolean =>
    columns.some((c) => {
      if (c.sheet !== sheet || c.column < r.left || c.column > r.right) return false;
      const rows = open.get(c.key) ?? [];
      let [low, high] = [0, rows.length];
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((rows[middle] ?? 0) < r.top) low = middle + 1;
        else high = middle;
      }
      return (rows[low] ?? Infinity) <= r.bottom;
    });
  if (columns.length === 0) return;
  for (const { name, part } of next.entries) {
    const grid = part === null ? undefined : (await next.sheet(name))?.grid;
    for (const [cell, text] of grid?.formulas ?? [])
      if (grid?.value(cell).status !== 'no_value')
        for (const p of placesIn(text, name))
          if (holds(p.sheet, p.range))
            throw failed(
              `${name}!${grid?.refOf(cell) ?? ''} would show a result of cells that have none now`,
            );
  }
}

const P = String.raw`(?:[\w.-]+:)?`;
const ROW = new RegExp(`<(${P})row(?=[\\s/>])[^>]*?(?:/>|>[^]*?</\\1row>)`, 'g');
const CELL = new RegExp(`<(${P})c(?=[\\s>])[^>]*(?<!/)>[^]*?</\\1c>`, 'g');
const FORMULA = new RegExp(`<${P}f(?=[\\s/>])([^>]*?)(?:/>|>[^<]*</${P}f>)`);
const VALUE = new RegExp(`<${P}v(?=[\\s/>])[^>]*?(?:/>|>[^<]*</${P}v>)`);
const without = (names: string, text: string): string =>
  text.replaceAll(new RegExp(String.raw`\s+(?:${names})\s*=\s*(?:"[^"]*"|'[^']*')`, 'g'), '').trimEnd();
/**
 * A row without its number, which it and each of its cells have. A cell with a formula stands without that and without its
 * result, which are compared with the grids.
 */
const bareRow = (row: string): string =>
  row
    .replaceAll(CELL, (cell) => {
      const f = FORMULA.exec(cell);
      if (f === null) return cell;
      const rest = cell.replace(FORMULA, `<f${without('t|ref|si', f[1] ?? '')}>`).replace(VALUE, '');
      const head = rest.indexOf('>');
      return without('t', rest.slice(0, head)) + rest.slice(head);
    })
    .replace(/^(<[^>]*?\sr\s*=\s*["'])\d+/, '$1')
    .replaceAll(/(<(?:[\w.-]+:)?c(?=\s)[^>]*?\sr\s*=\s*["'][A-Z]+)\d+/g, '$1');
/** The rows are the same ones to the last letter, but for their numbers and their formulas: with heights and formats. */
function areRows(plan: ArrangePlan, was: string, now: string): boolean {
  const [old, next] = [was, now].map((x) => [...x.matchAll(ROW)].map(([row]) => bareRow(row)));
  const { first, last, order } = plan;
  if (old?.length !== last - first + 1 || next?.length !== order.length) return false;
  return order.every((row, i) => old[row - first] === next[i]);
}
/** Whether a place outside the rows holds what may be written there. */
function isOwnPlace(
  plan: ArrangePlan,
  { span, was, now }: { span: StatedSpan; was: string; now: string },
): boolean {
  switch (span.kind) {
    case 'row':
      return areRows(plan, was, now);
    case 'place': {
      if (/calcChain[^/]*$/i.test(span.part))
        if (now === '' ? /^<(?:[\w.-]+:)?c\s[^<>]*>$/.test(was) : was === '' && /^ i="\d+"$/.test(now))
          return true;
      const [a, b] = [was, now].map((x) => /^([A-Z]*)(\d+)$/.exec(x));
      return a != null && b != null && a[1] === b[1];
    }
    case 'range':
      return was !== '' && !/[<>"]/.test(now);
    case 'formula':
      return was !== '' && /^(?:[^<>]*|<(?:[\w.-]+:)?f(?:\s[^<>]*)?>[^<>]*<\/(?:[\w.-]+:)?f>)$/.test(now);
    default:
      return false;
  }
}

const REFS: Record<string, 'ref' | 'sqref' | undefined> = {
  ...{ dimension: 'ref', mergeCell: 'ref', hyperlink: 'ref', autoFilter: 'ref', table: 'ref' },
  ...{ sortState: 'ref', sortCondition: 'ref', protectedRange: 'sqref', ignoredError: 'sqref' },
  ...{ conditionalFormatting: 'sqref', dataValidation: 'sqref' },
};
/** The marks of a sheet or of a table on it as they have to be. */
function marksAfter(
  marks: readonly Mark[],
  o: { sheet: string; where: string; plan: ArrangePlan; expected: Expected },
): Mark[] {
  const { sheet, where, plan, expected } = o;
  const isOurs = expected.isOurs(sheet);
  const rows = (r: Range): readonly [number, number] => {
    const found = areaAfter(plan, r);
    if (found === null) throw failed(`${rangeText(r)} in ${where} names some of the rows, and not all`);
    return found;
  };
  const listOf = (i: number): number => {
    for (let at = i; at >= 0; at = marks[at]?.parent ?? -1) if (LISTS.has(marks[at]?.name ?? '')) return at;
    return -1;
  };
  /** The cells of each rule, which can be said behind its formulas. */
  const areas = new Map<number, Range[]>();
  marks.forEach((m, i) => {
    const said = m.name === 'sqref' ? m.text : LISTS.has(m.name) ? m.attributes['sqref'] : undefined;
    if (said !== undefined)
      areas.set(
        listOf(i),
        said
          .trim()
          .split(/\s+/)
          .flatMap((x) => parseRange(x) ?? []),
      );
  });
  const table = marks[0]?.name === 'table' ? marks[0] : undefined;
  const at = parseRange(table?.attributes['ref'] ?? '');
  const first = (at?.top ?? 0) + Number(table?.attributes['headerRowCount'] ?? 1);
  return marks.map((m, i): Mark => {
    const next = { ...m, attributes: { ...m.attributes } };
    const key = isOurs ? REFS[m.name] : undefined;
    const said = key === undefined ? undefined : m.attributes[key];
    // The used range is a hint, and apps leave old ones behind.
    const hint = m.name === 'dimension' ? parseRange(said ?? '') : null;
    const isLeft = hint !== null && areaAfter(plan, hint) === null;
    if (key !== undefined && said !== undefined && !isLeft) next.attributes[key] = mapList(said, rows);
    if (isOurs && m.name === 'sqref') next.text = mapList(m.text, rows);
    const text = (old: string, written: Written): string => expected.text(old, sheet, written, where);
    const list = listOf(i);
    if (list >= 0) {
      const written: Written =
        marks[list]?.name === 'sparkline'
          ? { is: 'cell', row: null }
          : { is: 'rule', areas: areas.get(list) ?? [] };
      if (FORMULAS.has(m.name)) next.text = text(m.text, written);
      const val = m.attributes['val'];
      if (m.name === 'cfvo' && val !== undefined && /[A-Za-z]/.test(val))
        next.attributes['val'] = text(val, written);
    }
    const location = m.attributes['location'];
    if (m.name === 'hyperlink' && location?.includes('!') === true)
      next.attributes['location'] = text(location, { is: 'cell', row: null });
    if (m.name === 'calculatedColumnFormula') next.text = text(m.text, { is: 'column', row: first });
    if (m.name === 'totalsRowFormula') next.text = text(m.text, { is: 'cell', row: null });
    return next;
  });
}
/** Pictures and charts below the rows go up with the cells on which they stand. Others stay. */
function drawingAfter(marks: readonly Mark[], { last, gone }: ArrangePlan): Mark[] {
  let goesUp = false;
  return marks.map((m): Mark => {
    const around = marks[m.parent]?.name;
    if (m.name !== 'row' || (around !== 'from' && around !== 'to')) return m;
    // They count from 0.
    if (around === 'from') goesUp = Number(m.text) >= last;
    return goesUp ? { ...m, text: String(Number(m.text) - gone.length) } : m;
  });
}
interface Name {
  name: string;
  scope: string;
  text: string;
}
async function namesIn(p: Package, main: string): Promise<Name[]> {
  const said = await marksOf(p, main);
  const sheets = said.filter((m) => m.name === 'sheet').map((m) => m.attributes['name'] ?? '');
  return said.flatMap((m) =>
    m.name === 'definedName'
      ? [
          {
            ...{ name: m.attributes['name'] ?? '', text: m.text },
            scope: sheets[Number(m.attributes['localSheetId'] ?? 0)] ?? '',
          },
        ]
      : [],
  );
}

/** Whether a text that nobody has changed would mean other cells than before. */
const isLeftBehind = (text: string, sheet: string, expected: Expected): boolean =>
  expected.reads(text, sheet) ||
  expected.text(text, sheet, { is: 'cell', row: null }, 'a chart').toUpperCase() !== text.toUpperCase();

/** All that names cells beside the cells themselves speaks of the same rows, or of all of them. */
async function checkAround(
  o: { old: Package; next: Package },
  main: string,
  plan: ArrangePlan,
  expected: Expected,
  books: { old: Book; next: Book },
): Promise<void> {
  const check = async (part: string, after: (marks: Mark[]) => Mark[]): Promise<void> => {
    const wanted = after(await marksOf(o.old, part));
    compareMarks(part, wanted, wanted, await marksOf(o.next, part));
  };
  const names = await namesIn(o.old, main);
  const isKept = (m: Mark): boolean => m.name !== 'calcPr';
  let at = 0;
  const wanted = (await marksOf(o.old, main)).filter(isKept).map((m): Mark => {
    if (m.name !== 'definedName') return m;
    const { scope } = names[at++] ?? { scope: '' };
    return { ...m, text: expected.text(m.text, scope, { is: 'name' }, main) };
  });
  compareMarks(main, wanted, wanted, (await marksOf(o.next, main)).filter(isKept));
  for (const { name, part } of books.old.entries) {
    if (part === null) continue;
    await check(part, (marks) => marksAfter(marks, { sheet: name, where: part, plan, expected }));
    for (const { type, part: to } of o.old.relations(part)) {
      if (to === null) continue;
      if (type === 'table')
        await check(to, (marks) => marksAfter(marks, { sheet: name, where: to, plan, expected }));
      if (type !== 'drawing') continue;
      if (expected.isOurs(name)) await check(to, (marks) => drawingAfter(marks, plan));
      for (const chart of o.old.relations(to))
        if (chart.type === 'chart' && chart.part !== null)
          for (const m of await marksOf(o.old, chart.part))
            if (m.name === 'f' && isLeftBehind(m.text, name, expected))
              throw failed(`a chart on "${name}" would show other rows`);
    }
  }
  await checkChain({ ...o, main, sheet: plan.sheet, books });
}

/**
 * Compares a file whose rows were arranged with the old one (rule 18): the rows that were to go are gone, each other one
 * stands at its new place as it was, and nothing else differs or speaks of a row that is another one now.
 */
export async function verifyArranged(o: {
  old: Book;
  next: Book;
  sides: { old: Side; next: Side };
  /** Missing for a text file. */
  packages?: { old: Package; next: Package };
  main: string;
  change: ArrangeRows;
  manifest: readonly StatedSpan[];
  derived: readonly { sheet: string; ref: string }[];
  /** Parts that went with a signature. */
  gone?: ReadonlySet<string>;
}): Promise<Verified> {
  const { old, next, change, manifest, derived, packages } = o;
  const plan = await planArranged(old, change);
  const places = await checkOutside(o.sides.old, o.sides.next, manifest, o.gone);
  if (places.filter((p) => p.span.kind === 'row').length !== 1)
    throw failed('the rows were not moved in one piece');
  if (packages === undefined) {
    if (places.length !== 1) throw failed('more than one place of the text was changed');
  } else checkPlaces(places, o.main, (p) => isOwnPlace(plan, p));
  const expected = new Expected(plan, old, packages === undefined ? [] : await namesIn(packages.old, o.main));
  const changed: Line[] = [];
  for (const { name, part } of old.entries) {
    if (part === null && packages !== undefined) continue;
    const [a, b] = [await old.sheet(name), await next.sheet(name)];
    if (a === null || b === null) throw failed(`the sheet "${name}" is gone`);
    const emptied = new Set(derived.filter((d) => d.sheet === name).map((d) => d.ref));
    checkGrid({ old: a.grid, next: b.grid, plan, expected, emptied }, changed);
  }
  await checkOpen(next, derived);
  if (packages !== undefined) await checkAround(packages, o.main, plan, expected, { old, next });
  await checkSums(old, next, (sheet, ref) => {
    const at = parseRef(ref);
    const row = at === null ? undefined : expected.row(sheet, at.row);
    return at === null || row === undefined ? '' : refOf(row, at.column);
  });

  const diff: DiffLine[] = [];
  const add = (line: DiffLine): void => {
    if (diff.length < MOST_LINES) diff.push(line);
  };
  for (const line of linesOf(plan)) add(line);
  for (const x of changed) add({ ...x, before: short(x.before, 200), after: short(x.after, 200) });
  const said = new Set(changed.map((x) => `${x.sheet}!${x.ref}`));
  const before = new Map(plan.order.map((row, i) => [plan.first + i, row]));
  for (const d of derived) {
    if (diff.length >= MOST_LINES) break;
    if (said.has(`${d.sheet}!${d.ref}`)) continue;
    const [grid, at] = [(await old.sheet(d.sheet))?.grid, parseRef(d.ref)];
    if (grid === undefined || at === null) continue;
    const isBelow = at.row > plan.last - plan.gone.length;
    const row = !expected.isOurs(d.sheet)
      ? at.row
      : isBelow
        ? at.row + plan.gone.length
        : (before.get(at.row) ?? at.row);
    add({
      ...d,
      before: short(grid.shown(grid.find(row, at.column)), 200),
      after: '',
      derived: 'value_removed',
    });
  }
  const counts = { removed: plan.gone.length, moved: movedIn(plan).length, derived: derived.length };
  return { diff, counts, stale: staleAfter(plan) };
}
