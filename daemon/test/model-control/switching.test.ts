import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextPolicy, ModelRef } from '../../src/models/types.ts';
import { balancedOrder, fixedOrder, type SwitchDeps } from '../../src/model-control/switching.ts';
import { FakeModelControl, orderResult, profileState } from '../support/fake-model-control.ts';

const req = { policy: { spaces: ['home'], dataClass: 'personal', private: false } as ContextPolicy };

const ref = (provider: string, model: string, profile?: string): ModelRef =>
  profile === undefined ? { provider, model } : { provider, model, profile };

/** Build the small switch deps (profiles + concrete choices) from a fake control, so both read one source. */
const deps = (c: FakeModelControl): SwitchDeps => ({
  profiles: () => c.profiles(),
  choices: (chain, policy) => c.choices(chain, policy),
});

test('model-control.switching.expand: an unqualified ref becomes every profile; an explicit sibling is not a duplicate guess (A5)', () => {
  const control = new FakeModelControl([
    profileState({ provider: 'anthropic', profile: 'a1' }),
    profileState({ provider: 'anthropic', profile: 'a2' }),
  ]);
  const order = fixedOrder(deps(control));
  // Caller passes the provider once unqualified and once pinned to a1: a1 must be reached exactly once, a2 kept.
  const out = orderResult(order([ref('anthropic', 'sonnet'), ref('anthropic', 'sonnet', 'a1')], req));
  assert.deepEqual(out.refs, [ref('anthropic', 'sonnet', 'a1'), ref('anthropic', 'sonnet', 'a2')]);
  assert.equal(out.refs.filter((r) => r.profile === 'a1').length, 1, 'a1 appears exactly once');
});

test('model-control.switching.fixed: a not-usable profile is removed to skipped, not sent a request (A5, no second hop)', () => {
  const a = ref('anthropic', 'sonnet', 'a1');
  const b = ref('openai', 'gpt', 'o1');
  const control = new FakeModelControl([
    profileState({ provider: 'anthropic', profile: 'a1', state: 'cooling', until: 2000 }),
    profileState({ provider: 'openai', profile: 'o1' }),
  ]);
  const out = orderResult(fixedOrder(deps(control))([a, b], req));
  assert.deepEqual(out.refs, [b], 'the cooling profile gets no request');
  assert.deepEqual(
    out.skipped.map((s) => [s.ref.profile, s.why]),
    [['a1', 'cooling']],
  );
});

test('model-control.switching.reasons: each not-usable state is skipped with its own kind (A9)', () => {
  const control = new FakeModelControl([
    profileState({ provider: 'anthropic', profile: 'a1', state: 'quota' }),
    profileState({ provider: 'openai', profile: 'o1', state: 'sign_in_lost' }),
    profileState({ provider: 'google', profile: 'g1', state: 'paused' }),
  ]);
  const out = orderResult(
    fixedOrder(deps(control))(
      [ref('anthropic', 'm', 'a1'), ref('openai', 'm', 'o1'), ref('google', 'm', 'g1')],
      req,
    ),
  );
  assert.deepEqual(out.refs, []);
  assert.deepEqual(out.skipped.map((s) => s.why).sort(), ['auth', 'paused', 'quota']);
});

test('model-control.switching.fixed: an exact duplicate target collapses, order otherwise kept', () => {
  const a = ref('anthropic', 'sonnet', 'a1');
  const control = new FakeModelControl([profileState({ provider: 'anthropic', profile: 'a1' })]);
  assert.deepEqual(orderResult(fixedOrder(deps(control))([a, a], req)).refs, [a]);
});

test('model-control.switching.balanced: the profile with the most comparable room comes first', () => {
  const a = ref('anthropic', 'sonnet', 'a1');
  const b = ref('openai', 'gpt', 'o1');
  const control = new FakeModelControl([
    profileState({ provider: 'anthropic', profile: 'a1', quota: { tokens: { left: 100 }, seenAt: 0 } }),
    profileState({ provider: 'openai', profile: 'o1', quota: { tokens: { left: 9000 }, seenAt: 0 } }),
  ]);
  assert.deepEqual(
    orderResult(balancedOrder(deps(control))([a, b], req)).refs,
    [b, a],
    'more tokens left wins',
  );
});

test('model-control.switching.balanced: a difference inside the tie band keeps input order (no oscillation, A6)', () => {
  const a = ref('anthropic', 'sonnet', 'a1');
  const b = ref('openai', 'gpt', 'o1');
  const snap = (left: number, right: number) =>
    new FakeModelControl([
      profileState({ provider: 'anthropic', profile: 'a1', quota: { tokens: { left }, seenAt: 0 } }),
      profileState({ provider: 'openai', profile: 'o1', quota: { tokens: { left: right }, seenAt: 0 } }),
    ]);
  // 100 vs 101 and back: ~1% apart, well inside the default 10% band, so the input order (a first) holds both ways.
  assert.deepEqual(orderResult(balancedOrder(deps(snap(100, 101)))([a, b], req)).refs, [a, b]);
  assert.deepEqual(orderResult(balancedOrder(deps(snap(101, 100)))([a, b], req)).refs, [a, b]);
  assert.deepEqual(orderResult(balancedOrder(deps(snap(100, 101)))([a, b], req)).refs, [a, b]);
});

test('model-control.switching.balanced: an unknown room is not treated as the most capacity (A6)', () => {
  const high = ref('anthropic', 'sonnet', 'a1');
  const unknown = ref('openai', 'gpt', 'o1');
  const control = new FakeModelControl([
    profileState({ provider: 'anthropic', profile: 'a1', quota: { tokens: { left: 9000 }, seenAt: 0 } }),
    profileState({ provider: 'openai', profile: 'o1' }), // reports nothing
  ]);
  // The known-high profile is first; the unknown keeps its place rather than jumping ahead as if it were unlimited.
  assert.deepEqual(orderResult(balancedOrder(deps(control))([high, unknown], req)).refs, [high, unknown]);
});

test('model-control.switching.balanced: shared credit caps the personal balance (one allowance, not extra capacity)', () => {
  const capped = ref('openai', 'gpt', 'key1');
  const other = ref('ambient', 'frontier', 'am1');
  const control = new FakeModelControl([
    profileState({
      provider: 'openai',
      profile: 'key1',
      creditLeftMicro: 9_000_000,
      sharedCreditLeftMicro: 200_000,
    }),
    profileState({ provider: 'ambient', profile: 'am1', creditLeftMicro: 1_000_000 }),
  ]);
  // key1's effective room is min(9M personal, 200k shared) = 200k, below am1's 1M, so am1 leads.
  assert.deepEqual(orderResult(balancedOrder(deps(control))([capped, other], req)).refs, [other, capped]);
});

test('model-control.switching.balanced: a profile at or below the floor is moved before a limit, to the back', () => {
  const near = ref('ambient', 'frontier', 'am1');
  const full = ref('openai', 'gpt', 'o1');
  const control = new FakeModelControl([
    profileState({ provider: 'ambient', profile: 'am1', creditLeftMicro: 500 }),
    profileState({ provider: 'openai', profile: 'o1', quota: { tokens: { left: 50 }, seenAt: 0 } }),
  ]);
  const out = orderResult(balancedOrder({ ...deps(control), floorMicro: 1000 })([near, full], req));
  assert.deepEqual(
    out.refs,
    [full, near],
    'the near-empty credit profile goes last though it is still usable',
  );
});

test('model-control.switching.return: a profile healthy again leads once more, with nothing stored (no flapping)', () => {
  const a = ref('anthropic', 'sonnet', 'a1');
  const b = ref('openai', 'gpt', 'o1');
  const cooling = new FakeModelControl([
    profileState({ provider: 'anthropic', profile: 'a1', state: 'cooling', until: 1000 }),
    profileState({ provider: 'openai', profile: 'o1' }),
  ]);
  assert.deepEqual(
    orderResult(fixedOrder(deps(cooling))([a, b], req)).refs,
    [b],
    'while cooling the fallback leads',
  );
  const reset = new FakeModelControl([
    profileState({ provider: 'anthropic', profile: 'a1' }),
    profileState({ provider: 'openai', profile: 'o1' }),
  ]);
  assert.deepEqual(
    orderResult(fixedOrder(deps(reset))([a, b], req)).refs,
    [a, b],
    'after reset the first choice returns',
  );
});
