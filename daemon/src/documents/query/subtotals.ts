import { short } from '../answer.ts';
import type { Beside } from '../fits.ts';
import { type Table, rowText } from '../tables.ts';
import { listed, plural } from '../telling.ts';

/** An answer over more rows is no list that somebody reads row by row. */
const MOST_LISTED = 2_000;
/** So many rows are told one by one. More of them say little, since some fit by chance. */
const MOST = 4;

/** The name of a row and its place: `"Food" (A3:B3)`. */
function calledIn(t: Table, at: number): string {
  const name = t.nameOf(at);
  return name === null
    ? `The row ${rowText(t, at)}`
    : `${JSON.stringify(short(name, 60))} (${rowText(t, at)})`;
}
const placesOf = (t: Table, parts: readonly number[]): string => {
  const [first = 0, last = 0] = [parts[0], parts.at(-1)];
  return `${rowText(t, first)} ${parts.length === 2 ? 'and' : 'to'} ${rowText(t, last)}`;
};

/**
 * Notes on rows of an answer that may hold others of it, though nothing shows it: one that equals the rows beside it,
 * and one with the name of a whole. The arithmetic is right as it stands, so the answer stays exact; whoever reads the
 * names can tell. `without`: what the answer is without some rows, null when it is the same.
 */
export function mayHoldOthers(o: {
  table: Table;
  /** The rows behind each figure. */
  groups: readonly (readonly number[])[];
  /** The columns that are put together. Undefined when rows are only counted. */
  columns: readonly number[] | undefined;
  /** Rows of which the answer speaks already. */
  told: ReadonlySet<number>;
  without: (rows: readonly number[]) => string | null;
}): string[] {
  const { table: t, told, without } = o;
  const all = new Set(t.wide());
  // One that stands among others: whoever asks for the world alone knows what it is.
  const wide =
    all.size === 0
      ? []
      : o.groups
          .filter((g) => g.some((at) => !all.has(at)))
          .flatMap((g) => g.filter((at) => all.has(at) && !told.has(at)));
  const isWide = new Set(wide);
  const isList = o.groups.reduce((n, g) => n + g.length, 0) <= MOST_LISTED;
  const beside = [...(isList ? t.beside(o.groups, o.columns) : [])]
    .filter(([at]) => !told.has(at) && !isWide.has(at))
    .sort(([a], [b]) => a - b);
  return [
    ...wideOnes(
      t,
      [...isWide].sort((a, b) => a - b),
      without,
    ),
    ...sumsBeside(t, beside, without),
  ];
}

function wideOnes(
  t: Table,
  wide: readonly number[],
  without: (rows: readonly number[]) => string | null,
): string[] {
  const [first] = wide;
  const said = first === undefined ? null : without(wide);
  if (first === undefined || said === null) return [];
  const isOne = wide.length === 1;
  const who = isOne
    ? `${calledIn(t, first)} was`
    : `${plural(wide.length, 'row')} named as a whole, the first ${calledIn(t, first)}, were`;
  return [
    `${who} counted like the others. By the name ${isOne ? 'it' : 'they'} may hold them, and so may a region its countries. Without ${isOne ? 'it' : 'them'}, ${said}.`,
  ];
}

function sumsBeside(
  t: Table,
  all: readonly (readonly [at: number, b: Beside])[],
  without: (rows: readonly number[]) => string | null,
): string[] {
  const rows = all.map(([at]) => at);
  if (rows.length > MOST) {
    const said = without(rows);
    return said === null
      ? []
      : [
          `${rows.length} rows each equal some rows beside them, perhaps by chance: ${listed(
            rows.map((at) => calledIn(t, at)),
            MOST,
          )}. Without them all, ${said}.`,
        ];
  }
  const lines = all.flatMap(([at, { parts, isAbove, isEqual }]) => {
    const said = without([at]);
    return said === null
      ? []
      : [
          `${calledIn(t, at)} equals the ${parts.length} rows ${isAbove ? 'above' : 'below'} it, ${placesOf(t, parts)}${isEqual ? '' : ', as far as they are rounded'}. Without it, ${said}.`,
        ];
  });
  // One that is a part of another says that only one of them can be a sum.
  const isApart = all.every(([, { parts }]) => !parts.some((p) => rows.includes(p)));
  if (lines.length < 2 || !isApart) return lines;
  const said = without(rows);
  return said === null ? lines : [...lines, `Without ${lines.length === 2 ? 'both' : 'them all'}, ${said}.`];
}
