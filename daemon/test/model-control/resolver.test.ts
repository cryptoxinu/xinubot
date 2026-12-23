import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextPolicy, ModelRef } from '../../src/model-control/contracts.ts';
import { resolve } from '../../src/model-control/resolver.ts';
import { InMemorySelectionStore } from '../../src/model-control/store.ts';
import { allowProviders, allowUnlessRestricted } from '../support/fake-model-control.ts';

const policy: ContextPolicy = { spaces: ['home'], dataClass: 'personal', private: false };
const sonnet: ModelRef = { provider: 'anthropic', model: 'claude-sonnet-5-6' };
const gpt: ModelRef = { provider: 'openai', model: 'gpt-6-3' };

test('model-control.resolve.scope: the narrowest scope with a choice wins, and the reason names it', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'fixed' } },
    { key: { kind: 'bot', id: 'assistant', role: 'talk' }, choice: { refs: [sonnet], mode: 'fixed' } },
  ]);
  const r = resolve(
    { role: 'talk', scopes: [{ kind: 'bot', id: 'assistant' }, { kind: 'everyone' }], policy },
    { store, allowed: allowProviders(['anthropic', 'openai']) },
  );
  assert.equal(r.from, 'bot');
  assert.deepEqual(r.chain, [sonnet]);
  assert.match(r.why, /this bot/);
});

test('model-control.resolve.scope: with no narrow choice it falls back to everyone, then to none', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [gpt], mode: 'balanced' } },
  ]);
  const r = resolve(
    { role: 'talk', scopes: [{ kind: 'bot', id: 'assistant' }, { kind: 'everyone' }], policy },
    { store, allowed: allowProviders(['openai']) },
  );
  assert.equal(r.from, 'everyone');
  assert.equal(r.mode, 'balanced');
  assert.deepEqual(r.chain, [gpt]);

  const empty = resolve(
    { role: 'vision', scopes: [{ kind: 'bot', id: 'assistant' }, { kind: 'everyone' }], policy },
    { store, allowed: allowProviders(['openai']) },
  );
  assert.deepEqual(empty.chain, []);
  assert.match(empty.why, /no model choice is set/);
});

test('model-control.resolve.policy: the policy filter runs first; a forbidden provider is never offered', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'bot', id: 'assistant', role: 'talk' }, choice: { refs: [sonnet, gpt], mode: 'fixed' } },
  ]);
  const only = resolve(
    { role: 'talk', scopes: [{ kind: 'bot', id: 'assistant' }], policy },
    { store, allowed: allowProviders(['openai']) },
  );
  assert.deepEqual(only.chain, [gpt], 'anthropic is filtered out, openai remains');

  const restricted = resolve(
    {
      role: 'talk',
      scopes: [{ kind: 'bot', id: 'assistant' }],
      policy: { ...policy, dataClass: 'restricted' },
    },
    { store, allowed: allowUnlessRestricted },
  );
  assert.deepEqual(restricted.chain, []);
  assert.match(restricted.why, /no provider .* may see restricted/);
});
