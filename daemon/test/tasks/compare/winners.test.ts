import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Row, costOf, pickText } from '../../../src/tasks/compare/compare.ts';
import type { Offer } from '../../../src/tasks/compare/offer.ts';
import { randomFrom } from '../../support/temp-store.ts';
import { compared, site, taskWith } from './rows.ts';

// Whatever places offer, in money, in points or in both, no row is called the best that can cost more than another one.

const SITES = [site('Farefinch'), site('Larkwing')];
const UNITS = ['points', 'miles'] as const;
const CURRENCIES = ['EUR', 'USD'] as const;
type Random = (below: number) => number;
const oneOf = <T>(random: Random, all: readonly T[]): T => all[random(all.length)] ?? assert.fail();

let n = 0;
/** Few different figures, so that rows are often alike in one part and differ in the other. */
function offerFrom(random: Random): Offer {
  const id = `ofr_${String((n += 1)).padStart(26, '0')}`;
  const base = {
    ...{ id, runId: 'run_1', source: oneOf(random, SITES).id, account: null, seenAt: 1, freshUntil: 2 },
    kind: oneOf(random, ['Flights', 'Cars']),
  };
  const currency = oneOf(random, CURRENCIES);
  if (random(3) === 0) {
    const amount = String(oneOf(random, [100, 101, 240]));
    const taxes = oneOf(random, ['in', 'before', 'unknown'] as const);
    return { ...base, fields: { total: `${amount} ${currency}` }, total: { amount, currency, taxes } };
  }
  const points = oneOf(random, [10_000, 11_000, 12_000]);
  const said = { points: `${points} ${oneOf(random, UNITS)}` };
  const amount = String(oneOf(random, [10, 11, 300]));
  switch (random(3)) {
    case 0:
      return { ...base, points, fields: said };
    case 1:
      return { ...base, points, fields: { ...said, cash: 'CA$300' } };
    default:
      return {
        ...base,
        points,
        fields: { ...said, cash: `${amount} ${currency}` },
        cash: { amount, currency },
      };
  }
}
const unitOf = (o: Offer): string => String(o.fields['points']).split(' ')[1] ?? '';

/** One way in which the world can be: what a point of each programme, a dollar and a sum that nobody can read are worth. */
interface World {
  point: (o: Offer) => number;
  dollar: number;
  open: (o: Offer) => number;
}
function worldFrom(random: Random): World {
  const kept = new Map<string, number>();
  const of = (key: string, all: readonly number[]): number => {
    if (!kept.has(key)) kept.set(key, oneOf(random, all));
    return kept.get(key) ?? 0;
  };
  return {
    point: (o) => of(`${o.source} ${unitOf(o)}`, [0, 0.0001, 0.01, 1, 1000]),
    dollar: oneOf(random, [0.001, 0.9, 1000]),
    open: (o) => of(o.id, [0, 1, 1_000_000]),
  };
}
const costIn = (w: World, o: Offer): number =>
  (o.points ?? 0) * w.point(o) +
  (o.cash === undefined ? (o.fields['cash'] === undefined ? 0 : w.open(o)) : 0) +
  [o.cash, o.total].reduce(
    (sum, m) => sum + (m === undefined ? 0 : Number(m.amount) * (m.currency === 'USD' ? w.dollar : 1)),
    0,
  );
/** In no world does it cost more than one of the others. */
const isNeverDearer = (worlds: readonly World[], x: Offer, all: readonly Offer[]): boolean =>
  worlds.every((w) => all.every((y) => costIn(w, x) <= costIn(w, y) + 1e-9));

test('no-wrong-winner: over 3,000 comparisons a pick costs no more than any other row of its group, in every world', () => {
  const random = randomFrom(20_270_301);
  const seen = { picked: 0, open: 0 };
  for (let round = 0; round < 3_000; round++) {
    const offers = Array.from({ length: 1 + random(7) }, () => offerFrom(random));
    const c = compared(taskWith(SITES), offers);
    const ids = c.groups.flatMap((g) => g.rows.map((r) => r.offer.id));
    assert.deepEqual(ids.toSorted(), offers.map((o) => o.id).toSorted(), 'each row stands in one group');
    const worlds = Array.from({ length: 60 }, () => worldFrom(random));
    const lines = pickText(c).split('\n');
    for (const [i, g] of c.groups.entries()) {
      const all = g.rows.map((r) => r.offer);
      const told = `${round}: ${JSON.stringify(all.map((o) => [o.source, o.fields]))}`;
      assert.equal(new Set(all.map((o) => o.kind)).size, 1, told);
      const inPoints = all.filter((o) => o.points !== undefined);
      // Nobody has said what points are worth, so none is held against money.
      assert.ok(inPoints.length === 0 || inPoints.length === all.length, told);
      const [first] = g.rows;
      if (first === undefined) assert.fail(told);
      if (g.pick === undefined) {
        seen.open += 1;
        assert.ok(!(lines[i] ?? '').includes(' under '), told);
        // Silence is right only where there is no such row.
        const best = all.find((o) => o.fields['cash'] !== 'CA$300' && isNeverDearer(worlds, o, all));
        assert.equal(best, undefined, told);
        continue;
      }
      seen.picked += 1;
      assert.equal(g.pick, first.offer.id, told);
      // Of prices in money those with the taxes in them come first (rule 70).
      const isSure = (o: Offer): boolean => o.total === undefined || o.total.taxes === 'in';
      const others = all.some(isSure) ? all.filter(isSure) : all;
      assert.ok(others.includes(first.offer), told);
      assert.ok(isNeverDearer(worlds, first.offer, others), told);
      const where = SITES.find((s) => s.id === first.offer.source)?.label ?? '';
      assert.ok((lines[i] ?? '').startsWith(`${g.title}: ${where}, ${costOf(first)}`), told);
    }
  }
  assert.ok(seen.picked > 1_000 && seen.open > 500, JSON.stringify(seen));
});

test('no-wrong-winner: with a worth that the owner gave, a pick is the least by exactly that worth', () => {
  const random = randomFrom(4);
  let held = 0;
  for (let round = 0; round < 2_000; round++) {
    const offers = Array.from({ length: 2 + random(6) }, () => offerFrom(random));
    const said = new Map<string, number>();
    for (const s of SITES)
      for (const unit of UNITS) if (random(2) === 0) said.set(`${s.id} ${unit}`, oneOf(random, [0.01, 0.02]));
    const c = compared(taskWith(SITES), offers, {
      worthOf: (source: string, unit = 'points') => {
        const each = said.get(`${source} ${unit}`);
        return each === undefined ? null : { amount: String(each), currency: 'EUR' };
      },
    });
    for (const g of c.groups) {
      const valued = g.rows.filter((r: Row) => r.worth !== undefined);
      if (valued.length === 0) continue;
      const told = `${round}: ${JSON.stringify([[...said], g.rows.map((r) => [r.offer.source, r.offer.fields])])}`;
      const costs = g.rows.flatMap(({ offer: o }) => {
        const each = said.get(`${o.source} ${unitOf(o)}`);
        if (o.points === undefined) return o.total?.taxes === 'in' ? [Number(o.total.amount)] : [];
        assert.ok(each !== undefined, told);
        assert.notEqual(o.cash?.currency, 'USD', told);
        return [o.points * each + Number(o.cash?.amount ?? 0)];
      });
      const first = g.rows[0]?.offer ?? assert.fail(told);
      assert.equal(g.pick, first.id, told);
      const its =
        first.points === undefined
          ? Number(first.total?.amount)
          : first.points * (said.get(`${first.source} ${unitOf(first)}`) ?? Number.NaN) +
            Number(first.cash?.amount ?? 0);
      assert.ok(
        costs.every((x) => its <= x + 1e-6),
        told,
      );
      held += 1;
    }
  }
  assert.ok(held > 500, String(held));
});
