import assert from 'node:assert/strict';
import { test } from 'node:test';
import { repeats } from '../../src/finders/repeats.ts';
import { DAY, NINE } from '../support/scheduler-lab.ts';
import { findLab } from './support/lab.ts';

const samples = [0, 1, 2].map((i) => ({
  at: NINE + i * DAY,
  text: 'Check the garden',
  kind: 'reminder' as const,
}));
test('finders.repeat: one tap starts a daily reminder, never a second copy', async (t) => {
  const x = await findLab(t);
  const [candidate] = repeats(samples, 'personal', NINE + 2 * DAY, 'UTC');
  assert.ok(candidate);
  const f = x.offer(candidate);
  const { b } = x.lab;
  const yes = () =>
    b.tx((tx) =>
      x.finds.act(tx, f.id, { state: 'yes', act: 'remind' }, { who: 'owner', deviceId: b.phone.deviceId }),
    );
  yes();
  assert.throws(yes);
  const bot = x.all()[0]?.prepared[0]?.bot ?? '';
  const count = () => b.read((r) => b.port('reminders').list(r, bot, ['personal'])).length;
  assert.equal(count(), 1);
  b.clock.set(11 * DAY);
  x.sweep();
  assert.equal(count(), 1, 'ending the offer leaves the accepted routine in force');
});
test('finders.repeat: uneven days, only twice and two unlike asks never count', () => {
  for (const set of [
    samples.slice(1),
    samples.map((x, i) => (i === 2 ? { ...x, at: x.at + DAY } : x)),
    samples.map((x, i) => ({ ...x, text: i === 1 ? 'Another thing' : x.text })),
  ])
    assert.deepEqual(repeats(set, 'personal', NINE + 3 * DAY, 'UTC'), []);
});
test('finders.repeat: an ask dated in the future after a clock change cannot complete a pattern', () => {
  const asks = samples.map((s) => ({ ...s, kind: 'ask' as const }));
  assert.deepEqual(repeats(asks, 'personal', NINE + DAY, 'UTC'), []);
  assert.equal(repeats(asks, 'personal', NINE + 2 * DAY, 'UTC').length, 1);
});
test('finders.repeat: never stays settled across a sweep', async (t) => {
  const x = await findLab(t);
  const c = repeats(samples, 'personal', NINE + 2 * DAY, 'UTC')[0];
  assert.ok(c);
  const f = x.offer(c);
  x.lab.b.tx((tx) => x.finds.act(tx, f.id, { state: 'yes', act: 'done' }, { who: 'owner' }));
  x.offer(c);
  x.sweep();
  assert.deepEqual(await x.today(), []);
});
