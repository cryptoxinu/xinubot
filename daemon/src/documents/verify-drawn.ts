import { failed } from './limits.ts';
import type { Package } from './package.ts';
import { type Range, parseRange } from './refs.ts';
import { type StatedSpan, valueOf } from './verify.ts';
import { namedIn, placesIn } from './verify-follow.ts';
import { type Mark, compareMarks, mapList, marksOf } from './verify-marks.ts';
import type { Book } from './xlsx/workbook.ts';

export interface Name {
  name: string;
  scope: string;
  text: string;
}
/** The names of a workbook. One that holds for all sheets has the first of them. */
export async function namesIn(p: Package, main: string): Promise<Name[]> {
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

/** One of the two files, with all that says what a reference reads in it. */
interface Side {
  p: Package;
  book: Book;
  names: readonly Name[];
}
interface Line {
  /** Which row of its range it is, from 0. */
  at: number;
  says: string;
  isOpen: boolean;
}
/** Every row that a reference reads, with all that its cells show. Null: nobody can say what it reads. */
async function linesOf(
  side: Side,
  text: string,
  sheet = '',
  seen: readonly string[] = [],
): Promise<Line[] | null> {
  const out: Line[] = [];
  const add = async (on: string, range: Range): Promise<boolean> => {
    // A file outside does not change with this one.
    if (on.includes('[')) return true;
    const grid = (await side.book.sheet(on))?.grid;
    if (grid === undefined) return false;
    const rows = new Map<number, Line>();
    grid.each(range, (cell, row, column) => {
      const line = rows.get(row) ?? { at: row - range.top, says: '', isOpen: false };
      line.says += `${column - range.left} ${valueOf(grid, cell)} `;
      line.isOpen ||= grid.value(cell).status === 'no_value';
      rows.set(row, line);
    });
    out.push(...rows.values());
    return true;
  };
  for (const { sheet: on, range } of placesIn(text, sheet)) if (!(await add(on, range))) return null;
  for (const word of namedIn(text)) {
    const table = side.book.tables.find((t) => t.name.toLowerCase() === word);
    if (table !== undefined) {
      if (!(await add(table.sheet, table.range))) return null;
      continue;
    }
    const name = side.names.find((n) => n.name.toLowerCase() === word);
    const own = name === undefined || seen.includes(word) ? null : name;
    const lines = own === null ? null : await linesOf(side, own.text, own.scope, [...seen, word]);
    if (lines === null) return null;
    out.push(...lines);
  }
  return out;
}

const POINTS = ['strCache', 'numCache', 'multiLvlStrCache', 'dlblRangeCache', 'dlblFieldTableCache'];
const AROUND = ['strRef', 'numRef', 'multiLvlStrRef', 'datalabelsRange', 'dlblFTEntry'];
const isReference = (m: Mark): boolean => m.name === 'f' || m.name === 'sqref';

/** Whether a place outside the sheets holds what charts and pivot tables may lose or get. */
export function isDrawnPlace({ span, was, now }: { span: StatedSpan; was: string; now: string }): boolean {
  if (span.kind === 'points')
    return now === '' && POINTS.includes(/^<(?:[\w.-]+:)?(\w+)[\s/>][^]*>$/.exec(was)?.[1] ?? '');
  return (
    span.kind === 'refresh' &&
    /pivotCacheDefinition[^/]*$/i.test(span.part) &&
    (was === '' ? now === ' refreshOnLoad="1"' : /^(?:0|false)$/.test(was) && now === '1')
  );
}

interface Expected {
  /** What a reference has to say in the new file. */
  text: (text: string, where: string) => string;
  /** The rows of a range of our sheet. */
  rows: (range: Range, where: string) => readonly [number, number];
  isOurs: (sheet: string) => boolean;
  /** Whether a text that stays as it is would mean other cells. */
  isLeftBehind: (text: string) => boolean;
  /** Whether the source of a pivot table may stay as it is although it could take new rows in: the answer says so. */
  mayStay: (range: Range | null) => boolean;
}

/**
 * Charts and the sources of pivot tables read the cells that they should, a chart keeps points only of cells that show
 * the same as before, and a pivot table that reads others is worked out anew (rule 18).
 */
export async function checkDrawn(
  o: { old: Package; next: Package; main: string; books: { old: Book; next: Book } },
  expected: Expected,
): Promise<void> {
  const { main, books } = o;
  const old: Side = { p: o.old, book: books.old, names: await namesIn(o.old, main) };
  const next: Side = { p: o.next, book: books.next, names: await namesIn(o.next, main) };
  const found = new Map(
    o.old.names.flatMap((name) =>
      o.old
        .relations(name)
        .flatMap(({ type, part }): [string, string][] => (part === null ? [] : [[part, type]])),
    ),
  );
  for (const [part, type] of found) {
    if (type === 'chart') await checkChart(part, old, next, expected);
    if (type === 'pivotCacheDefinition') await checkSource(part, old, next, expected);
    if (type === 'chartEx')
      for (const m of await marksOf(o.old, part))
        if (isReference(m) && expected.isLeftBehind(m.text)) throw failed(`${part} would show other rows`);
  }
}

async function checkChart(part: string, old: Side, next: Side, expected: Expected): Promise<void> {
  const [was, now] = [await marksOf(old.p, part), await marksOf(next.p, part)];
  const around = (i: number): number => {
    for (let at = was[i]?.parent ?? -1; at >= 0; at = was[at]?.parent ?? -1)
      if (AROUND.includes(was[at]?.name ?? '')) return at;
    return -1;
  };
  const wanted: Mark[] = [];
  /** References of which the new file still has the points. */
  const kept = new Set<number>();
  let gone = -1;
  was.forEach((m, i) => {
    if (gone >= 0 && isWithin(was, i, gone)) return;
    gone = -1;
    if (POINTS.includes(m.name)) {
      if (now[wanted.length]?.name !== m.name) {
        gone = i;
        return;
      }
      kept.add(around(i));
    }
    wanted.push(isReference(m) ? { ...m, text: expected.text(m.text, part) } : m);
  });
  compareMarks(part, wanted, wanted, now);
  for (const [i, m] of was.entries()) {
    if (!isReference(m) || !kept.has(around(i))) continue;
    const [a, b] = [await linesOf(old, m.text), await linesOf(next, expected.text(m.text, part))];
    if (a === null || b === null || JSON.stringify(a) !== JSON.stringify(b))
      throw failed(`${part} would show the points of ${m.text} as they were`);
  }
}
function isWithin(marks: readonly Mark[], i: number, around: number): boolean {
  for (let at = marks[i]?.parent ?? -1; at >= 0; at = marks[at]?.parent ?? -1) if (at === around) return true;
  return false;
}

async function checkSource(part: string, old: Side, next: Side, expected: Expected): Promise<void> {
  const [was, now] = [await marksOf(old.p, part), await marksOf(next.p, part)];
  const isOn = (marks: readonly Mark[]): boolean =>
    ['1', 'true'].includes(marks[0]?.attributes['refreshOnLoad'] ?? '');
  const isSame = JSON.stringify(was) === JSON.stringify(now);
  const wanted = was.map((m, i): Mark => {
    const attributes = { ...m.attributes };
    const { ref, sheet = '' } = attributes;
    if (m.name === 'worksheetSource' || m.name === 'rangeSet')
      if (ref !== undefined && expected.isOurs(sheet))
        attributes['ref'] = mapList(ref, (r) => expected.rows(r, part));
    if (i === 0 && isOn(now)) attributes['refreshOnLoad'] = now[0]?.attributes['refreshOnLoad'];
    return { ...m, attributes };
  });
  const at = was.find((m) => m.name === 'worksheetSource')?.attributes;
  const mayStay = expected.mayStay(
    expected.isOurs(at?.['sheet'] ?? '') ? parseRange(at?.['ref'] ?? '') : null,
  );
  if (!isSame || !mayStay) compareMarks(part, wanted, wanted, now);
  const source = was.findIndex((m) => m.name === 'worksheetSource');
  const [a, b] = [was[source], now[source]].map((m) => m?.attributes ?? {});
  if (source < 0 || a?.['id'] !== undefined) return;
  const read = (side: Side, { ref, sheet = '', name = '' }: Mark['attributes']): Promise<Line[] | null> =>
    linesOf(side, ref === undefined ? name : `'${sheet.replaceAll("'", "''")}'!${ref}`);
  const [before, after] = [await read(old, a ?? {}), await read(next, b ?? {})];
  if (isOn(now) && !isOn(was) && after?.some((l) => l.isOpen) !== false)
    throw failed(`${part} would be worked out from cells without a result`);
  if (isOn(now) || mayStay || before === null || after === null) return;
  // The same rows in another order come to the same table. One that has only lost results is named in the answer.
  const [x, y] = [before, after].map((all) => all.filter((l) => l.says !== '').length);
  if (x !== y) throw failed(`${part} would show rows that are gone`);
}
