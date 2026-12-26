import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UsageSelection } from '../../../src/engine/types.ts';
import { foldUsage } from '../../../src/engine/usage-months.ts';
import { monthOf } from '../../../src/engine/zone.ts';
import { DAY, hold, mandateLab, spend } from '../../support/mandate-lab.ts';

const DOLLAR = 1_000_000;

test('usage: what a stretch of time cost, with whom, and under which mandate', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const [one, two] = [await lab.made(), await lab.made({ purpose: 'Another.' })];
  const there = await p.atWork({ thread: p.thread() });
  const alone = await lab.bound(one, { thread: p.thread() });
  const other = await lab.bound(two, { thread: p.thread() });
  spend(there.ctx, DOLLAR);
  spend(alone.ctx, 2 * DOLLAR);
  hold(alone.ctx, 3 * DOLLAR);
  const start = p.clock.now();
  p.clock.set(DAY);
  spend(other.ctx, 4 * DOLLAR);

  const report = (from?: number, to?: number): UsageSelection =>
    p.port('budget').report(p.phone.deviceId, {
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
    }).selection;
  const all = report();
  assert.ok(all.from <= start && all.to > p.clock.now(), 'the present month, unless the client says more');
  assert.deepEqual([all.settledMicro, all.heldMicro], [7 * DOLLAR, 3 * DOLLAR]);
  assert.deepEqual(
    [...all.byAttended].sort((a, b) => a.settledMicro - b.settledMicro),
    [
      { attended: 'yes', settledMicro: DOLLAR, heldMicro: 0 },
      { attended: 'no', settledMicro: 6 * DOLLAR, heldMicro: 3 * DOLLAR },
    ],
  );
  const by = new Map(all.byMandate.map((x) => [x.mandateId, x]));
  assert.deepEqual(
    [by.get(one)?.settledMicro, by.get(one)?.heldMicro, by.get(two)?.settledMicro, by.size],
    [2 * DOLLAR, 3 * DOLLAR, 4 * DOLLAR, 2],
  );
  const first = report(start - 1000, start + 1000);
  assert.deepEqual([first.settledMicro, first.byMandate.map((x) => x.mandateId)], [3 * DOLLAR, [one]]);
  const later = report(start + 1000, p.clock.now() + 1000);
  assert.deepEqual([later.settledMicro, later.byMandate.map((x) => x.mandateId)], [4 * DOLLAR, [two]]);

  // The detail of runs expires, and a mandate still says what it has cost.
  const zone = p.port('budget').report(p.phone.deviceId).zone;
  const month = monthOf(start, zone);
  const whole = report(month.from, month.to);
  p.tx((x) => {
    for (const w of [there, alone, other])
      foldUsage(x, w.ctx.run.id, { before: Infinity, zone, now: p.clock.now() });
  });
  assert.equal(
    p.read((r) => r.prepare('SELECT count(*) AS n FROM usage').get()?.['n']),
    0,
  );
  assert.deepEqual(report(month.from, month.to), whole);
  assert.deepEqual(report(month.to, month.to + DAY).byMandate, []);
});
