import { type Decimal, ZERO, add, compare, format } from '../../documents/decimal.ts';
import type { ListRow } from '../../trackers/fill.ts';
import { type Values, isEmpty, textOf } from '../../trackers/types.ts';
import { folded, sameKey, shown } from '../../trackers/values.ts';
import type { Amount, Figure } from './cells.ts';
import { fails } from './checks.ts';
import { Sum } from './sums.ts';

/** One line of an export that says how much of something is held. */
export interface HeldLine {
  line: number;
  account: string;
  instrument: string;
  quantity: Decimal;
  cost: Amount | null;
  emptied: number;
  /** What all of it is worth. */
  worth: Figure | null;
  /** The day on which it was bought. Null: the line has none. */
  bought: string | null;
  /** The broker's own name of the lot, or nothing. */
  lot: string;
  as_of: string;
}
/** What is held of one thing in one account: the row for all of it, and one for each lot. */
export interface Held {
  row: ListRow;
  lots: ListRow[];
}
export interface HeldLines {
  held: Held[];
  /** Lines whose worth another line has counted already. */
  uncounted: ReadonlySet<HeldLine>;
  /** Two lines that say the same and no more. Only a total that the file states can tell that both of them count. */
  alike: [HeldLine, HeldLine] | null;
}

const nameOf = (x: HeldLine): string => JSON.stringify([folded(x.account), folded(x.instrument)]);
const sumOf = (lines: readonly HeldLine[]): Decimal => lines.reduce((n, x) => add(n, x.quantity), ZERO);
const isTold = (x: HeldLine): boolean => x.bought !== null || x.lot !== '';

/** Whether the worth of the lots is that of the line for all of them. Null: somebody does not say it. */
function isWorthSame(sum: HeldLine, lots: readonly HeldLine[]): boolean | null {
  const worths = lots.flatMap((x) => x.worth ?? []);
  if (sum.worth === null || worths.length < lots.length) return null;
  const all = new Sum(true);
  for (const w of worths) all.add(w);
  return all.isRight(sum.worth);
}

/**
 * Many brokers write a line for all of it and one for each lot, others the lots alone. The line for all of it is the one
 * without a day of its own, or else the one that the others add up to.
 */
function partsOf(all: readonly HeldLine[]): { sum: HeldLine | null; lots: readonly HeldLine[] } {
  const others = (x: HeldLine): HeldLine[] => all.filter((y) => y !== x);
  const isAll = (x: HeldLine): boolean => compare(x.quantity, sumOf(others(x))) === 0;
  const plain = all.filter((x) => !isTold(x));
  const hasTold = plain.length < all.length;
  const [only] = plain;
  if (all.length > 1 && hasTold && plain.length === 1 && only !== undefined) {
    const lots = others(only);
    if (!isAll(only))
      fails(
        'lots',
        `line ${only.line} says ${format(only.quantity)} of ${only.instrument}, and its lots add up to ${format(sumOf(lots))}`,
      );
    if (isWorthSame(only, lots) === false)
      fails('lots', `what ${only.instrument} is worth in line ${only.line} is not the sum of its lots`);
    return { sum: only, lots };
  }
  const sum = all.length > 2 ? plain.find(isAll) : undefined;
  if (sum === undefined) return { sum: null, lots: all };
  const isSame = isWorthSame(sum, others(sum));
  if (isSame === null && !hasTold)
    fails(
      'lots',
      `line ${sum.line} is as much of ${sum.instrument} as its other lines together, and nothing says whether it is their sum or one more lot`,
    );
  return isSame === false ? { sum: null, lots: all } : { sum, lots: others(sum) };
}

const isAlike = (a: HeldLine, b: HeldLine): boolean =>
  !isTold(a) &&
  !isTold(b) &&
  compare(a.quantity, b.quantity) === 0 &&
  shown(a.cost === null ? null : { ...a.cost }) === shown(b.cost === null ? null : { ...b.cost });

/** The name of a lot, which stays the same when a part of it is sold: the broker's, or its day and its price. */
function namesOf(lots: readonly HeldLine[]): string[] {
  const times = new Map<string, number>();
  return lots.map((x) => {
    const at = x.cost === null ? [] : [`at ${shown({ ...x.cost })}`];
    const own = x.lot !== '' ? x.lot : [...(x.bought === null ? [] : [x.bought]), ...at].join(' ') || 'lot';
    const n = (times.get(own) ?? 0) + 1;
    times.set(own, n);
    return n === 1 ? own : `${own} (${n})`;
  });
}

function heldOf(all: readonly HeldLine[]): Held & { sum: HeldLine | null; from: readonly HeldLine[] } {
  const { sum, lots } = partsOf(all);
  const first = sum ?? lots[0];
  if (first === undefined) return fails('empty', 'the file holds no line that can be a row');
  const { account, instrument } = first;
  const as_of =
    all
      .map((x) => x.as_of)
      .sort()
      .at(-1) ?? first.as_of;
  const costs = new Set(lots.map((x) => JSON.stringify(x.cost)));
  // Lots at several prices have no price together that anybody has said.
  const cost = sum?.cost ?? (costs.size === 1 ? first.cost : null);
  const isSplit = lots.length > 1;
  const row: ListRow = {
    ...{ line: first.line, key: { account, instrument } },
    values: {
      quantity: Number(format(sum?.quantity ?? sumOf(lots))),
      ...(cost !== null ? { cost: { ...cost } } : isSplit ? { cost: null } : {}),
      as_of,
    },
    emptied: isSplit ? 0 : first.emptied,
  };
  if (!isSplit && !lots.some(isTold)) return { row, lots: [], sum, from: lots };
  const names = namesOf(lots);
  return {
    ...{ row, sum, from: lots },
    lots: lots.map((x, i) => ({
      ...{ line: x.line, key: { account, instrument, lot: names[i] ?? '' } },
      values: {
        quantity: Number(format(x.quantity)),
        ...(x.cost === null ? {} : { cost: { ...x.cost } }),
        ...(x.bought === null ? {} : { bought: x.bought }),
        as_of: x.as_of,
      },
      emptied: x.emptied,
    })),
  };
}

export function heldIn(lines: readonly HeldLine[]): HeldLines {
  const groups = new Map<string, HeldLine[]>();
  for (const x of lines) groups.set(nameOf(x), [...(groups.get(nameOf(x)) ?? []), x]);
  const held: Held[] = [];
  const uncounted = new Set<HeldLine>();
  let alike: HeldLines['alike'] = null;
  for (const all of groups.values()) {
    const { row, lots, sum, from } = heldOf(all);
    held.push({ row, lots });
    if (sum?.worth != null) for (const x of from) uncounted.add(x);
    const pair = from.flatMap((a, i) =>
      from.slice(i + 1).flatMap((b) => (isAlike(a, b) ? [[a, b] as const] : [])),
    )[0];
    if (sum === null && pair !== undefined) alike ??= [pair[0], pair[1]];
  }
  return { held, uncounted, alike };
}

/**
 * The lots as they are now, and the keys of those that the file does not have any more: what was sold. Nothing for a thing
 * of which something newer is known.
 */
export function lotsNow(
  held: readonly Held[],
  there: { holdings: readonly Values[]; lots: readonly Values[] },
): { rows: ListRow[]; gone: Values[] } {
  const rows: ListRow[] = [];
  const gone: Values[] = [];
  for (const { row, lots } of held) {
    const isOf = (x: Values): boolean =>
      sameKey(x['account'], row.key['account']) && sameKey(x['instrument'], row.key['instrument']);
    const day = textOf(row.values['as_of']);
    // The owner may have spoken of it without its account.
    const isMeant = (x: Values): boolean =>
      isOf(x) || (isEmpty(x['account']) && sameKey(x['instrument'], row.key['instrument']));
    if ([...there.holdings, ...there.lots].some((x) => isMeant(x) && textOf(x['as_of']) > day)) continue;
    rows.push(...lots);
    for (const x of there.lots)
      if (isOf(x) && !lots.some((l) => sameKey(l.key['lot'], x['lot'])))
        gone.push({
          account: x['account'] ?? null,
          instrument: x['instrument'] ?? null,
          lot: x['lot'] ?? null,
        });
  }
  return { rows, gone };
}
