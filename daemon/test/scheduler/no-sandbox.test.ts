import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { automation, every } from '../support/automations.ts';
import { DAY, HOUR, MINUTE, schedulerLab } from '../support/scheduler-lab.ts';

/** As when a Mac has just started and was too busy to try its sandbox. */
const off = () => Promise.reject(new XinuError('sandbox_unavailable', 'the sandbox does not hold here'));
const HOURLY = { trigger: every('0 * * * *') };

test('no_sandbox.waits: a script that finds the sandbox off keeps its turn, and its report comes once it is there', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = off;
  await lab.make(automation());
  await lab.pass(DAY);
  await lab.pass(3 * MINUTE, MINUTE);
  assert.ok(lab.scripts.seen.length > 1, 'it is tried again by itself');
  // Without a shorter window this check still matters until the next morning.
  await lab.pass(14 * HOUR, 10 * MINUTE);
  assert.deepEqual(lab.notices('automation_failed'), []);
  assert.deepEqual([lab.states(), lab.stored().failures], [['due'], 0]);

  lab.scripts.answer = () => ({ result: 'report', text: 'The shop is open.' });
  await lab.pass(HOUR, MINUTE);
  assert.deepEqual([lab.states(), lab.told('text').length], [['done'], 1]);
  assert.match(lab.told('text')[0] ?? '', /The shop is open/);
});

test('no_sandbox.over: after the chosen twelve hours the owner is told once, and the next time begins anew', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = off;
  await lab.make(automation({ trigger: { kind: 'cron', expr: '0 9 * * *', tz: 'owner', window: 12 * 60 } }));
  await lab.pass(DAY);
  await lab.pass(11 * HOUR, 10 * MINUTE);
  assert.deepEqual([lab.states(), lab.notices('automation_failed')], [['due'], []]);
  await lab.pass(3 * HOUR, 10 * MINUTE);
  assert.match(
    lab.notices('automation_failed').join(),
    /did not run: the sandbox of this Mac.* off for too long/,
  );
  assert.deepEqual([lab.notices('automation_failed').length, lab.stored().failures], [1, 1]);
  assert.ok(lab.all().some((o) => o.state === 'failed' && o.reason === 'sandbox_unavailable'));

  lab.scripts.answer = () => ({ result: 'report', text: 'The shop is open.' });
  await lab.pass(DAY, HOUR);
  assert.deepEqual([lab.told('text').length, lab.stored().failures], [1, 0]);
});

test('no_sandbox.over: one that comes each hour waits as one, for a day and no longer', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = off;
  await lab.make(automation(HOURLY));
  await lab.pass(24 * HOUR, 10 * MINUTE);
  assert.deepEqual([lab.stored().failures, lab.notices('automation_failed')], [0, []]);
  await lab.pass(2 * HOUR, 10 * MINUTE);
  assert.deepEqual([lab.stored().failures, lab.notices('automation_failed').length], [1, 1]);
});

test('no_sandbox.sleep: only the time in which it was tried counts, and not a night of the Mac in between', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = off;
  await lab.make(automation(HOURLY));
  await lab.pass(10 * HOUR, 10 * MINUTE);
  await lab.b.clock.jump(20 * HOUR);
  await lab.pass(HOUR, 10 * MINUTE);
  assert.deepEqual([lab.stored().failures, lab.notices('automation_failed')], [0, []]);
  await lab.pass(16 * HOUR, 10 * MINUTE);
  assert.deepEqual([lab.stored().failures, lab.notices('automation_failed').length], [1, 1]);
});

test('no_sandbox.often: one that comes every five minutes is no more too late than one of the morning, and reports once', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = off;
  await lab.make(automation({ trigger: every('*/5 * * * *') }));
  await lab.pass(6 * HOUR, MINUTE);
  assert.deepEqual([lab.stored().failures, lab.notices('automation_failed')], [0, []]);
  assert.equal(lab.states().filter((x) => x === 'due').length, 1, 'the newest stands for the others');

  lab.scripts.answer = () => ({ result: 'report', text: 'The shop is open.' });
  await lab.pass(4 * MINUTE, MINUTE);
  assert.equal(lab.told('text').length, 1);
});

test('no_sandbox.model: one with money for it is done by a model after an hour, and is never held for that', async (t) => {
  const lab = await schedulerLab(t);
  lab.scripts.answer = off;
  const budget = { perRunMicro: 50_000, perDayMicro: 250_000 };
  await lab.make(automation({ ...HOURLY, budget }));
  await lab.pass(HOUR);
  await lab.pass(50 * MINUTE, 10 * MINUTE);
  assert.equal(lab.runs().length, 0, 'the sandbox may be back in a minute');
  await lab.pass(2 * HOUR, 10 * MINUTE);
  assert.equal(lab.runs().length, 1);
  assert.equal(lab.runs()[0]?.state, 'nothing_to_do', 'somebody has taken it up');
  await lab.pass(5 * HOUR, 10 * MINUTE);
  assert.deepEqual([lab.runs().length, lab.stored().holds], [1, []]);
});
