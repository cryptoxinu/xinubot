import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DateList, raiseNotices } from '../../src/helper/dates.ts';
import { pushLab } from '../support/push-lab.ts';

const DAY = 86_400_000;

test('BuildExpiry: the end of the build on the phone is a date, with one notice 14 days before', async (t) => {
  let dates!: DateList;
  const x = await pushLab(t, {
    wire(h) {
      dates = new DateList(h.log);
      h.provide('dates', dates);
    },
  });
  x.g.thread();
  const at = x.g.clock.now() + 20 * DAY;
  await x.register(x.phone, 'a-new-token', { buildExpiresAt: at });
  const { rows } = dates.read();
  assert.deepEqual(
    rows.map((r) => [r.kind, r.name, r.at]),
    [['phone build', 'Xinu Bot on A phone', at]],
  );
  const raise = (now: number): number => raiseNotices({ store: x.g.host.store, dates, now });
  assert.equal(raise(x.g.clock.now()), 0);
  assert.equal(raise(x.g.clock.now() + 6 * DAY), 1);
  assert.equal(raise(x.g.clock.now() + 7 * DAY), 0);
  await x.register(x.phone, 'a-new-token', { buildExpiresAt: at + 90 * DAY });
  assert.equal(raise(x.g.clock.now() + 8 * DAY), 0);
  assert.equal(dates.read().rows[0]?.at, at + 90 * DAY);
});
