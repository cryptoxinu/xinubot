import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { digestOf } from '../../src/access/manifest.ts';
import { PRESENT } from '../../src/access/rows.ts';
import { automationGate, automationWork, isReplaced, setAutomationGate } from '../../src/engine/registry.ts';
import { readRun } from '../../src/engine/rows.ts';
import type { AutomationWork, RunContext } from '../../src/engine/types.ts';
import { registerFacts } from '../../src/policy/index.ts';
import type { Tx } from '../../src/store/index.ts';
import { read } from '../fakes/fixture-tools.ts';
import { automation } from '../support/automations.ts';
import { LIST, TELL, runOf } from '../support/convert-lab.ts';
import { wireAccess, manifests } from '../support/full-access.ts';
import { reserve, usage } from '../support/mandate-lab.ts';
import { until } from '../support/model-lab.ts';
import { policyStart } from '../support/policy-start.ts';
import { ruleIds } from '../support/policy-table.ts';
import { DAY, HOUR, type SchedulerLab, id, schedulerLab } from '../support/scheduler-lab.ts';
import { type Script, untilStopped } from '../support/scripted-worker.ts';
import { NO_LABELS } from '../support/temp-store.ts';

// The trials that a routine begins by itself. What it only offers is in `convert-offer.test.ts`: in one file they take too long.

/** Full access, and a routine of a task that has made the same reads for twelve days. No trial has begun yet. */
async function ripe(t: TestContext, trial: (ctx: RunContext) => ReturnType<Script>, tools: string[] = []) {
  const lab = await schedulerLab(t, {
    wire(h) {
      h.provide('taskForm', () => ({ form: 'model', reason: 'A browser.' }));
      h.provide('beginTask', () => 'Check the price.');
      registerFacts('tool_search', '*', []);
      wireAccess(h, manifests(PRESENT), []);
    },
  });
  lab.b.item('thing_setting', 'full_access', { choice: 'on', manifest: digestOf(PRESENT) });
  const made = (own: string[]) =>
    lab.make(
      automation({
        ...{ task: { name: 'grain', inputs: {} }, tools: own },
        budget: { perRunMicro: 50_000, perDayMicro: 250_000 },
      }),
    );
  await made(tools);
  const set = (column: string, value: number | null): void =>
    lab.b.tx((x) => void x.prepare(`UPDATE automations SET ${column} = ? WHERE slug = 'shop'`).run([value]));
  lab.b.worker.usual = (ctx) => (ctx.run.source === 'bot' ? trial(ctx) : runOf(lab, LIST, TELL)(ctx));
  const day = async (): Promise<void> => {
    await lab.pass(DAY, DAY / 4);
    set('unread_count', 0);
  };
  set('offer_after', lab.b.clock.now() + 400 * DAY);
  for (let i = 0; i < 12; i++) await day();
  const trials = () =>
    lab.b.read((r) =>
      r
        .prepare(
          "SELECT id, automation, occurrence_id, link_tools, spent_micro FROM runs WHERE source = 'bot'",
        )
        .all([]),
    );
  assert.deepEqual(trials(), []);
  return { lab, set, day, trials, made };
}
const reads = (ctx: RunContext): ReturnType<Script> => {
  ctx.commit((x) => void ctx.takeInputs(x));
  return { state: 'nothing_to_do' };
};

test('trial.budget: a trial spends the money of its routine, and ends where that does', async (t) => {
  const refusals: string[] = [];
  const { set, day, trials } = await ripe(t, (ctx) => {
    ctx.commit((x) => void ctx.takeInputs(x));
    const first = reserve(ctx, 20_000);
    assert.ok(first.ok);
    ctx.budget.settle(first.id, usage(20_000));
    const second = reserve(ctx, 20_000);
    if (!second.ok) refusals.push(second.limit);
    return { state: 'nothing_to_do' };
  });
  set('per_day_micro', 30_000);
  set('offer_after', null);
  await day();
  const [trial, ...more] = trials();
  assert.deepEqual(more, []);
  assert.deepEqual(
    [trial?.['automation'], trial?.['occurrence_id'], trial?.['spent_micro']],
    ['shop', null, 20_000],
  );
  assert.match(String(trial?.['link_tools']), /system\.try/);
  assert.deepEqual(refusals, ['automation']);
});

test('trial.budget: none begins while the routine has no money left for the day', async (t) => {
  const { set, day, trials } = await ripe(t, reads);
  set('per_day_micro', 0);
  set('offer_after', null);
  await day();
  assert.deepEqual(trials(), []);
  set('per_day_micro', 250_000);
  await day();
  assert.equal(trials().length, 1, 'it is looked at again the next day');
});

test('trial.stop: what stops a routine keeps its trial from beginning and from going on', async (t) => {
  const { lab, set, day, trials } = await ripe(t, reads);
  const holds = lab.b.port('holds');
  set('offer_after', null);
  lab.b.tx((x) => holds.add(x, id(), 'owner'));
  await day();
  assert.deepEqual(trials(), [], 'none begins for one that is paused');
  lab.b.tx((x) => holds.end(x, id(), 'owner'));
  await day();
  const [trial] = trials();
  assert.ok(trial);
  /** What the engine asks before a run is taken up, and before it goes on after a wait. */
  const stops = (): [why: string | null | undefined, isOver: boolean] =>
    lab.b.tx((x) => {
      const run = readRun(x, String(trial['id']));
      return [automationGate()?.(x, run), isReplaced(x, run)];
    });
  assert.deepEqual(stops(), [null, false]);
  lab.b.tx((x) => holds.add(x, id(), 'owner'));
  assert.deepEqual(stops(), ['held', true]);
  lab.b.tx((x) => holds.end(x, id(), 'owner'));
  set('enabled', 0);
  assert.deepEqual(stops(), ['disabled', true]);
});

test('trial.stale: a trial ends with the version that it was begun for, and keeps none of its tools', async (t) => {
  const { lab, set, day, trials, made } = await ripe(t, reads, ['schedule.list']);
  set('offer_after', null);
  await day();
  const [trial] = trials();
  assert.ok(trial);
  const now = (): [why: string | null | undefined, isOver: boolean, tools: string[]] =>
    lab.b.tx((x) => {
      const run = readRun(x, String(trial['id']));
      return [automationGate()?.(x, run), isReplaced(x, run), [...(automationWork(x, run)?.tools ?? [])]];
    });
  const [why, isOver, tools] = now();
  assert.deepEqual([why, isOver], [null, false]);
  assert.ok(tools.includes('system.try') && tools.includes('schedule.list'), tools.join());
  // The owner takes the tool away. The trial has it in its row still, and may use nothing of that.
  await made([]);
  assert.match(String(trial['link_tools']), /schedule\.list/);
  assert.deepEqual(now(), ['over', true, []]);
  // Which is more than to have no tools. It is the same for one whose routine is not there any more.
  const run = lab.b.read((r) => readRun(r, String(trial['id'])));
  for (const x of [run, { ...run, automation: 'not-there' }])
    assert.equal(lab.b.read((r) => automationWork(r, x))?.isOver, true);
});

test('trial.stale: one that waits in the queue is ended and not begun when its routine has changed', async (t) => {
  const { lab, set, day, trials, made } = await ripe(t, reads, ['schedule.list']);
  set('offer_after', null);
  await day();
  const id = String(trials()[0]?.['id']);
  // As if no place had been free for it until now. One that never began has no deadline, which would end it as well.
  lab.b.tx((x) =>
    x
      .prepare(
        `UPDATE runs SET state = 'queued', state_reason = NULL, ended_at = NULL, deadline_at = NULL WHERE id = ?`,
      )
      .run([id]),
  );
  const begun = (): number => lab.b.worker.seen.filter((x) => x.run.id === id).length;
  const before = begun();
  await made([]);
  await day();
  assert.equal(begun(), before, 'it did not begin again');
  const now = lab.b.read((r) => readRun(r, id));
  assert.deepEqual([now.state, now.stateReason], ['cancelled', 'held']);
});

/** A trial that is at work. `now`: how it stands. */
async function trialAtWork(t: TestContext) {
  const { lab, set, trials, made } = await ripe(t, untilStopped, ['schedule.list']);
  set('offer_after', null);
  // It begins early in the morning and has a quarter of an hour, so from the night on the steps are smaller than that.
  await lab.pass(17 * HOUR);
  for (let i = 0; i < 60 && trials().length === 0; i++) await lab.pass(HOUR / 12);
  const runId = String(trials()[0]?.['id']);
  const now = () => {
    const { state, stateReason } = lab.b.read((r) => readRun(r, runId));
    return [state, stateReason];
  };
  await until('the trial is at work', () => now()[0] === 'running');
  return { lab, made, runId, now };
}

test('trial.stale: one that is at work ends when its routine becomes another', async (t) => {
  const { made, now } = await trialAtWork(t);
  await made([]);
  await until('the trial has ended', () => now()[0] !== 'running');
  assert.deepEqual(now(), ['cancelled', 'outdated']);
});

interface Stop {
  how: string;
  /** What it writes in the row of the routine, and what stood there. */
  stands: string;
  runs: string;
  does: (x: Tx, lab: SchedulerLab) => void;
}
const STOPS: readonly Stop[] = [
  {
    how: 'paused',
    stands: `holds = '[{"cause":"owner","since":0}]'`,
    runs: "holds = '[]'",
    does: (x, lab) => lab.b.port('holds').add(x, id(), 'owner'),
  },
  {
    how: 'switched off',
    stands: 'enabled = 0',
    runs: 'enabled = 1',
    does: (x, lab) => lab.versions.disable(x, id()),
  },
];
for (const { how, stands, runs, does } of STOPS)
  test(`trial.stop: one that is at work uses nothing more and ends when its routine is ${how}`, async (t) => {
    const { lab, runId, now } = await trialAtWork(t);
    const put = (what: string): void =>
      lab.b.tx((x) => void x.prepare(`UPDATE automations SET ${what} WHERE slug = 'shop'`).run([]));
    const refused = async (): Promise<boolean> => {
      const decision = await lab.b.judge({ run: lab.b.run(runId) }, { ...read(), tool: 'tool_search' });
      return ruleIds(decision).includes('automation_tools');
    };
    assert.equal(await refused(), false);
    // The scheduler has not heard of it yet, so the trial is at work still.
    put(stands);
    assert.equal(await refused(), true, 'the next call is refused');
    assert.equal(now()[0], 'running');
    put(runs);
    assert.equal(await refused(), false);

    lab.b.tx((x) => does(x, lab));
    await until('the trial has ended', () => now()[0] !== 'running');
    assert.deepEqual(now(), ['cancelled', 'outdated']);
  });

test('trial.stale: work that is over uses nothing, not even what any routine may, and nor does what it began', async (t) => {
  const work: AutomationWork = {
    ...{ tools: ['fixture_read.read'], perRunMicro: 0, model: 'background', models: [], labels: NO_LABELS },
  };
  const is = { over: false };
  const always = ['send_card', 'ask_owner', 'tool_search'];
  const p = await policyStart(t, {
    wire() {
      setAutomationGate(() => null, { work: () => (is.over ? { ...work, isOver: true } : work) });
      for (const name of always) registerFacts(name, '*', []);
    },
  });
  const { run } = await p.atWork();
  const child = p.child(run.id);
  p.tx((x) => x.prepare("UPDATE runs SET automation = 'shop' WHERE id = ?").run([run.id]));
  const calls = [read(), ...always.map((tool) => ({ ...read(), tool }))];
  const all = async (): Promise<string[]> => {
    const found: string[] = [];
    for (const id of [run.id, child])
      for (const call of calls) {
        const decision = await p.judge({ run: p.run(id) }, call);
        found.push(decision.answer === 'block' ? ruleIds(decision).join() : 'may');
      }
    return found;
  };
  assert.deepEqual(new Set(await all()), new Set(['may']));
  is.over = true;
  assert.deepEqual(new Set(await all()), new Set(['automation_tools']));
});
