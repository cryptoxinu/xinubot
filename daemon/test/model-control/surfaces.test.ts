import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRef, Resolved } from '../../src/model-control/contracts.ts';
import { formatMicro, renderProfiles, renderResolved, renderUsage } from '../../src/model-control/cli.ts';
import { modelPickerCard } from '../../src/model-control/model-command.ts';

const sonnet: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5-6', profile: 'plan' };
const gpt: ModelRef = { provider: 'openai', model: 'gpt-6-3' };

test('model-control.cli: formats money, profiles, the resolved choice and usage without any secret', () => {
  assert.equal(formatMicro(1_234_500), '$1.23');
  assert.deepEqual(renderProfiles([{ provider: 'anthropic', profile: 'plan', state: 'ok' }]), [
    'anthropic/plan  [ok]  no limit reported',
  ]);
  const resolved: Resolved = {
    chain: [sonnet, gpt],
    mode: 'fixed',
    from: 'bot',
    why: 'talking: anthropic/claude-sonnet-5-6 via plan (this bot)',
  };
  const lines = renderResolved(resolved);
  assert.equal(lines[0], resolved.why);
  assert.match(lines[2]!, /anthropic\/claude-sonnet-5-6 via plan -> openai\/gpt-6-3/);
  const usage = renderUsage([
    {
      provider: 'ambient',
      profile: 'am1',
      state: 'ok',
      creditLeftMicro: 2_000_000,
      providerCostTodayMicro: 1_000_000,
      providerCostMonthMicro: 5_000_000,
      perProfileCost: 'not_available',
    },
  ]);
  assert.match(usage[0]!, /ambient\/am1/);
  assert.match(usage[0]!, /\$2\.00 credit left/);
  assert.match(usage[0]!, /per-profile cost not available/);
});

test('model-control.card: the /model picker lists only allowed refs and adds change-for-everyone at the top scope', () => {
  const resolved: Resolved = {
    chain: [gpt],
    mode: 'fixed',
    from: 'everyone',
    why: 'talking: openai/gpt-6-3 (everyone)',
  };
  const card = modelPickerCard({ role: 'talk', scope: 'everyone', resolved, allowed: [gpt, sonnet] });
  assert.equal(card.kind, 'model_picker');
  assert.deepEqual(card.actions, ['set', 'change_for_everyone']);
  assert.deepEqual(
    card.options.map((o) => o.ref),
    [gpt, sonnet],
  );

  const perBot = modelPickerCard({ role: 'talk', scope: 'bot', resolved, allowed: [gpt] });
  assert.deepEqual(perBot.actions, ['set'], 'change-for-everyone is only on the everyone scope');
});
