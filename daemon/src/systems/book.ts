import type { JsonObject, SystemBook } from '@xinu/proto';
import { StepFailed } from './failed.ts';
import type { BookPlan } from './manifest.ts';
import type { StepResult } from './result.ts';

/*
 * The book on paper (rules 26 to 28 and 53). It is a sum over what was kept: the orders, the prices, the splits and the
 * dividends. Amounts are millionths in whole numbers, so the same rows give the same value to the last digit.
 */

const MICRO = 1_000_000;
export const ONE = 1_000_000n;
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
  /** Of a split: `micro` new shares for so many old ones, both whole numbers, so nothing of it is rounded. */
  per?: bigint;
  digest: string;
  occurrenceId: string;
  day: string;
}
export interface Ledger {
  orders: readonly Order[];
  /** In the order in which they were kept. */
  entries: readonly Entry[];
  /** The plan of each version that has kept something, so that a row is reckoned with the plan of its time. */
  plans: ReadonlyMap<string, BookPlan>;
}
export const EMPTY: Ledger = { orders: [], entries: [], plans: new Map() };
/**
 * Names the book that a plan goes on with. The money that it began with and its currency never change under a book: with
 * others a new one begins, and the old one stays as it was.
 */
export const bookOf = ({ currency, startCash }: Pick<BookPlan, 'currency' | 'startCash'>): string =>
  `${currency} ${startCash}`;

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
  against: { instrument: string; value: bigint } | null;
  /** The open orders as they are after the splits since. */
  open: readonly Order[];
  /** Somewhere on its way it held less than nothing, or had less than no money. */
  isOver: boolean;
}
const RANK = { split: 0, dividend: 1, mark: 2, sell: 3, buy: 4 } as const;
const splitBy = (v: bigint, { micro: to, per = ONE }: Entry): bigint => (v * to) / per;
/** More than 40 percent away. */
const isFar = (n: bigint, from: bigint): boolean => (n > from ? n - from : from - n) * 10n > from * 4n;

/** With what the book was compared, and from when on: a later version changes nothing of the time before it. */
function comparedWith({ entries, plans }: Ledger, plan: BookPlan) {
  const all: { from: number; name: string | undefined; costBps: number }[] = [];
  let newest = -Infinity;
  for (const e of entries) {
    const { against: name, costBps } = plans.get(e.digest) ?? plan;
    const now = all.at(-1);
    if (now?.name !== name || now?.costBps !== costBps) all.push({ from: newest, name, costBps });
    newest = Math.max(newest, e.at);
  }
  return (at: number) => all.findLast((x) => x.from < at);
}

/** Works the book out anew from its rows, day after day. `until`: as it stood at that moment. */
export function standing(plan: BookPlan, ledger: Ledger, until = Infinity): Standing {
  const { orders, entries } = ledger;
  const start = BigInt(plan.startCash) * ONE;
  let cash = start;
  let isOver = false;
  const held = new Map<string, bigint>();
  const last = new Map<string, { price: bigint; at: number }>();
  /** The dividends since the last good price. */
  const paid = new Map<string, bigint>();
  const jumped = new Set<string>();
  const comparison = comparedWith(ledger, plan);
  let beside = null as { name: string; units: bigint; cash: bigint } | null;
  const worth = (name: string, n: bigint): bigint => times(n, last.get(name)?.price ?? 0n);
  const moves = [
    ...entries.map((e) => ({ at: e.at, rank: RANK[e.kind], name: e.instrument, e, o: null })),
    ...orders.flatMap((o) =>
      o.state === 'filled' ? [{ at: o.filledAt ?? 0, rank: RANK[o.side], name: o.id, e: null, o }] : [],
    ),
  ]
    .filter((x) => x.at <= until)
    .sort((a, b) => a.at - b.at || a.rank - b.rank || (a.name < b.name ? -1 : 1));
  for (const { e, o } of moves) {
    if (o !== null) {
      const value = times(o.quantity, o.fill ?? 0n);
      const has = held.get(o.instrument) ?? 0n;
      const left = o.side === 'buy' ? has + o.quantity : has - o.quantity;
      cash += (o.side === 'buy' ? -value : value) - (o.cost ?? 0n);
      held.set(o.instrument, left);
      isOver ||= cash < 0n || left < 0n;
      continue;
    }
    if (e === null) continue;
    const { instrument, micro: n } = e;
    const good = last.get(instrument);
    if (e.kind === 'split') {
      held.set(instrument, splitBy(held.get(instrument) ?? 0n, e));
      if (beside?.name === instrument) beside = { ...beside, units: splitBy(beside.units, e) };
      // A price, and what was paid for one share, go the other way.
      const back = { ...e, micro: e.per ?? ONE, per: n };
      if (good !== undefined) last.set(instrument, { price: splitBy(good.price, back), at: good.at });
      paid.set(instrument, splitBy(paid.get(instrument) ?? 0n, back));
    } else if (e.kind === 'dividend') {
      cash += times(held.get(instrument) ?? 0n, n);
      if (beside?.name === instrument) beside = { ...beside, cash: beside.cash + times(beside.units, n) };
      paid.set(instrument, (paid.get(instrument) ?? 0n) + n);
    } else {
      // A dividend explains the first price since, and that one only when it fell by about as much as was paid.
      const without = good === undefined ? 0n : good.price - (paid.get(instrument) ?? 0n);
      if (good !== undefined && isFar(n, good.price) && (without <= 0n || isFar(n, without))) {
        jumped.add(instrument);
        continue;
      }
      jumped.delete(instrument);
      paid.delete(instrument);
      last.set(instrument, { price: n, at: e.at });
      const now = comparison(e.at);
      if (now?.name === instrument && beside?.name !== instrument) {
        // What it was compared with until now is sold at its last price, with the same cost as any other trade.
        const had: bigint = beside === null ? 0n : worth(beside.name, beside.units);
        const money: bigint = beside === null ? start : beside.cash + had - costOf(had, now.costBps);
        const units = (((money * BPS) / (BPS + BigInt(now.costBps))) * ONE) / n;
        const value = times(units, n);
        beside = { name: instrument, units, cash: money - value - costOf(value, now.costBps) };
      }
    }
  }
  return {
    ...{ cash, held, last, jumped, isOver },
    value: [...held].reduce((sum, [name, n]) => sum + worth(name, n), cash),
    against:
      beside === null
        ? null
        : { instrument: beside.name, value: beside.cash + worth(beside.name, beside.units) },
    open: orders.filter((o) => o.state === 'open').map((o) => afterSplits(o, entries, until)),
  };
}
/** An order that waited over a split is one for the new shares. */
function afterSplits(o: Order, entries: readonly Entry[], until: number): Order {
  return entries
    .filter((e) => e.kind === 'split' && e.instrument === o.instrument && e.at > o.createdAt && e.at <= until)
    .sort((a, b) => a.at - b.at)
    .reduce(
      (x, e) => ({
        ...x,
        quantity: splitBy(x.quantity, e),
        limit: splitBy(x.limit, { ...e, micro: e.per ?? ONE, per: e.micro }),
      }),
      o,
    );
}

export interface Posted {
  /** What is new, and the orders that have changed. */
  orders: Order[];
  entries: Entry[];
  ledger: Ledger;
  /** What the owner is told beside the result, in words of ours. */
  lines: string[];
}
const WHAT: Readonly<Record<Entry['kind'], string>> = {
  ...{ mark: 'A price', split: 'A split', dividend: 'A dividend' },
};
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
  const given = [
    ...(r.actions ?? []).map((a): Entry => ({
      ...{ instrument: a.instrument, kind: a.kind, at: a.at, ...from },
      ...(a.kind === 'split' ? { micro: BigInt(a.gives), per: BigInt(a.for) } : { micro: micro(a.amount) }),
    })),
    ...(r.marks ?? []).map((m): Entry => ({
      ...{ instrument: m.instrument, kind: 'mark', at: m.at, micro: micro(m.price), ...from },
    })),
  ].filter(
    (e, i, all) =>
      !isKept(e) &&
      all.findIndex((x) => x.instrument === e.instrument && x.kind === e.kind && x.at === e.at) === i,
  );
  const plans = new Map([...ledger.plans, [at.digest, plan]]);
  const was = standing(plan, { ...ledger, plans });
  // What an earlier run has settled stays settled: nobody trades, or is paid, with the news of a day that is over. A price
  // that jumped has settled nothing, so the split that explains it may still come.
  const isLate = (e: Entry): boolean => e.at <= (was.last.get(e.instrument)?.at ?? -Infinity);
  const entries = given.filter((e) => !isLate(e));
  let now: Ledger = { orders: ledger.orders, entries: [...ledger.entries, ...entries], plans };
  const changed: Order[] = [];
  const put = (o: Order): void => {
    changed.push(o);
    now = { ...now, orders: [...now.orders.filter((x) => x.id !== o.id), o] };
  };
  const lines = given
    .filter(isLate)
    .map(
      (e) =>
        `${WHAT[e.kind]} of ${e.instrument} of ${at.dayOf(e.at)} was not kept: an earlier run has already settled that time.`,
    );
  const sideOf = (id: string): number => RANK[now.orders.find((o) => o.id === id)?.side ?? 'buy'];
  const fills = [...(r.fills ?? [])].sort((a, b) => a.at - b.at || sideOf(a.order) - sideOf(b.order));
  for (const f of fills) {
    // As it all stood at that moment: a split of a later day has touched neither the order nor what is held.
    const s = standing(plan, now, f.at);
    const o = s.open.find((x) => x.id === f.order);
    const wrong = (what: string): never => {
      throw new StepFailed(`the fill of ${f.order} does not hold: ${what}`, 'bad_fill');
    };
    if (o === undefined || o.occurrenceId === at.occurrenceId)
      return wrong('no such order was open before this run');
    if (f.at <= o.createdAt) return wrong('its time is before the order');
    // Whoever knows the prices of the days since would pick the best of them.
    if (ledger.entries.some((e) => e.kind === 'mark' && e.instrument === o.instrument && e.at >= f.at))
      return wrong(
        'an earlier run knew that price already. An order is filled by the run that brings the price',
      );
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
    // What was bought or sold later already counts too.
    if (!was.isOver && standing(plan, now).isOver) return wrong('the book has not so much');
    lines.push(
      `With play money: ${o.side === 'buy' ? 'bought' : 'sold'} ${exact(o.quantity)} ${o.instrument} at ${exact(price)}.`,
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
      lines.push(
        `An order with play money for ${x.instrument} was not taken: ${REFUSAL[refusal] ?? refusal}.`,
      );
  }
  const { jumped, isOver } = standing(plan, now);
  if (isOver && !was.isOver) throw new StepFailed('the book would hold less than nothing', 'bad_fill');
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
            ...{ instrument: s.against.instrument, value: decimals(s.against.value) },
            difference: decimals(s.value - s.against.value),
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
