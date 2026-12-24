import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelChoice } from '../../src/model-control/module.ts';
import type { Resolved } from '../../src/model-control/types.ts';
import type { ModelRef } from '../../src/models/types.ts';
import type { PromptSources } from '../../src/prompt/types.ts';
import type { Store } from '../../src/store/index.ts';
import { modelResolver } from '../../src/runtime/resolve-models.ts';

const ref = (model: string, profile?: string): ModelRef => ({
  provider: 'anthropic',
  model,
  ...(profile === undefined ? {} : { profile }),
});

/** A sources stub whose one bot has a configured primary, fallback and writing model. */
const sources = (): PromptSources =>
  ({
    bot: () =>
      Promise.resolve({
        soul: '',
        voiceCard: '',
        model: { primary: ref('sonnet'), fallback: [ref('haiku')], writing: ref('opus') },
      }),
  }) as unknown as PromptSources;

/** A store whose `threads.model_choice` is whatever the test seeds. */
const store =
  (modelChoice: string | null) =>
  (): Store =>
    ({
      readTx: (fn: (r: unknown) => unknown) =>
        fn({ prepare: () => ({ get: () => (modelChoice === null ? undefined : { model_choice: modelChoice }) }) }),
    }) as unknown as Store;

/** A ModelChoice whose resolve returns a canned outcome, ignoring its input. */
const choice = (resolved: Resolved): ModelChoice =>
  ({ store: undefined as never, resolve: () => resolved }) as ModelChoice;

const scope = { bot: 'ada', threadId: 'thr_1', space: 'work' };

test('resolve-models: an L40 "ok" choice replaces the bot-configured chain', async () => {
  const resolved: Resolved = {
    outcome: 'ok',
    chain: [ref('opus', 'plan'), ref('sonnet', 'key')],
    mode: 'fixed',
    from: 'thread',
    why: 'the thread choice',
  };
  const resolve = modelResolver({
    store: store(null),
    sources,
    control: () => null,
    choice: () => choice(resolved),
  });
  assert.deepEqual(await resolve('talk', scope), [ref('opus', 'plan'), ref('sonnet', 'key')]);
});

test('resolve-models: a "none" outcome falls back to the bot-configured chain', async () => {
  const resolved: Resolved = { outcome: 'none', chain: [], mode: 'fixed', from: 'everyone', why: 'none set' };
  const resolve = modelResolver({
    store: store(null),
    sources,
    control: () => null,
    choice: () => choice(resolved),
  });
  // No writing flag: primary then fallback, as bot config says.
  assert.deepEqual(await resolve('talk', scope), [ref('sonnet'), ref('haiku')]);
});

test('resolve-models: a "not_allowed" / "exhausted" choice also falls back (the bot stays alive)', async () => {
  for (const outcome of ['not_allowed', 'exhausted'] as const) {
    const resolved: Resolved = { outcome, chain: [], mode: 'fixed', from: 'thread', why: outcome };
    const resolve = modelResolver({
      store: store(null),
      sources,
      control: () => null,
      choice: () => choice(resolved),
    });
    assert.deepEqual(await resolve('talk', scope), [ref('sonnet'), ref('haiku')], outcome);
  }
});

test('resolve-models: without the L40 port the writing flag still bumps talk to the writing model', async () => {
  const resolve = modelResolver({ store: store('writing'), sources, control: () => null });
  // writing flag → write_out → writing model first, then primary, then fallback.
  assert.deepEqual(await resolve('talk', scope), [ref('opus'), ref('sonnet'), ref('haiku')]);
});
