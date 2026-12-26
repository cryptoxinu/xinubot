/**
 * The planner chooses a run's lane (audit LN-5, LN-6). The `runtime` lane runs a turn on the owner's subscription; it
 * is chosen only for an attended root turn whose resolved model is a plan sign-in whose runtime is ready. An
 * unattended run, a child (sub-agent) turn, a talk steered to another model, or a plan sign-in a limit or lapse has
 * passed over all stay on the native loop, which can fall through its chain to the next model with L40's line.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRef } from '../../src/models/types.ts';
import { Planner } from '../../src/runtime/planner.ts';
import { fakeRun } from '../support/fake-runtime-deps.ts';
import { tempStore } from '../support/temp-store.ts';

const PLAN: ModelRef = { provider: 'anthropic', model: 'claude-opus-4-8', profile: 'acct-plan' };
const OTHER: ModelRef = { provider: 'openai', model: 'gpt', profile: 'acct-key' };

/** A planner whose primary model and lane map are fixed; `laneModel` left at the default (attended-root bot primary). */
function planner(t: Parameters<typeof tempStore>[0], primary: ModelRef | null) {
  const { store, clock } = tempStore(t);
  return new Planner({
    store: () => store,
    clock,
    models: () => ({ of: () => (primary === null ? null : { primary, fallback: [] }) }),
    // Only the plan sign-in asks for the subscription lane; any other model is native.
    lane: (m) => (m.profile === PLAN.profile ? 'runtime' : null),
  });
}

test('LN-5: an attended root turn on a plan model takes the subscription lane', (t) => {
  const plan = planner(t, PLAN).plan(fakeRun({ attended: true }));
  assert.equal(plan.lane, 'runtime');
});

test('LN-5: an unattended run of a plan bot stays native, so its automation still answers', (t) => {
  const plan = planner(t, PLAN).plan(fakeRun({ attended: false }));
  assert.equal(plan.lane, 'native');
});

test('OWN-10: what nobody has written, or a timer began, stays native, also while the owner watches', (t) => {
  for (const by of [{ source: 'automation' }, { source: 'bot' }, { automation: 'aut_1' }])
    assert.equal(
      planner(t, PLAN).plan(fakeRun({ attended: true, ...by })).lane,
      'native',
      JSON.stringify(by),
    );
});

test('LN-5: a child (sub-agent) turn of a plan bot stays native', (t) => {
  const plan = planner(t, PLAN).plan(fakeRun({ attended: true, parentId: 'run-parent' }));
  assert.equal(plan.lane, 'native');
});

test('LN-5/6: when the resolved model is not the plan sign-in, the lane is native', (t) => {
  const { store, clock } = tempStore(t);
  const p = new Planner({
    store: () => store,
    clock,
    lane: (m) => (m.profile === PLAN.profile ? 'runtime' : null),
    // Stands in for a talk steered to another model, or a plan held by a limit/lapse: the model that would answer now
    // is not the plan sign-in, so the run falls to the native lane with its next model (LN-6).
    laneModel: () => OTHER,
  });
  assert.equal(p.plan(fakeRun({ attended: true })).lane, 'native');
});

test('LN-6: a plan sign-in passed over (no model resolves) stays native', (t) => {
  const { store, clock } = tempStore(t);
  const p = new Planner({
    store: () => store,
    clock,
    lane: (m) => (m.profile === PLAN.profile ? 'runtime' : null),
    laneModel: () => null,
  });
  assert.equal(p.plan(fakeRun({ attended: true })).lane, 'native');
});
