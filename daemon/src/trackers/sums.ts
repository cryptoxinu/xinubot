import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Keeper } from './keeper.ts';
import { type OneSumAsked, oneSumOf } from './one-sum.ts';
import { type RowOf, type Values, isEmpty } from './types.ts';
import { amountText } from './values.ts';

const MOST_AMOUNTS = 10;

interface Sum {
  all: bigint;
  below: bigint;
  above: bigint;
  rows: number;
  /** The amounts of those that may be there twice. */
  twice: bigint[];
}
type Money = { minor: number; currency: string };

/** What says how the rows of one tracker are added up. */
export interface Adding {
  /** The part that keeps the tracker, or null for one that a bot or the owner made. */
  keeper: Pick<Keeper, 'doubt' | 'age'> | null;
  /** The fields of money. Each has sums of its own. */
  fields: readonly string[];
  /** Rows that may be there twice. They count, and the sum says so. */
  mayBeDouble: ReadonlySet<string>;
  /** The owner asked for one sum in a particular currency. */
  one?: OneSumAsked;
}
const HOW =
  'Code made these sums over every row that fits, and not only this page. Give them as they stand, with what they include and how many rows have no amount, and never add up yourself';

/**
 * The sums of a tracker, over every row that was asked for and not over one page. Code makes them, so that no payment
 * counts twice because a bot did not look at its mark: what a keeper doubts is in no sum, and the answer says how many rows
 * that were. Where nobody keeps the tracker a doubtful row stays in the sum, which names it. A single sum, when asked for,
 * uses the same rows and stands beside the sums per currency. A row without an amount is counted by itself.
 */
export function sumsOf(r: Reader, rows: readonly Pick<RowOf, 'id' | 'data'>[], a: Adding): JsonObject {
  const { keeper, fields, mayBeDouble, one } = a;
  if (fields.length === 0) return {};
  const isDoubted = (x: Values): boolean => keeper !== null && keeper.doubt(x) !== null;
  const counted = rows.filter((x) => !isDoubted(x.data));
  const doubted = rows.flatMap((x) => (isDoubted(x.data) ? [x.data] : []));
  const each = fields.map((field) => ({ field, by: addedUp(counted, field, mayBeDouble) }));
  const sums = each.flatMap(({ field, by }) => {
    const noAmount = counted.filter((x) => isEmpty(x.data[field])).length;
    return [...by].map(([currency, s]) => ({
      ...{ field, sum: amountText(s.all, currency), rows: s.rows },
      // What was paid and what was got, or what is owed and what is there.
      ...(s.below === 0n || s.above === 0n
        ? {}
        : { belowZero: amountText(s.below, currency), aboveZero: amountText(s.above, currency) }),
      ...(s.twice.length === 0
        ? {}
        : {
            includes: `including ${s.twice.length} that may be a double: ${s.twice
              .slice(0, MOST_AMOUNTS)
              .map((n) => amountText(n, currency))
              .join(', ')}`,
          }),
      ...(keeper !== null || noAmount === 0 ? {} : { rowsWithoutAmount: noAmount }),
    }));
  });
  const old = counted.flatMap((x) => keeper?.age(r, x.data) ?? []);
  const empty = counted.filter((x) => fields.every((f) => isEmpty(x.data[f]))).length;
  const perCurrency = () =>
    each.map(({ field, by }) => ({
      field,
      all: new Map([...by].map(([currency, s]) => [currency, s.all])),
    }));
  return {
    sums,
    ...(one === undefined ? {} : oneSumOf(perCurrency(), one)),
    ...(keeper === null ? { howSummed: HOW } : {}),
    ...(doubted.length === 0 ? {} : { leftOut: leftOut(doubted, fields) }),
    ...(old.length === 0 ? {} : { oldInSums: { rows: old.length, first: old[0] ?? '' } }),
    ...(empty === 0 ? {} : { noAmount: empty }),
  };
}

function addedUp(
  rows: readonly Pick<RowOf, 'id' | 'data'>[],
  field: string,
  mayBeDouble: ReadonlySet<string>,
): Map<string, Sum> {
  const by = new Map<string, Sum>();
  for (const { id, data } of rows) {
    const v = data[field];
    if (isEmpty(v)) continue;
    const { minor, currency } = v as Money;
    const s = by.get(currency) ?? { all: 0n, below: 0n, above: 0n, rows: 0, twice: [] };
    const n = BigInt(minor);
    by.set(currency, {
      ...{ all: s.all + n, rows: s.rows + 1 },
      ...{ below: s.below + (n < 0n ? n : 0n), above: s.above + (n > 0n ? n : 0n) },
      twice: mayBeDouble.has(id) ? [...s.twice, n] : s.twice,
    });
  }
  return by;
}

const leftOut = (rows: readonly Values[], fields: readonly string[]): JsonObject => {
  const amounts = rows.flatMap((x) =>
    fields.flatMap((f) => {
      const v = x[f];
      return isEmpty(v) ? [] : [amountText(BigInt((v as Money).minor), (v as Money).currency)];
    }),
  );
  return {
    ...{ rows: rows.length, amounts: amounts.slice(0, MOST_AMOUNTS) },
    why: 'Each may be a payment that another row has already, and the owner is asked which. They are in no sum. Say how many were left out, and why',
  };
};
