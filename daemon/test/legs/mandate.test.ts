import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { NoticeCard } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import { LONG_WORK } from '../../src/engine/go-on.ts';
import { type Leg, legsOf } from '../../src/engine/legs.ts';
import type { RunContext, RunOutcome } from '../../src/engine/types.ts';
import { automation, every } from '../support/automations.ts';
import { type AtWork, type EngineTest, atWork, rest } from '../support/engine-start.ts';
import { DOLLAR, HOUR, legIn, legsOfRun, stepIn, toEndOf, writeIn } from '../support/legs-lab.ts';
import { DAY, mandateLab, reserve } from '../support/mandate-lab.ts';
import type { PolicyTest } from '../support/policy-start.ts';
import { type SchedulerLab, id, jobMandate, schedulerLab } from '../support/scheduler-lab.ts';

// Long work under a mandate that the owner has really signed, and of an automation that really fires.

const legs = (p: PolicyTest, runId: string): Leg[] => p.read((r) => legsOf(r, runId));
const holds = (p: PolicyTest): { state: string; body: NoticeCard }[] =>
  p
    .cards('notice')
    .map((c) => ({ state: c.state, body: c.body as unknown as NoticeCard }))
    .filter((c) => c.body.code === LONG_WORK);
const stands = (p: PolicyTest, runId: string): unknown[] => {
  const { state, needs, waitRef } = p.run(runId);
  return [state, needs, waitRef, legs(p, runId).length];
};
/** The number of the leg that a run opens when it has come back to work. */
function opens({ ctx }: AtWork): number {
  assert.equal(
    legsOfRun(ctx).next(() => undefined),
    null,
  );
  return ctx.run.leg ?? 0;
}
/** The next run that comes to work. */
const next = (p: PolicyTest, start: () => unknown): Promise<AtWork> =>
  atWork(p as unknown as EngineTest, start);

/** At the end of a leg, with its checkpoint, just before the next one would open. */
function atBoundary(t: TestContext, ctx: RunContext, change: () => void): RunOutcome | null {
  toEndOf(ctx);
  writeIn(ctx);
  t.after(() => watchFaults(null));
  watchFaults((point) => {
    if (point !== 'before_leg_commit') return;
    watchFaults(null);
    change();
  });
  return legsOfRun(ctx).next(() => undefined);
}

test('legs.mandate: what the owner has signed a mandate for may be long work, and nothing else that starts alone', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const mandate = await lab.made();
  const w = await lab.bound(mandate);
  assert.equal(w.run.leg, 1);
  assert.equal(legIn(w.ctx), null, 'while the mandate is in force it goes on');
  assert.equal(legIn(w.ctx), null);
  assert.deepEqual(
    legs(p, w.run.id).map((l) => [l.leg, l.endedBy]),
    [
      [1, 'step_limit'],
      [2, 'step_limit'],
      [3, undefined],
    ],
  );
  await w.end();

  const root = await lab.bound(mandate, { thread: p.thread() });
  const child = await lab.bound(mandate, {
    ...{ thread: p.thread(), root_id: root.run.id, parent_id: root.run.id },
  });
  assert.deepEqual([child.run.leg, child.ctx.legs], [undefined, undefined], 'a run below another one');
  await child.end();
  await root.end();
  const alone = await p.atWork({ thread: p.thread(), attended: 0, source: 'automation' });
  assert.deepEqual([alone.run.leg, alone.ctx.legs], [undefined, undefined], 'work without a mandate');
});

test('legs.mandate: it never works past the day on which its mandate ends', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const mandate = await lab.made({ notAfter: p.clock.now() + DAY });
  const { notAfter } = lab.view(mandate);
  const early = await lab.bound(mandate);
  assert.equal(early.run.deadlineAt, p.clock.now() + 8 * HOUR);
  await early.end();
  p.clock.set(DAY - 2 * HOUR);
  const late = await lab.bound(mandate, { thread: p.thread() });
  assert.equal(late.run.deadlineAt, notAfter);
});

test('legs.mandate: when the owner stops the mandate at the boundary, all is over and no leg opens', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const mandate = await lab.made();
  const w = await lab.bound(mandate);
  assert.equal(legIn(w.ctx), null);
  toEndOf(w.ctx);
  writeIn(w.ctx);
  await lab.stop(mandate);
  assert.throws(() => legsOfRun(w.ctx).next(() => assert.fail('it opened a leg')), { name: 'LeaseLost' });
  assert.throws(() => void stepIn(w.ctx), { name: 'LeaseLost' });
  await w.end();
  assert.equal(p.run(w.run.id).state, 'cancelled');
  assert.equal(legs(p, w.run.id).length, 2);
  assert.deepEqual(holds(p), [], 'the owner has stopped it and is asked nothing');
});

test('legs.mandate: when its time ends at the boundary, no leg opens and no button gives it more', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const mandate = await lab.made({ notAfter: p.clock.now() + DAY });
  const w = await lab.bound(mandate);
  assert.equal(legIn(w.ctx), null);
  const outcome = atBoundary(t, w.ctx, () => p.clock.set(DAY + 1));
  assert.deepEqual(outcome, { state: 'needs_owner', needs: 'limit', ref: 'mandate', until: null });
  await w.end(outcome ?? assert.fail());
  assert.deepEqual(stands(p, w.run.id), ['needs_owner', 'limit', 'mandate', 2]);
  assert.deepEqual(
    holds(p).map((c) => [c.state, c.body.actions]),
    [['open', ['stop_here']]],
  );
  // The upkeep of the mandates finds it, and with the mandate the work is over.
  p.tx((x) => (lab.m as unknown as { upkeep(t: unknown): void }).upkeep(x));
  await rest();
  assert.equal(p.run(w.run.id).state, 'cancelled');
  assert.deepEqual(
    holds(p).map((c) => c.state),
    ['resolved'],
  );
});

test('legs.mandate: with too little left of its balance it waits, and only a signed sheet gives it more', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const mandate = await lab.made({ balance: { modelDayMicro: DOLLAR, modelMonthMicro: 20 * DOLLAR } });
  const w = await lab.bound(mandate);
  assert.equal(legIn(w.ctx, { micro: 300_000 }), null);
  const held = legIn(w.ctx, { micro: 400_000 });
  assert.deepEqual(held, { state: 'needs_owner', needs: 'limit', ref: 'budget', until: null });
  await w.end(held ?? assert.fail());
  assert.deepEqual(stands(p, w.run.id), ['needs_owner', 'limit', 'budget', 2]);
  const [card, ...others] = holds(p);
  assert.equal(others.length, 0);
  assert.deepEqual([card?.body.actions, card?.body.raise], [['stop_here'], undefined]);
  assert.match(card?.body.text ?? '', /The daily balance of this mandate has too little left/);

  const [offer] = (await lab.all()).waiting;
  assert.equal(offer?.why, 'more');
  const more = lab.sign(offer ?? assert.fail('it is not offered'));
  const again = await next(p, () => void lab.confirm(more));
  assert.equal(again.run.id, w.run.id);
  assert.equal(opens(again), 3);
  assert.deepEqual(
    holds(p).map((c) => c.state),
    ['resolved'],
  );
});

test('legs.mandate: a firing that meets its limit in its first leg ends, as every firing does', async (t) => {
  const lab = await mandateLab(t);
  const { p } = lab;
  const mandate = await lab.made({ balance: { modelDayMicro: DOLLAR, modelMonthMicro: 20 * DOLLAR } });
  const w = await lab.bound(mandate);
  assert.equal(reserve(w.ctx, 2 * DOLLAR).ok, false);
  const { state } = await w.end({ state: 'out_of_budget', limit: 'mandate_day' });
  assert.equal(state, 'out_of_budget');
  assert.deepEqual(holds(p), []);
});

/** An automation under a mandate, whose run is at work. */
async function fired(t: TestContext): Promise<{ lab: SchedulerLab; w: AtWork }> {
  const lab = await schedulerLab(t);
  lab.scripts.answer = () => ({ wake: true, context: 'It is back.' });
  const mandateId = await jobMandate(lab, 'shop', 30);
  const { version } = lab.propose(
    automation({
      ...{ prompt: 'Say what is new.', gate: { language: 'sh', source: 'true' } },
      trigger: every('0 * * * *'),
    }),
    { by: 'bot' },
  );
  lab.b.tx((x) => lab.versions.install(x, id(), version, { by: 'mandate', mandateId, grantId: 'grn_1' }));
  const passing: Promise<void>[] = [];
  const w = await next(lab.b, () => void passing.push(lab.pass(HOUR)));
  await Promise.all(passing);
  return { lab, w };
}

test('legs.mandate: an automation that is put on hold waits at the boundary, and goes on when the hold ends', async (t) => {
  const { lab, w } = await fired(t);
  const { b } = lab;
  assert.equal(w.run.leg, 1);
  assert.equal(legIn(w.ctx), null);
  const hold = (does: 'add' | 'end') => (): void => b.tx((x) => b.port('holds')[does](x, id(), 'owner'));
  const outcome = atBoundary(t, w.ctx, hold('add'));
  assert.deepEqual(outcome, { state: 'needs_owner', needs: 'limit', ref: 'paused', until: null });
  await w.end(outcome ?? assert.fail());
  assert.deepEqual(stands(b, w.run.id), ['needs_owner', 'limit', 'paused', 2]);
  assert.deepEqual(
    holds(b).map((c) => c.body.actions),
    [['stop_here']],
  );
  const again = await next(b, hold('end'));
  assert.equal(again.run.id, w.run.id);
  assert.equal(opens(again), 3);
  assert.deepEqual(
    holds(b).map((c) => c.state),
    ['resolved'],
  );
  await again.end({ state: 'nothing_to_do' });
  assert.equal(lab.all().length, 1, 'all of it was one firing');
});

test('legs.mandate: an automation that is taken away opens no further leg', async (t) => {
  const { lab, w } = await fired(t);
  const { b } = lab;
  assert.equal(legIn(w.ctx), null);
  const outcome = atBoundary(t, w.ctx, () =>
    b.tx((x) => void x.prepare("DELETE FROM automations WHERE slug = 'shop'").run([])),
  );
  assert.deepEqual(outcome, { state: 'needs_owner', needs: 'limit', ref: 'mandate', until: null });
});
