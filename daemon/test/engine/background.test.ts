import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { GOES_ON, goesOn } from '../../src/engine/background.ts';
import { registerSystemJob } from '../../src/engine/registry.ts';
import { type EngineTest, engineStart, rest } from '../support/engine-start.ts';
import { DEVICE } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;
const LIGHT = 'host-look';
const SAVES = 'backup-housekeeping';

/** Three jobs that are due each quarter of an hour: one that is over in a moment, one that saves data, and any other. */
async function jobsOf(t: TestContext): Promise<{ x: EngineTest; ran: string[]; power: { allows: boolean } }> {
  const ran: string[] = [];
  const power = { allows: true };
  const x = await engineStart(t, {
    wire(h) {
      h.provide('hostPower', { allowsBackground: () => power.allows, goOn: () => undefined });
      for (const name of [LIGHT, SAVES, 'tidy-up'])
        registerSystemJob(name, 'every@15m', () => Promise.resolve(void ran.push(name)));
    },
  });
  return { x, ran, power };
}
/** What runs in the next hour. */
async function hour(x: EngineTest, ran: string[]): Promise<Set<string>> {
  ran.length = 0;
  for (let i = 0; i < 60; i++) {
    await x.clock.advance(MINUTE);
    await rest(3);
  }
  return new Set(ran);
}

test('background.gate: a low battery and a restart hold every job that is not over in a moment, a pause all but those that save', async (t) => {
  const { x, ran, power } = await jobsOf(t);
  const all = new Set([LIGHT, SAVES, 'tidy-up']);
  assert.deepEqual(await hour(x, ran), all);

  power.allows = false;
  assert.deepEqual(await hour(x, ran), new Set([LIGHT]));
  power.allows = true;
  ran.length = 0;
  await x.clock.advance(MINUTE);
  await rest();
  assert.deepEqual(ran.toSorted(), [SAVES, 'tidy-up'], 'what waited runs once, and at once');

  for (const [by, goOn] of [
    ['restart', [LIGHT]],
    ['power', [LIGHT]],
    [DEVICE, [LIGHT, SAVES]],
  ] as const) {
    const paused = x.e.pause(by);
    await x.clock.advance(31_000);
    await paused;
    assert.deepEqual(await hour(x, ran), new Set(goOn), by);
    await x.e.resume(by);
    ran.length = 0;
    await x.clock.advance(MINUTE);
    await rest();
    assert.equal(ran.filter((name) => name === 'tidy-up').length, 1, `once after ${by}`);
  }
});

test('background.table: whoever goes on in it is a job that there is, and has a reason', async (t) => {
  const d = await wholeDaemon(t, []);
  const jobs = new Set(d.rows('SELECT name FROM system_jobs').map((r) => String(r['name'])));
  for (const [name, { why }] of Object.entries(GOES_ON)) {
    assert.ok(jobs.has(name), `${name} is no job`);
    assert.ok(why.length > 10, name);
  }
  for (const name of ['restore-test', 'run-archive', 'workspace-sweep', 'learn.collect', 'voices-learn'])
    assert.deepEqual([goesOn(name, 'mac'), goesOn(name, 'pause'), goesOn(name, null)], [false, false, true]);
  for (const name of ['backup-nightly', 'backup-housekeeping', 'retention'])
    assert.deepEqual([goesOn(name, 'mac'), goesOn(name, 'pause')], [false, true], name);
  assert.equal(goesOn('run', 'mac'), false, 'nor does a run that nobody waits for');
});
