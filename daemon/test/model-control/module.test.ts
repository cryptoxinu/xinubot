/**
 * The model-control module's installed switching order (`chosenOrder`): Fixed by default, Balanced when the owner has
 * set any everyone-level choice to `balanced`, read fresh on every request.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chosenOrder, type OrderDeps } from '../../src/model-control/module.ts';
import { InMemorySelectionStore } from '../../src/model-control/store.ts';
import type { Choice, ContextPolicy, ModelRef, ProfileState } from '../../src/models/types.ts';

const ref = (profile: string): ModelRef => ({ provider: 'anthropic', model: 'sonnet', profile });
const policy: ContextPolicy = { spaces: ['work'], dataClass: 'work', private: false };

/** Two usable profiles with different credit room; `choices` just writes each chain entry out unchanged. */
function deps(): OrderDeps {
  const profiles: ProfileState[] = [
    {
      provider: 'anthropic',
      profile: 'small',
      kind: 'endpoint',
      state: 'ok',
      usable: true,
      creditLeftMicro: 100,
    },
    {
      provider: 'anthropic',
      profile: 'big',
      kind: 'endpoint',
      state: 'ok',
      usable: true,
      creditLeftMicro: 900,
    },
  ];
  return {
    profiles: () => profiles,
    choices: (chain): Choice[] => chain.map((r) => ({ ref: r })),
  };
}

const run = (store: InMemorySelectionStore): readonly ModelRef[] => {
  const out = chosenOrder(() => store, deps())([ref('small'), ref('big')], { policy });
  return 'refs' in out ? out.refs : out;
};

test('model-control.module: with no everyone choice the order is Fixed (input order kept)', () => {
  assert.deepEqual(run(new InMemorySelectionStore()), [ref('small'), ref('big')]);
});

test('model-control.module: an everyone "balanced" choice switches the order to Balanced (most room first)', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: { refs: [ref('small')], mode: 'balanced' } },
  ]);
  assert.deepEqual(run(store), [ref('big'), ref('small')]);
});

test('model-control.module: the mode is read per request, so clearing it returns to Fixed', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'background' }, choice: { refs: [ref('small')], mode: 'balanced' } },
  ]);
  assert.deepEqual(run(store), [ref('big'), ref('small')]);
  store.everyone('background', null); // clear it
  assert.deepEqual(run(store), [ref('small'), ref('big')]);
});
