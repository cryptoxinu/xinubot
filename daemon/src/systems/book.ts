import type { JsonObject, SystemBook } from '@xinu/proto';
import { StepFailed } from './failed.ts';
import type { BookPlan } from './manifest.ts';
import type { StepResult } from './result.ts';

/*
 * The book on paper (rules 26 to 28 and 53). It is a sum over what was kept: the orders, the prices, the splits and the
 * dividends. Amounts are millionths in whole numbers, so the same rows give the same value to the last digit.
 */

const MICRO = 1_000_000;
const ONE = 1_000_000n;
const BPS = 10_000n;
export const PAPER = 'Past and paper results. Not a forecast.';

export interface Order {
  id: string;
  digest: string;
  occurrenceId: string;
  instrument: string;
  side: 'buy' | 'sell';
  quantity: bigint;
  limit: bigint;
  state: 'open' | 'filled' | 'refused';
  refusal?: string;
  fill?: bigint;
  cost?: bigint;
  filledAt?: number;
  createdAt: number;
}
export interface Entry {
  instrument: string;
  kind: 'mark' | 'split' | 'dividend';
  at: number;
  micro: bigint;
  digest: string;
  occurrenceId: string;
  day: string;
}
export interface Ledger {
  orders: readonly Order[];
  entries: readonly Entry[];
}
export const EMPTY: Ledger = { orders: [], entries: [] };

export const micro = (n: number): bigint => BigInt(Math.round(n * MICRO));
export const quantityOf = (text: string): bigint => {
  const [whole = '0', part = ''] = text.split('.');
  return BigInt(whole) * ONE + BigInt(part.padEnd(6, '0'));
};
const times = (a: bigint, b: bigint): bigint => (a * b) / ONE;
/** The costs of a trade, never rounded down. */
const costOf = (value: bigint, bps: number): bigint => (value * BigInt(bps) + BPS - 1n) / BPS;
export const decimals = (v: bigint, places = 2): string => {
  const sign = v < 0n ? '-' : '';
  const unit = 10n ** BigInt(6 - places);
  const n = ((v < 0n ? -v : v) + unit / 2n) / unit;
  const digits = String(n).padStart(places + 1, '0');
  return places === 0 ? sign + digits : `${sign}${digits.slice(0, -places)}.${digits.slice(-places)}`;
};
const exact = (v: bigint): string => decimals(v, 6).replace(/\.?0+$/, '');
const numberOf = (v: bigint): number => Number(v) / MICRO;

export interface Standing {
  cash: bigint;
  held: ReadonlyMap<string, bigint>;
  /** The last good price of each, with the splits since. */
  last: ReadonlyMap<string, { price: bigint; at: number }>;
  jumped: ReadonlySet<string>;
  value: bigint;
  /** The same money held in one instrument from its first price. */
  against: bigint | null;
  /** The open orders as they are after the splits since. */
  open: readonly Order[];
}
const RANK = { split: 0, dividend: 1, mark: 2, fill: 3 } as const;

/** Works the book out anew from its rows. */
export function standing(plan: BookPlan, { orders, entries }: Ledger): Standing {
  let cash = BigInt(plan.startCash) * ONE;
  const held = new Map<string, bigint>();
  const last = new Map<string, { price: bigint; at: number }>();
  const explained = new Set<string>();
  const jumped = new Set<string>();
  const { against } = plan;
  let units: bigint | null = null;
  let beside = 0n;
  const moves = [
    ...entries.map((e) => ({ at: e.at, rank: RANK[e.kind], name: e.instrument, e, o: null })),
    ...orders.flatMap((o) =>
      o.state === 'filled' ? [{ at: o.filledAt ?? 0, rank: RANK.fill, name: o.id, e: null, o }] : [],
    ),
  ].sort((a, b) => a.at - b.at || a.rank - b.rank || (a.name < b.name ? -1 : 1));
  for (const { e, o } of moves) {
    if (o !== null) {
      const value = times(o.quantity, o.fill ?? 0n);
      const has = held.get(o.instrument) ?? 0n;
      cash += (o.side === 'buy' ? -value : value) - (o.cost ?? 0n);
      held.set(o.instrument, o.side === 'buy' ? has + o.quantity : has - o.quantity);
      continue;
    }
    if (e === null) continue;
    const { instrument, micro: n } = e;
    const good = last.get(instrument);
    if (e.kind === 'split') {
      held.set(instrument, times(held.get(instrument) ?? 0n, n));
      if (instrument === against && units !== null) units = times(units, n);
      if (good !== undefined) last.set(instrument, { price: (good.price * ONE) / n, at: good.at });
    } else if (e.kind === 'dividend') {
      cash += times(held.get(instrument) ?? 0n, n);
      if (instrument === against && units !== null) beside += times(units, n);
      explained.add(instrument);
    } else {
      const away = good === undefined ? 0n : n > good.price ? n - good.price : good.price - n;
      if (good !== undefined && away * 10n > good.price * 4n && !explained.has(instrument)) {
        jumped.add(instrument);
        continue;
      }
      jumped.delete(instrument);
      explained.delete(instrument);
      last.set(instrument, { price: n, at: e.at });
      if (instrument === against && units === null) {
        const money = BigInt(plan.startCash) * ONE;
        const spent = (money * BPS) / (BPS + BigInt(plan.costBps));
        units = (spent * ONE) / n;
        beside = money - times(units, n) - costOf(times(units, n), plan.costBps);
      }
    }
  }
  const worth = (name: string, n: bigint): bigint => times(n, last.get(name)?.price ?? 0n);
  return {
    ...{ cash, held, last, jumped },
    value: [...held].reduce((sum, [name, n]) => sum + worth(name, n), cash),
    against: against === undefined || units === null ? null : beside + worth(against, units),
    open: orders.filter((o) => o.state === 'open').map((o) => afterSplits(o, entries)),
  };
}
/** An order that waited over a split is one for the new shares. */
function afterSplits(o: Order, entries: readonly Entry[]): Order {
  return entries
    .filter((e) => e.kind === 'split' && e.instrument === o.instrument && e.at > o.createdAt)
    .reduce((x, e) => ({ ...x, quantity: times(x.quantity, e.micro), limit: (x.limit * ONE) / e.micro }), o);
}

export interface Posted {
  /** What is new, and the orders that have changed. */
  orders: Order[];
  entries: Entry[];
  ledger: Ledger;
  /** What the owner is told beside the result, in words of ours. */
  lines: string[];
}
const REFUSAL: Readonly<Record<string, string>> = {
  not_on_list: 'it is not on the list',
  currency: 'its currency is another',
  size: 'it is for nothing',
  per_order: 'it is larger than one order may be',
  per_day: 'the day has no room for it',
  loss: 'the book has lost as much as it may',
  jumped: 'the price has jumped and nobody knows why',
  not_held: 'there is not so much to sell',
  cash: 'there is not so much cash',
};

/** What a result does to the book. Nothing is written here. */
export function post(
  plan: BookPlan,
  ledger: Ledger,
  r: Pick<StepResult, 'orders' | 'fills' | 'marks' | 'actions'>,
  at: { occurrenceId: string; digest: string; now: number; day: string; dayOf: (ms: number) => string },
): Posted {
  const from = { digest: at.digest, occurrenceId: at.occurrenceId, day: at.day };
  const isKept = (e: Entry): boolean =>
    ledger.entries.some((x) => x.instrument === e.instrument && x.kind === e.kind && x.at === e.at);
  // One that was kept once stands, whatever the source says of that time later.
  const entries = [
    ...(r.actions ?? []).map((a): Entry => ({
      ...{ instrument: a.instrument, kind: a.kind, at: a.at, ...from },
      micro: micro(a.kind === 'split' ? a.ratio : a.amount),
    })),
    ...(r.marks ?? []).map((m): Entry => ({
      ...{ instrument: m.instrument, kind: 'mark', at: m.at, micro: micro(m.price), ...from },
    })),
  ].filter(
    (e, i, all) =>
      !isKept(e) &&
      all.findIndex((x) => x.instrument === e.instrument && x.kind === e.kind && x.at === e.at) === i,
  );
  let now: Ledger = { orders: ledger.orders, entries: [...ledger.entries, ...entries] };
  const changed: Order[] = [];
  const put = (o: Order): void => {
    changed.push(o);
    now = { ...now, orders: [...now.orders.filter((x) => x.id !== o.id), o] };
  };
  const lines: string[] = [];
  for (const f of r.fills ?? []) {
    const s = standing(plan, now);
    const o = s.open.find((x) => x.id === f.order);
    const wrong = (what: string): never => {
      throw new StepFailed(`the fill of ${f.order} does not hold: ${what}`, 'bad_fill');
    };
    if (o === undefined || o.occurrenceId === at.occurrenceId)
      return wrong('no such order was open before this run');
    if (f.at <= o.createdAt) return wrong('its time is before the order');
    const price = micro(f.price);
    const mark = now.entries.find((e) => e.kind === 'mark' && e.instrument === o.instrument && e.at === f.at);
    if (mark?.micro !== price) return wrong('the book has no such price of that time');
    if (o.side === 'buy' ? price > o.limit : price < o.limit) return wrong('the price is outside its limit');
    if (s.jumped.has(o.instrument)) continue;
    const value = times(o.quantity, price);
    const cost = costOf(value, plan.costBps);
    if (o.side === 'buy' ? value + cost > s.cash : o.quantity > (s.held.get(o.instrument) ?? 0n))
      return wrong('the book has not so much');
    put({ ...o, state: 'filled', fill: price, cost, filledAt: f.at });
    lines.push(
      `On paper: ${o.side === 'buy' ? 'bought' : 'sold'} ${exact(o.quantity)} ${o.instrument} at ${exact(price)}.`,
    );
  }
  for (const x of r.orders ?? []) {
    // The same order again, as a step may say it until it is filled.
    if (now.orders.some((o) => o.id === x.id)) continue;
    const s = standing(plan, now);
    const [quantity, limit] = [quantityOf(x.quantity), micro(x.limit)];
    const value = times(quantity, limit);
    const today = now.orders.filter((o) => o.state !== 'refused' && at.dayOf(o.createdAt) === at.day);
    const waiting = (side: Order['side'], of: (o: Order) => bigint): bigint =>
      s.open.filter((o) => o.side === side).reduce((sum, o) => sum + of(o), 0n);
    const held = s.held.get(x.instrument) ?? 0n;
    const promised = waiting('sell', (o) => (o.instrument === x.instrument ? o.quantity : 0n));
    const spent = waiting('buy', (o) => {
      const v = times(o.quantity, o.limit);
      return v + costOf(v, plan.costBps);
    });
    const most = (units: number): bigint => BigInt(units) * ONE;
    const refusal = !plan.instruments.includes(x.instrument)
      ? 'not_on_list'
      : x.currency !== plan.currency
        ? 'currency'
        : quantity === 0n || value === 0n
          ? 'size'
          : value > most(plan.perOrder)
            ? 'per_order'
            : today.reduce((sum, o) => sum + times(o.quantity, o.limit), value) > most(plan.perDay)
              ? 'per_day'
              : s.jumped.has(x.instrument)
                ? 'jumped'
                : x.side === 'sell'
                  ? quantity > held - promised
                    ? 'not_held'
                    : null
                  : s.value <= most(plan.startCash) - most(plan.loss)
                    ? 'loss'
                    : value + costOf(value, plan.costBps) > s.cash - spent
                      ? 'cash'
                      : null;
    put({
      ...{
        id: x.id,
        digest: at.digest,
        occurrenceId: at.occurrenceId,
        instrument: x.instrument,
        side: x.side,
      },
      // The moment at which the daemon took it, whatever the step says.
      ...{ quantity, limit, state: refusal === null ? 'open' : 'refused', createdAt: at.now },
      ...(refusal === null ? {} : { refusal }),
    });
    if (refusal !== null)
      lines.push(`An order on paper for ${x.instrument} was not taken: ${REFUSAL[refusal] ?? refusal}.`);
  }
  const { jumped } = standing(plan, now);
  for (const name of jumped)
    lines.push(
      `${name} is held: its price moved by more than 40 percent, and no split or dividend explains it.`,
    );
  return { orders: [...new Map(changed.map((o) => [o.id, o])).values()], entries, ledger: now, lines };
}

/** The days of the owner on which a version kept a new price. */
export const paperDays = ({ entries }: Pick<Ledger, 'entries'>, digest: string): number =>
  new Set(entries.flatMap((e) => (e.kind === 'mark' && e.digest === digest ? [e.day] : []))).size;

/** The book as a step reads it. */
export function bookForStep(plan: BookPlan, ledger: Ledger): JsonObject {
  const s = standing(plan, ledger);
  return {
    ...{
      currency: plan.currency,
      startCash: plan.startCash,
      cash: numberOf(s.cash),
      value: numberOf(s.value),
    },
    held: [...s.held]
      .filter(([, n]) => n > 0n)
      .map(([instrument, n]) => ({ instrument, quantity: exact(n), jumped: s.jumped.has(instrument) })),
    open: s.open.map((o) => ({
      ...{ id: o.id, instrument: o.instrument, side: o.side, quantity: exact(o.quantity) },
      ...{ limit: numberOf(o.limit), at: o.createdAt },
    })),
    orders: ledger.orders.map((o) => o.id),
    marks: [...s.last].map(([instrument, { price, at }]) => ({ instrument, price: numberOf(price), at })),
  };
}
/** The book as a screen shows it, always beside the same money held in one instrument (rule 53). */
export function bookView(plan: BookPlan, ledger: Ledger, digest: string): SystemBook {
  const s = standing(plan, ledger);
  return {
    ...{ currency: plan.currency, start: decimals(BigInt(plan.startCash) * ONE) },
    ...{ value: decimals(s.value), cash: decimals(s.cash), days: paperDays(ledger, digest), note: PAPER },
    ...(s.against === null || plan.against === undefined
      ? {}
      : {
          against: {
            ...{ instrument: plan.against, value: decimals(s.against) },
            difference: decimals(s.value - s.against),
          },
        }),
    held: [...s.held]
      .filter(([, n]) => n > 0n)
      .map(([instrument, n]) => {
        const price = s.last.get(instrument)?.price;
        return {
          ...{ instrument, quantity: exact(n) },
          ...(price === undefined ? {} : { price: exact(price), value: decimals(times(n, price)) }),
          ...(s.jumped.has(instrument) ? { jumped: true } : {}),
        };
      }),
  };
}
