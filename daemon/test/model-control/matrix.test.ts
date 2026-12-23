import assert from 'node:assert/strict';
import { test } from 'node:test';
import { switchPolicy } from '../../src/model-control/matrix.ts';

const plan = (p = 'anthropic') => ({ provider: p, kind: 'claude_plan' as const });
const siwc = (p = 'openai') => ({ provider: p, kind: 'openai_siwc' as const });
const key = (p: string, limitGroup?: string) => ({
  provider: p,
  kind: 'api_key' as const,
  ...(limitGroup === undefined ? {} : { limitGroup }),
});
const anti = () => ({ provider: 'antigravity', kind: 'antigravity' as const });

test('model-control.matrix: a reached limit is never a reason to switch to another sign-in of the same vendor (R-148)', () => {
  const planHop = switchPolicy(plan(), plan(), 'limit');
  assert.equal(planHop.policy, 'not_allowed');
  assert.match(planHop.reason ?? '', /same vendor|reset|allowed/i);

  const siwcHop = switchPolicy(siwc(), siwc(), 'limit');
  assert.equal(siwcHop.policy, 'not_allowed');

  // Two API keys of one organisation share one allowance: not extra capacity at a limit.
  assert.equal(
    switchPolicy(key('anthropic', 'org-1'), key('anthropic', 'org-1'), 'limit').policy,
    'not_allowed',
  );
});

test('model-control.matrix: availability failover is kept apart from limit avoidance', () => {
  // An outage (not a limit) to another of the owner's subscription accounts is a confirmed one-tap, never silent.
  assert.equal(switchPolicy(plan(), plan(), 'unavailable').policy, 'one_tap');
  assert.equal(switchPolicy(siwc(), siwc(), 'unavailable').policy, 'one_tap');
  // Shared-allowance keys may still fail over for an outage (a different allowance is not required for an outage).
  assert.equal(
    switchPolicy(key('anthropic', 'org-1'), key('anthropic', 'org-1'), 'unavailable').policy,
    'automatic',
  );
});

test('model-control.matrix: Antigravity tokens stay in its own runtime, so any hop is one-tap', () => {
  assert.equal(switchPolicy(anti(), key('openai'), 'limit').policy, 'one_tap');
  assert.equal(switchPolicy(key('openai'), anti(), 'unavailable').policy, 'one_tap');
});

test('model-control.matrix: allowed automatic hops to a different allowance', () => {
  // Different vendors / different allowances.
  assert.equal(switchPolicy(key('openai'), key('anthropic'), 'limit').policy, 'automatic');
  // Plan to an owner-approved API profile (its own budget, a different allowance) is automatic even at a limit.
  assert.equal(
    switchPolicy(plan(), { provider: 'anthropic', kind: 'api_key' }, 'limit').policy,
    'automatic',
  );
  // Plan to another provider is automatic.
  assert.equal(switchPolicy(plan(), key('openai'), 'limit').policy, 'automatic');
  // Ambient failover for an outage.
  assert.equal(
    switchPolicy({ provider: 'ambient', kind: 'ambient' }, key('openai'), 'unavailable').policy,
    'automatic',
  );
});
