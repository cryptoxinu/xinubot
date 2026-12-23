import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextPolicy, ModelRef } from '../../src/model-control/contracts.ts';
import { resolve } from '../../src/model-control/resolver.ts';
import { InMemorySelectionStore } from '../../src/model-control/store.ts';
import {
  FakeModelControl,
  allowProviders,
  allowUnlessRestricted,
  modelInfo,
  profileState,
} from '../support/fake-model-control.ts';

const policy: ContextPolicy = { spaces: ['home'], dataClass: 'personal', private: false };
const sonnet: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5-6', profile: 'plan' };
const gpt: ModelRef = { provider: 'openai', model: 'gpt-6-3', profile: 'o1' };

const okControl = (over: Parameters<typeof profileState>[0][] = []) =>
  new FakeModelControl(
    over.length > 0
      ? over.map(profileState)
      : [
          profileState({ provider: 'anthropic', profile: 'plan' }),
          profileState({ provider: 'openai', profile: 'o1' }),
        ],
    { models: { plan: [modelInfo('anthropic', 'claude-sonnet-5-6', ['images'])] } },
  );

test('model-control.resolve.scope: the narrowest scope with a choice wins, regardless of caller input', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
    { key: { kind: 'bot', id: 'assistant', role: 'talk' }, choice: { refs: [sonnet], mode: 'fixed' } },
  ]);
  const r = resolve(
    { role: 'talk', scopeIds: { bot: 'assistant' }, policy },
    { store, allowed: allowProviders(['anthropic', 'openai']), control: okControl() },
  );
  assert.equal(r.outcome, 'ok');
  assert.equal(r.from, 'bot');
  assert.deepEqual(r.chain, [sonnet]);
  assert.match(r.why, /this bot/);
});

test('model-control.resolve.scope: a space pin beats everyone even though everyone is passed too (one fixed order)', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
    { key: { kind: 'space', id: 'home', role: 'talk' }, choice: { refs: [sonnet], mode: 'fixed' } },
  ]);
  const r = resolve(
    { role: 'talk', scopeIds: { space: 'home' }, policy },
    { store, allowed: allowProviders(['anthropic', 'openai']), control: okControl() },
  );
  assert.equal(r.from, 'space', 'space is narrower than everyone in the one fixed order');
  assert.deepEqual(r.chain, [sonnet]);
});

test('model-control.resolve.outcome: none, not_allowed and exhausted are told apart', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'bot', id: 'assistant', role: 'talk' }, choice: { refs: [sonnet], mode: 'fixed' } },
  ]);
  const none = resolve(
    { role: 'talk', scopeIds: { bot: 'other' }, policy },
    { store, allowed: allowProviders(['anthropic']), control: okControl() },
  );
  assert.equal(none.outcome, 'none');

  const notAllowed = resolve(
    { role: 'talk', scopeIds: { bot: 'assistant' }, policy: { ...policy, dataClass: 'restricted' } },
    { store, allowed: allowUnlessRestricted, control: okControl() },
  );
  assert.equal(notAllowed.outcome, 'not_allowed');
  assert.match(notAllowed.why, /no provider .* may see restricted/);

  const exhausted = resolve(
    { role: 'talk', scopeIds: { bot: 'assistant' }, policy },
    {
      store,
      allowed: allowProviders(['anthropic']),
      control: okControl([{ provider: 'anthropic', profile: 'plan', state: 'cooling' }]),
    },
  );
  assert.equal(exhausted.outcome, 'exhausted');
  assert.ok((exhausted.skipped ?? []).some((s) => s.why === 'cooling'));
});

test('model-control.resolve.vision: with no vision choice it falls back to the talk choice, models that can see', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'bot', id: 'assistant', role: 'talk' }, choice: { refs: [sonnet, gpt], mode: 'fixed' } },
  ]);
  const r = resolve(
    { role: 'vision', scopeIds: { bot: 'assistant' }, policy },
    { store, allowed: allowProviders(['anthropic', 'openai']), control: okControl() },
  );
  assert.equal(r.outcome, 'ok');
  assert.deepEqual(r.chain, [sonnet], 'only the image-capable talk model is kept for vision');
  assert.match(r.why, /from the talking choice/);

  const blind = resolve(
    { role: 'vision', scopeIds: { bot: 'assistant' }, policy },
    {
      store,
      allowed: allowProviders(['openai']),
      control: new FakeModelControl([profileState({ provider: 'openai', profile: 'o1' })], {
        models: { o1: [modelInfo('openai', 'gpt-6-3', [])] },
      }),
    },
  );
  assert.equal(blind.outcome, 'none');
});
