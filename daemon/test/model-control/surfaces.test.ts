import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateModelPickerCard } from '@xinu/proto/validators';
import type { ModelRef } from '../../src/models/types.ts';
import type { Resolved } from '../../src/model-control/types.ts';
import { formatMicro, renderProfiles, renderResolved, renderUsage } from '../../src/model-control/cli.ts';
import { modelPickerCard } from '../../src/model-control/model-command.ts';
import { profileState } from '../support/fake-model-control.ts';

const sonnet: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5-6', profile: 'plan' };
const gpt: ModelRef = { provider: 'openai', model: 'gpt-6-3' };

test('model-control.cli: formats money, profiles, the resolved choice and usage without any secret', () => {
  assert.equal(formatMicro(1_234_500), '$1.23');
  assert.deepEqual(renderProfiles([profileState({ provider: 'anthropic', profile: 'plan' })]), [
    'anthropic/plan  [ok]  no limit reported',
  ]);
  const resolved: Resolved = {
    outcome: 'ok',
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
      sharedCreditLeftMicro: 1_500_000,
      providerCostTodayMicro: 1_000_000,
      providerCostMonthMicro: 5_000_000,
      perProfileCost: 'not_available',
    },
  ]);
  assert.match(usage[0]!, /ambient\/am1/);
  assert.match(usage[0]!, /\$2\.00 credit left/);
  assert.match(usage[0]!, /\$1\.50 shared across the provider/);
  assert.match(usage[0]!, /per-profile cost not available/);
});

test('model-control.cli: a non-ok outcome prints its reason and the skipped entries, not a chain', () => {
  const exhausted: Resolved = {
    outcome: 'exhausted',
    chain: [],
    mode: 'fixed',
    from: 'bot',
    why: 'every profile for talking (this bot) is used up right now',
    skipped: [{ ref: sonnet, why: 'quota', detail: 'plan is quota' }],
  };
  const lines = renderResolved(exhausted);
  assert.equal(lines[0], exhausted.why);
  assert.match(lines[1]!, /anthropic\/claude-sonnet-5-6 via plan: quota/);
  assert.ok(!lines.some((l) => l.startsWith('chain:')), 'no chain line when there is nothing to run');
});

test('model-control.card: the /model picker lists only allowed refs and adds change-for-everyone at the top scope', () => {
  const resolved: Resolved = {
    outcome: 'ok',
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

  // The body (the card minus its kind) is a valid `model_picker` body under the generated proto schema.
  const body: Record<string, unknown> = { ...card };
  delete body['kind'];
  assert.ok(validateModelPickerCard(body), JSON.stringify(validateModelPickerCard.faults));
});
