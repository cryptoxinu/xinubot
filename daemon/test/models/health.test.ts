import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelFaults } from '../../src/models/health.ts';
import type { Profile } from '../../src/models/profiles.ts';
import type { ModelHealth } from '../../src/models/types.ts';

const signIn = (provider: string, profile: string, paused = false): Profile =>
  ({ kind: 'endpoint', provider, profile, paused }) as unknown as Profile;
const said = (component: string, state: ModelHealth['state']): ModelHealth => ({
  ...{ component, state, detail: 'Why.' },
});

test('models.health_rows: Health names what does not answer, of the sign-ins that are in use', () => {
  const now = {
    profiles: [signIn('anthropic', 'acc_1'), signIn('openai', 'acc_2', true)],
    faults: [{ profile: 'acc_3', why: 'no address' }],
  };
  const rows = modelFaults(
    [
      said('anthropic/acc_1', 'sign_in_lost'),
      said('anthropic/acc_1/one', 'retired'),
      said('anthropic/two', 'unpriced'),
      said('acc_3', 'misconfigured'),
      said('order', 'misconfigured'),
      // It answers all the same.
      said('anthropic#prices', 'outdated'),
      said('anthropic/acc_1#catalogue', 'unverified'),
      // Paused, removed, and never signed in.
      said('openai/acc_2', 'quota'),
      said('anthropic/acc_10', 'sign_in_lost'),
      said('google/three', 'unpriced'),
    ],
    now,
  );
  assert.deepEqual(rows[0], { component: 'models/anthropic/acc_1', state: 'sign_in_lost', detail: 'Why.' });
  assert.deepEqual(
    rows.map((r) => r.component),
    ['anthropic/acc_1', 'anthropic/acc_1/one', 'anthropic/two', 'acc_3', 'order'].map((c) => `models/${c}`),
  );
});
