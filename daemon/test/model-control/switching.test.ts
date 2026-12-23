import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRef, ProfileState } from '../../src/model-control/contracts.ts';
import { balancedOrder, fixedOrder } from '../../src/model-control/switching.ts';

const policy = { policy: { spaces: ['home'], dataClass: 'personal' as const, private: false } };

const ref = (provider: string, model: string, profile?: string): ModelRef =>
  profile === undefined ? { provider, model } : { provider, model, profile };

const prof = (provider: string, profile: string, over: Partial<ProfileState> = {}): ProfileState => ({
  provider,
  profile,
  state: 'ok',
  ...over,
});

test('model-control.switching.fixed: stays on the first choice but moves a not-ok profile to the back', () => {
  const a = ref('anthropic', 'sonnet', 'a1');
  const b = ref('openai', 'gpt', 'o1');
  const order = fixedOrder(() => [
    prof('anthropic', 'a1', { state: 'cooling', until: 2000 }),
    prof('openai', 'o1'),
  ]);
  assert.deepEqual(order([a, b], policy), [b, a], 'the cooling profile is tried only as a fallback');
});

test('model-control.switching.fixed: an exact duplicate target is collapsed, order otherwise kept', () => {
  const a = ref('anthropic', 'sonnet', 'a1');
  const order = fixedOrder(() => [prof('anthropic', 'a1')]);
  assert.deepEqual(order([a, a], policy), [a]);
});

test('model-control.switching.no-second-hop: an exhausted profile is ordered after every healthy one', () => {
  const bad = ref('anthropic', 'sonnet', 'a1');
  const ok1 = ref('openai', 'gpt', 'o1');
  const ok2 = ref('google', 'gemini', 'g1');
  const order = fixedOrder(() => [
    prof('anthropic', 'a1', { state: 'quota', until: 5000 }),
    prof('openai', 'o1'),
    prof('google', 'g1'),
  ]);
  const out = order([bad, ok1, ok2], policy);
  assert.deepEqual(out, [ok1, ok2, bad], 'no healthy profile is placed after the exhausted one');
});

test('model-control.switching.balanced: the profile with the most room comes first', () => {
  const a = ref('anthropic', 'sonnet', 'a1');
  const b = ref('openai', 'gpt', 'o1');
  const order = balancedOrder({
    profiles: () => [
      prof('anthropic', 'a1', { quota: { tokensLeft: 100, seenAt: 0 } }),
      prof('openai', 'o1', { quota: { tokensLeft: 9000, seenAt: 0 } }),
    ],
    headroomPct: 10,
  });
  assert.deepEqual(order([a, b], policy), [b, a], 'more tokens left wins');
});

test('model-control.switching.balanced: a credit profile within the headroom is demoted', () => {
  const near = ref('ambient', 'frontier', 'am1');
  const full = ref('openai', 'gpt', 'o1');
  const order = balancedOrder({
    profiles: () => [
      prof('ambient', 'am1', { creditLeftMicro: 500_000 }), // 5% of 10 loaded -> below 10% headroom
      prof('openai', 'o1', { quota: { tokensLeft: 50, seenAt: 0 } }),
    ],
    headroomPct: 10,
    loadedMicro: (provider) => (provider === 'ambient' ? 10_000_000 : undefined),
  });
  assert.deepEqual(order([near, full], policy), [full, near], 'the near-limit credit profile goes after');
});

test('model-control.switching.return: a profile healthy again is first once more (no flapping)', () => {
  const a = ref('anthropic', 'sonnet', 'a1');
  const b = ref('openai', 'gpt', 'o1');
  let cooling = true;
  const order = fixedOrder(() => [
    prof('anthropic', 'a1', cooling ? { state: 'cooling', until: 1000 } : {}),
    prof('openai', 'o1'),
  ]);
  assert.deepEqual(order([a, b], policy), [b, a], 'while cooling, the fallback leads');
  cooling = false;
  assert.deepEqual(order([a, b], policy), [a, b], 'after reset, the first choice returns to the front');
});
