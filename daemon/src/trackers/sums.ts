import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Keeper } from './keeper.ts';
import { type OneSumAsked, oneSumOf } from './one-sum.ts';
import { type Values, isEmpty } from './types.ts';
import { amountText } from './values.ts';

const MOST_AMOUNTS = 10;

interface Sum {
  all: bigint;
  below: bigint;
  above: bigint;
  rows: number;
}
type Money = { minor: number; currency: string };

/** Which fields are added up. `keeper`: of a tracker that a part keeps, and it knows which rows count twice. */
export interface Adding {
  fields: readonly string[];
  keeper: Keeper | null;
  /** The owner wants one sum over all currencies. */
  one?: OneSumAsked;
}
/**
 * The sums of a tracker, over every row that was asked for and not over one page. Code makes them, so that no payment counts
 * twice because a bot did not look at its mark: what the keeper doubts is in no sum, and the answer says how many rows that
 * were. Two currencies are never one sum, except where the owner has asked for one: that stands beside them with its rates.
 */
export function sumsOf(r: Reader, { fields, keeper, one }: Adding, rows: readonly Values[]): JsonObject {
  if (fields.length === 0) return {};
  const isDoubted = (x: Values): boolean => keeper !== null && keeper.doubt(x) !== null;
  const counted = rows.filter((x) => !isDoubted(x));
  const doubted = rows.filter(isDoubted);
  const each = fields.map((field) => ({ field, by: addedUp(counted, field) }));
  const sums = each.flatMap(({ field, by }) =>
    [...by].map(([currency, s]) => ({
      ...{ field, sum: amountText(s.all, currency), rows: s.rows },
      // What was paid and what was got, or what is owed and what is there.
      ...(s.below === 0n || s.above === 0n
        ? {}
        : { belowZero: amountText(s.below, currency), aboveZero: amountText(s.above, currency) }),
    })),
  );
  const perCurrency = each.map(({ field, by }) => ({
    field,
    all: new Map([...by].map(([currency, s]) => [currency, s.all])),
  }));
  const old = counted.flatMap((x) => keeper?.age(r, x) ?? []);
  const empty = counted.filter((x) => fields.every((f) => isEmpty(x[f]))).length;
  return {
    sums,
    ...(one === undefined ? {} : oneSumOf(perCurrency, one)),
    ...(doubted.length === 0 ? {} : { leftOut: leftOut(doubted, fields) }),
    ...(old.length === 0 ? {} : { oldInSums: { rows: old.length, first: old[0] ?? '' } }),
    ...(empty === 0 ? {} : { noAmount: empty }),
  };
}

function addedUp(rows: readonly Values[], field: string): Map<string, Sum> {
  const by = new Map<string, Sum>();
  for (const x of rows) {
    const v = x[field];
    if (isEmpty(v)) continue;
    const { minor, currency } = v as Money;
    const s = by.get(currency) ?? { all: 0n, below: 0n, above: 0n, rows: 0 };
    const n = BigInt(minor);
    by.set(currency, {
      ...{ all: s.all + n, rows: s.rows + 1 },
      ...{ below: s.below + (n < 0n ? n : 0n), above: s.above + (n > 0n ? n : 0n) },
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
