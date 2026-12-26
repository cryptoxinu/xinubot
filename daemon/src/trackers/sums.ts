import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Keeper } from './keeper.ts';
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

/**
 * The sums of a tracker that a part keeps, over every row that was asked for and not over one page. Code makes them, so
 * that no payment counts twice because a bot did not look at its mark: what the keeper doubts is in no sum, and the answer
 * says how many rows that were. Two currencies are never one sum.
 */
export function sumsOf(r: Reader, keeper: Keeper, slug: string, rows: readonly Values[]): JsonObject {
  const counted = rows.filter((x) => keeper.doubt(x) === null);
  const doubted = rows.filter((x) => keeper.doubt(x) !== null);
  const fields = keeper.adds(slug);
  const sums = fields.flatMap((field) =>
    [...addedUp(counted, field)].map(([currency, s]) => ({
      ...{ field, sum: amountText(s.all, currency), rows: s.rows },
      // What was paid and what was got, or what is owed and what is there.
      ...(s.below === 0n || s.above === 0n
        ? {}
        : { belowZero: amountText(s.below, currency), aboveZero: amountText(s.above, currency) }),
    })),
  );
  if (fields.length === 0) return {};
  const old = counted.flatMap((x) => keeper.age(r, x) ?? []);
  const empty = counted.filter((x) => fields.every((f) => isEmpty(x[f]))).length;
  return {
    sums,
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
