import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { checkDays, checkRings, reminders, at, days } from '../../month/calendar.ts';
import { automation, every, WHY } from '../../../daemon/test/support/automations.ts';
import { HOUR, schedulerLab } from '../../../daemon/test/support/scheduler-lab.ts';

test('month.sim: late, lost, doubled, noisy and expensive months fail', () => {
  const rings = reminders.map(({ text, at }) => ({ text, at, heard: at }));
  checkRings(rings);
  const first = rings[0] ?? assert.fail();
  assert.throws(() => checkRings(rings.slice(1)));
  assert.throws(() => checkRings([first, ...rings]));
  assert.throws(() => checkRings([{ ...first, heard: first.at + 60001 }, ...rings.slice(1)]));
  const n = Array<number>(30).fill(3);
  const costs = n.map(() => 200000);
  checkDays(n, 30, costs, 0);
  assert.throws(() => checkDays(n.with(4, 6), 0, costs, 0));
  assert.throws(() =>
    checkDays(
      n.map(() => 4),
      0,
      costs,
      0,
    ),
  );
  assert.throws(() => checkDays(n, 31, costs, 0));
  assert.throws(() => checkDays(n, 0, costs.with(2, 200001), 0));
  assert.throws(() => checkDays(n, 0, costs.map(() => 0).with(3, 300001), 0));
  assert.throws(() => checkDays(n, 0, costs, 129 * 1024 * 1024));
  assert.equal(at(days[29] ?? assert.fail(), 8) - at(days[0] ?? assert.fail(), 8), (29 * 24 - 1) * HOUR);
});

test('month.sim: one card on a quiet day and results continue with the app closed', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(
    automation({
      slug: 'morning',
      brief: true,
      prompt: 'Write the morning brief.',
      trigger: every('30 7 * * *'),
      why: WHY,
    }),
  );
  await lab.pass(24 * HOUR, HOUR);
  assert.deepEqual(lab.pushes.kinds(), ['digest']);
  assert.deepEqual(
    lab.b.cards('digest').map((c) => c.body['title']),
    ['Nothing needs you'],
  );
  assert.equal(lab.runs().length, 0);
  if (!existsSync(new URL('../../../daemon/src/scheduler/goes-on.ts', import.meta.url))) {
    t.skip('WAITING for wave28/works-on: R-707 requires all six reports even with the app closed');
    return;
  }
  lab.scripts.answer = () => ({ result: 'report', text: 'The daily count is ready.' });
  await lab.make(automation({ slug: 'reports', trigger: every('0 11 * * *') }));
  await lab.pass(6 * 24 * HOUR, HOUR);
  assert.equal(
    lab.stored('reports').holds.find((h) => h.cause === 'unread'),
    undefined,
    'R-707: unread results cannot stop ordered work',
  );
  assert.equal(lab.told('text').length, 6);
});

test('month.sim: a full store rejects new work without losing the existing job', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ slug: 'papers', trigger: every('0 8 * * *') }));
  const { diskFull } = await import('../../month/disk.ts');
  await diskFull(lab.b);
  await lab.pass(24 * HOUR, HOUR);
  assert.deepEqual(lab.states('papers'), ['nothing_to_do']);
});
