import assert from 'node:assert/strict';
import { test } from 'node:test';
import { switchPolicy } from '../../src/model-control/matrix.ts';

test('model-control.matrix: own-account hops the vendors forbid are one-tap, the rest automatic (R-148)', () => {
  // Forbidden automatic rotations -> one-tap.
  assert.equal(
    switchPolicy(
      { provider: 'anthropic', kind: 'claude_plan' },
      { provider: 'anthropic', kind: 'claude_plan' },
    ),
    'one_tap',
  );
  assert.equal(
    switchPolicy({ provider: 'openai', kind: 'openai_siwc' }, { provider: 'openai', kind: 'openai_siwc' }),
    'one_tap',
  );
  assert.equal(
    switchPolicy({ provider: 'antigravity', kind: 'antigravity' }, { provider: 'openai', kind: 'api_key' }),
    'one_tap',
  );
  assert.equal(
    switchPolicy({ provider: 'openai', kind: 'api_key' }, { provider: 'antigravity', kind: 'antigravity' }),
    'one_tap',
  );

  // Allowed automatic hops.
  assert.equal(
    switchPolicy({ provider: 'openai', kind: 'api_key' }, { provider: 'anthropic', kind: 'api_key' }),
    'automatic',
  );
  assert.equal(
    switchPolicy({ provider: 'anthropic', kind: 'claude_plan' }, { provider: 'anthropic', kind: 'api_key' }),
    'automatic',
    'plan to API on the same vendor is automatic',
  );
  assert.equal(
    switchPolicy({ provider: 'anthropic', kind: 'claude_plan' }, { provider: 'openai', kind: 'api_key' }),
    'automatic',
    'plan to another provider is automatic',
  );
  assert.equal(
    switchPolicy({ provider: 'ambient', kind: 'ambient' }, { provider: 'ambient', kind: 'ambient' }),
    'automatic',
  );
});
