import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProfileState } from '../../src/model-control/contracts.ts';
import { usageView } from '../../src/model-control/usage-view.ts';
import { FakeModelControl, fakePrices, fakeUsage } from '../support/fake-model-control.ts';

const today = { from: 0, to: 100 };
const month = { from: 0, to: 1000 };

test('model-control.usage: shows per-profile room and reset, per-provider cost, and no per-profile cost', () => {
  const profiles: ProfileState[] = [
    {
      provider: 'anthropic',
      profile: 'plan',
      state: 'ok',
      quota: { tokensLeft: 500, resetsAt: 9000, seenAt: 0 },
    },
    { provider: 'ambient', profile: 'am1', state: 'cooling', until: 7000, creditLeftMicro: 2_000_000 },
  ];
  const view = usageView({
    control: new FakeModelControl(profiles),
    prices: fakePrices([
      { provider: 'ambient', profile: 'am1', loadedMicro: 10_000_000, leftMicro: 2_000_000 },
    ]),
    usage: fakeUsage({ anthropic: 1_500_000, ambient: 3_000_000 }),
    today,
    month,
  });

  assert.equal(view.length, 2);
  const [a, b] = view;
  assert.equal(a!.provider, 'anthropic');
  assert.equal(a!.quota?.tokensLeft, 500);
  assert.equal(a!.providerCostTodayMicro, 1_500_000);
  assert.equal(a!.perProfileCost, 'not_available');
  assert.equal(b!.state, 'cooling');
  assert.equal(b!.until, 7000);
  assert.equal(b!.creditLeftMicro, 2_000_000);
  assert.equal(b!.providerCostMonthMicro, 3_000_000);
});

test('model-control.usage: reads a provider cost once per period, not once per profile', () => {
  let calls = 0;
  const control = new FakeModelControl([
    { provider: 'openai', profile: 'o1', state: 'ok' },
    { provider: 'openai', profile: 'o2', state: 'ok' },
  ]);
  const view = usageView({
    control,
    prices: fakePrices(),
    usage: {
      costForProvider: () => {
        calls += 1;
        return 10;
      },
    },
    today,
    month,
  });
  assert.equal(view.length, 2);
  assert.equal(calls, 2, 'two periods for one provider, cached across its two profiles');
});
