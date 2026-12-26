import { createHash } from 'node:crypto';
import type { DiffLine, OneCell } from './edits.ts';
import { short } from './answer.ts';
import { type Grid, type Value, plain } from './grid.ts';
import { failed } from './limits.ts';
import type { Package } from './package.ts';
import { instantOf } from './dates.ts';
import { compare, parse } from './decimal.ts';
import { place } from './fit.ts';
import { refOf } from './refs.ts';
import { staleBeside } from './stale.ts';
import { SumCheck } from './xlsx/check.ts';
import type { Book } from './xlsx/workbook.ts';

/** A changed place as the writer states it: byte offsets in one part of the old and of the new file. */
export interface StatedSpan {
  part: string;
  was: readonly [number, number];
  now: readonly [number, number];
  kind: string;
}
/** Two files to compare, each as its parts. A text file is one part without a name. */
export interface Side {
  names: readonly string[];
  stream: (part: string) => AsyncIterable<Buffer>;
}
export const packageSide = (p: Package): Side => ({ names: p.names, stream: (part) => p.stream(part) });
export const plainSide = (bytes: Buffer): Side => ({
  names: [''],
  // eslint-disable-next-line @typescript-eslint/require-await -- the same shape as a part that unpacks
  stream: async function* () {
    yield bytes;
  },
});

/** What a part holds outside the places that may differ, as a digest for each stretch between them, and the places. */
async function outside(
  chunks: AsyncIterable<Buffer>,
  spans: readonly (readonly [number, number])[],
): Promise<{ between: string[]; inside: string[] }> {
  const between: string[] = [];
  const inside: string[] = [];
  let hash = createHash('sha256');
  let held: Buffer[] = [];
  let [at, next] = [0, 0];
  /** Ends what lies before the next edge. */
  const turn = (): void => {
    for (let s = spans[next]; s !== undefined; s = spans[next]) {
      if (at === s[0] && between.length === next) {
        between.push(hash.digest('hex'));
        hash = createHash('sha256');
      }
      if (at !== s[1] || between.length !== next + 1) return;
      inside.push(Buffer.concat(held).toString('utf8'));
      held = [];
      next++;
    }
  };
  turn();
  for await (const chunk of chunks) {
    let from = 0;
    while (from < chunk.length) {
      const span = spans[next];
      const isInside = span !== undefined && between.length === next + 1;
      const edge = span === undefined ? Infinity : isInside ? span[1] : span[0];
      const to = Math.min(chunk.length, from + edge - at);
      const piece = chunk.subarray(from, to);
      if (isInside) held.push(Buffer.from(piece));
      else hash.update(piece);
      at += piece.length;
      from = to;
      turn();
    }
  }
  if (next !== spans.length) throw failed('a changed place lies outside its part');
  between.push(hash.digest('hex'));
  return { between, inside };
}

/**
 * Whether both files are equal, byte for byte, outside the stated places, and but for the parts that are `gone`. Gives
 * what stands in these places.
 */
export async function checkOutside(
  old: Side,
  next: Side,
  manifest: readonly StatedSpan[],
  gone: ReadonlySet<string> = new Set(),
): Promise<{ span: StatedSpan; was: string; now: string }[]> {
  const names = old.names.filter((n) => !gone.has(n));
  if (JSON.stringify(names) !== JSON.stringify(next.names)) throw failed('its list of parts is another one');
  const out: { span: StatedSpan; was: string; now: string }[] = [];
  for (const part of names) {
    const spans = manifest.filter((s) => s.part === part).sort((a, b) => a.was[0] - b.was[0]);
    spans.forEach((s, i) => {
      const before = spans[i - 1];
      if (s.was[0] < (before?.was[1] ?? 0) || s.now[0] < (before?.now[1] ?? 0))
        throw failed('two changed places overlap');
    });
    const [a, b] = [
      await outside(
        old.stream(part),
        spans.map((s) => s.was),
      ),
      await outside(
        next.stream(part),
        spans.map((s) => s.now),
      ),
    ];
    const at = a.between.findIndex((digest, i) => digest !== b.between[i]);
    if (at >= 0)
      throw failed(
        `${part === '' ? 'the file' : part} differs ${at === 0 ? 'before' : 'after'} its changed ${plural(at)} place`,
      );
    spans.forEach((span, i) => out.push({ span, was: a.inside[i] ?? '', now: b.inside[i] ?? '' }));
  }
  if (manifest.some((s) => !names.includes(s.part))) throw failed('a changed place is in no part');
  return out;
}
const plural = (n: number): string => (n === 0 ? 'first' : `${n}.`);

/** The attributes of a cell without its type: they hold its place and its format. */
const attributesOf = (cell: string): string =>
  (/^<(?:[\w.-]+:)?c((?:\s[^>]*?)?)\/?>/.exec(cell)?.[1] ?? '?')
    .replace(/\s+t\s*=\s*(?:"[^"]*"|'[^']*')/, '')
    .trimEnd();

/** Each changed place holds what its kind may hold, and nothing beside it. */
export function checkPlaces(
  places: readonly { span: StatedSpan; was: string; now: string }[],
  main: string,
  /** What an edit may write beside values. */
  isOwn: (place: { span: StatedSpan; was: string; now: string }) => boolean = () => false,
): void {
  for (const place of places) {
    const { span, was, now } = place;
    const { kind, part } = span;
    const isSound =
      isOwn(place) ||
      (kind === 'signature'
        ? now === ''
        : kind === 'cell'
          ? was === ''
            ? /^<(?:[\w.-]+:)?c\s[^>]*>[^]*<\/(?:[\w.-]+:)?c>$/.test(now)
            : attributesOf(was) === attributesOf(now) && attributesOf(now) !== '?'
          : kind === 'cached_value'
            ? now === '' && /^(?:\s+t\s*=\s*["'][a-z]+["']|<(?:[\w.-]+:)?v[\s/>][^]*)$/i.test(was)
            : kind === 'calc_flag' &&
              part === main &&
              /^(?: fullCalcOnLoad="1"|<(?:[\w.-]+:)?calcPr fullCalcOnLoad="1"\/>)$/.test(now));
    if (!isSound) throw failed(`a place in ${part} was changed that is no value (${kind})`);
  }
}

export interface Seen {
  row: number;
  column: number;
  cell: number;
}
export function* cellsOf(grid: Grid): Generator<Seen> {
  for (let i = 0; i < grid.rows; i++) {
    const [from, to] = grid.bounds(i);
    const row = grid.rowNumber(i);
    for (let cell = from; cell < to; cell++) yield { row, column: grid.columnOf(cell), cell };
  }
}
const textOf = (grid: Grid, cell: number): string =>
  JSON.stringify([valueOf(grid, cell), grid.formulas.get(cell)]);
/** All that a cell shows, without the formula behind it. */
export const valueOf = (grid: Grid, cell: number): string => {
  const v = grid.value(cell);
  // The flag that asks for a full calculation is ours, so a value that was right is right still.
  const status = v.status === 'unverified' ? 'cached' : v.status;
  return JSON.stringify([v.kind, v.text, status, v.unit, grid.format(cell).code]);
};

/** No cell differs but the named ones and those whose stored value was taken away. */
export function checkCells(
  old: Grid,
  next: Grid,
  named: ReadonlySet<string>,
  derived: ReadonlySet<string>,
): void {
  const [a, b] = [cellsOf(old), cellsOf(next)];
  let [x, y] = [a.next(), b.next()];
  while (x.done !== true || y.done !== true) {
    const [p, q] = [x.done === true ? null : x.value, y.done === true ? null : y.value];
    const order = p === null ? 1 : q === null ? -1 : p.row - q.row || p.column - q.column;
    const at = (order <= 0 ? p : q) as Seen;
    const ref = refOf(at.row, at.column);
    if (!named.has(ref)) {
      const isEmptied = derived.has(ref);
      if (order > 0) throw failed(`${old.name}!${ref} is a new cell`);
      if (isEmptied) {
        // A cell that an array formula fills has no formula of its own, so nothing of it is left.
        const formula = p === null ? undefined : old.formulas.get(p.cell);
        const isGone = order < 0 && formula === undefined;
        const isOpen =
          order === 0 &&
          q !== null &&
          next.formulas.get(q.cell) === formula &&
          next.value(q.cell).status === 'no_value';
        if (!isGone && !isOpen) throw failed(`${old.name}!${ref} was to lose only its stored value`);
      } else if (order !== 0 || p === null || q === null || textOf(old, p.cell) !== textOf(next, q.cell))
        throw failed(`${old.name}!${ref} differs, and nobody asked for it`);
    }
    if (order <= 0) x = a.next();
    if (order >= 0) y = b.next();
  }
}

/** `was`: what stood there. A time keeps its zone, since nobody has asked for another one. */
export const isAsked = (v: Value, given: OneCell['value'], isText: boolean, was: Value): boolean => {
  const now = plain(v);
  if (given === null) return now === null && v.kind === 'empty';
  if (typeof given === 'string') return now === given || (isText && now === `'${given}`);
  if (typeof given === 'boolean') return now === given;
  if (typeof now !== 'object' || now === null) return false;
  if ('n' in given) {
    const [a, b] = ['n' in now ? parse(now.n) : null, parse(given.n)];
    return a !== null && b !== null && compare(a, b) === 0;
  }
  if ('n' in now || instantOf(now) !== instantOf(given)) return false;
  return v.kind !== 'datetime' || was.kind !== 'datetime' || v.unit === was.unit;
};

export interface Verified {
  diff: DiffLine[];
  /** Cells and stored values that were changed, or rows that went or moved. */
  counts: { derived: number } & ({ cells: number } | { removed: number; moved: number });
  /** Numbers that somebody typed and that fitted the old values: nothing works them out again. */
  stale: string[];
}
/** Lines of the diff that anybody is given. The counts say how many there are. */
export const MOST_LINES = 200;

/**
 * Compares the changed file with the old one by the reader that answers questions, and by nothing of the writer (rule
 * 18). Throws with the first difference that was not asked for.
 */
export async function verifyBook(o: {
  old: Book;
  next: Book;
  sides: { old: Side; next: Side };
  /** The part that holds the list of sheets; empty for a text file. */
  main: string;
  cells: readonly OneCell[];
  manifest: readonly StatedSpan[];
  derived: readonly { sheet: string; ref: string }[];
  /** Parts that went with a signature. */
  gone?: ReadonlySet<string>;
}): Promise<Verified> {
  const { old, next, cells, manifest, derived } = o;
  const isText = old.fields !== undefined;
  const places = await checkOutside(o.sides.old, o.sides.next, manifest, o.gone);
  if (!isText) checkPlaces(places, o.main);
  const placed = await place(old, cells);
  const refs = (list: readonly { sheet: string; ref: string }[], sheet: string): Set<string> =>
    new Set(list.filter((c) => c.sheet === sheet).map((c) => c.ref));
  const touched = new Set([...placed.map((p) => p.cell.sheet), ...derived.map((d) => d.sheet)]);
  for (const name of touched) {
    const [a, b] = [await old.sheet(name), await next.sheet(name)];
    if (a === null || b === null) throw failed(`the sheet "${name}" is gone`);
    const named = refs(
      placed.map((p) => p.cell),
      name,
    );
    checkCells(a.grid, b.grid, named, refs(derived, name));
  }
  await checkSums(old, next);

  const after = await place(next, cells);
  const diff = placed.map((p, i): DiffLine => {
    const now = after[i] ?? p;
    const cell = now.grid.find(now.row, now.column);
    const value = now.holds?.value(cell) ?? now.grid.value(cell);
    const at = p.grid.find(p.row, p.column);
    const was = p.holds?.value(at) ?? p.grid.value(at);
    // In a text file the letters are the value, whatever a column of them is taken for.
    const isWritten = isText && typeof p.cell.value === 'string' && now.grid.textOf(cell) === p.cell.value;
    if (!isWritten && !isAsked(value, p.cell.value, isText, was))
      throw failed(`${p.cell.sheet}!${p.cell.ref} does not read back as it was asked for`);
    return { ...lineOf(p.grid, p.row, p.column, p.table), after: short(now.grid.shown(cell), 200) };
  });
  const emptied = derived.slice(0, Math.max(0, MOST_LINES - diff.length));
  for (const p of await place(
    old,
    emptied.map((d) => ({ ...d, value: null })),
  ))
    diff.push({ ...lineOf(p.grid, p.row, p.column, p.table), after: '', derived: 'value_removed' });
  return { diff, counts: { cells: cells.length, derived: derived.length }, stale: staleBeside(placed) };
}

export function lineOf(
  grid: Grid,
  row: number,
  column: number,
  table:
    { names: string[]; range: { left: number; right: number; top: number }; headerRows: number } | undefined,
): Omit<DiffLine, 'after'> {
  const before = short(grid.shown(grid.find(row, column)), 200);
  const line = { sheet: grid.name, ref: refOf(row, column), before };
  if (table === undefined || row < table.range.top + table.headerRows) return line;
  const name = table.names[column - table.range.left];
  // The first text of a row names it.
  let key = '';
  for (let c = table.range.left; c <= table.range.right && key === ''; c++)
    if (c !== column) key = grid.textOf(grid.find(row, c)) ?? '';
  return {
    ...line,
    ...(name === undefined ? {} : { column: short(name, 80) }),
    ...(key === '' ? {} : { row: short(key, 80) }),
  };
}

/** A plain sum that was right and is not any more would be a number that nobody marked. */
export async function checkSums(
  old: Book,
  next: Book,
  /** Where a cell of the old file stands in the new one. */
  now: (sheet: string, ref: string) => string = (_, ref) => ref,
): Promise<void> {
  const [before, after] = [new SumCheck(old), new SumCheck(next)];
  for (const { name, part } of next.entries) {
    if (part === null) continue;
    const sheet = await next.sheet(name);
    if (sheet === null || sheet.grid.formulas.size === 0) continue;
    await after.check(sheet.grid);
    if (sheet.grid.differs.size === 0) continue;
    const was = await old.sheet(name);
    if (was === null) throw failed(`the sheet "${name}" is gone`);
    await before.check(was.grid);
    const wrong = new Set([...was.grid.differs.keys()].map((cell) => now(name, was.grid.refOf(cell))));
    for (const cell of sheet.grid.differs.keys()) {
      const ref = sheet.grid.refOf(cell);
      if (!wrong.has(ref)) throw failed(`${name}!${ref} would show a sum that is old`);
    }
  }
}
