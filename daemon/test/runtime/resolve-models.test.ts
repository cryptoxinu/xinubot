import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelChoice } from '../../src/model-control/module.ts';
import type { Resolved } from '../../src/model-control/types.ts';
import type { Choice, ModelControl, ModelRef, Skipped } from '../../src/models/types.ts';
import type { PromptSources } from '../../src/prompt/types.ts';
import type { Store } from '../../src/store/index.ts';
import { firstInUse } from '../../src/runtime/alone-chain.ts';
import { modelPicker } from '../../src/runtime/resolve-models.ts';

const ref = (model: string, profile?: string): ModelRef => ({
  ...{ provider: 'anthropic', model },
  ...(profile === undefined ? {} : { profile }),
});
/** One bot that is set up with a first model, one behind it, and one for writing. */
const sources = (): PromptSources =>
  ({
    bot: () =>
      Promise.resolve({
        ...{ soul: '', voiceCard: '' },
        model: { primary: ref('sonnet'), fallback: [ref('haiku')], writing: ref('opus') },
      }),
  }) as unknown as PromptSources;
const base: Resolved = {
  ...{
    outcome: 'ok',
    chain: [],
    chosen: [],
    role: 'talk',
    mode: 'fixed',
    from: 'thread',
    why: '',
    skipped: [],
  },
};
/** A bot that is kept to no agent. */
const FREE = { mayAsk: () => true, isKept: () => false };
/** A talk whose switch to the model for writing stands like this. */
const store = (switched: string | null) => () =>
  ({
    readTx: (fn: (r: unknown) => unknown) =>
      fn({ prepare: () => ({ get: () => ({ model_choice: switched }) }) }),
  }) as unknown as Store;
const pick = (found?: Partial<Resolved>, switched: string | null = null) =>
  modelPicker({
    ...{ store: store(switched), sources, control: () => null },
    choice: () =>
      found === undefined
        ? null
        : ({ ...FREE, resolve: () => ({ ...base, ...found }) } satisfies Pick<
            ModelChoice,
            'resolve' | 'mayAsk' | 'isKept'
          > as unknown as ModelChoice),
  });
const scope = { bot: 'ada', threadId: 'thr_1', space: 'work' };
const [plan, key] = [ref('opus', 'plan'), ref('sonnet', 'key')];

test('resolve-models: what was chosen is asked in its order, and only the first was meant', async () => {
  const found = await pick({ chain: [plan, key], chosen: [plan] })('talk', scope);
  assert.deepEqual(found, { chain: [plan, key], wanted: [plan] });
});

test('resolve-models: of those that take turns each was meant', async () => {
  const found = await pick({ chain: [plan, key], chosen: [plan, key], mode: 'balanced' })('talk', scope);
  assert.deepEqual(found.wanted, [plan, key]);
});

test('resolve-models: a choice that cannot be used now is not swapped for what the bot is set up with', async () => {
  for (const outcome of ['not_allowed', 'exhausted'] as const)
    assert.deepEqual((await pick({ outcome, chain: [plan], chosen: [plan] })('talk', scope)).chain, [plan]);
});

test('resolve-models: with nothing chosen, or without that part, the bot has what it is set up with', async () => {
  for (const found of [undefined, { outcome: 'none' } as const]) {
    const expected = { chain: [ref('sonnet'), ref('haiku')], wanted: [] };
    assert.deepEqual(await pick(found)('talk', scope), expected);
  }
  assert.deepEqual((await pick()('write_out', scope)).chain, [ref('opus'), ref('sonnet'), ref('haiku')]);
});

test('resolve-models: for pictures only what was chosen for pictures', async () => {
  assert.deepEqual((await pick({ chain: [plan], chosen: [plan] })('vision', scope)).chain, []);
  const found = await pick({ chain: [key, plan], chosen: [key], role: 'vision' })('vision', scope);
  assert.deepEqual(found, { chain: [key], wanted: [key] });
});

test('resolve-models: without that part the switch of a talk to the model for writing still counts', async () => {
  const found = await pick(undefined, 'writing')('talk', scope);
  assert.deepEqual(found.chain, [ref('opus'), ref('sonnet'), ref('haiku')]);
});

const control = {
  profiles: () => [
    { provider: 'anthropic', profile: 'plan', kind: 'plan_login' },
    { provider: 'anthropic', profile: 'key', kind: 'endpoint' },
  ],
  choices: (chain: ModelRef[]) => chain.map((r) => ({ ref: r })),
} as unknown as ModelControl;
/** What a run of this kind is given for its talk. */
const forRun = (
  run: { attended: 0 | 1; parent_id?: string; automation?: string },
  found: Partial<Resolved> = { chain: [plan, key], chosen: [plan] },
) => {
  const row = { id: 'run_1', root_id: 'run_1', needs: null, link_tools: null, ...run };
  return modelPicker({
    sources,
    control: () => control,
    choice: () => ({ ...FREE, resolve: () => ({ ...base, ...found }) }) as unknown as ModelChoice,
    store: () =>
      ({
        readTx: (fn: (r: unknown) => unknown) => fn({ prepare: () => ({ get: () => row }) }),
      }) as unknown as Store,
  })('talk', { ...scope, id: 'run_1' });
};

test('models.first_in_use: one that is refused beside a paused one does not stand there without it', () => {
  const as = (profile: string, why?: Skipped['why']): Choice => {
    const own = ref('opus', profile);
    return { ref: own, ...(why === undefined ? {} : { skipped: { ref: own, why, detail: '' } }) };
  };
  const first = (...all: Choice[]): string | undefined => firstInUse(all)?.profile;
  assert.equal(first(as('a', 'paused'), as('b')), 'b');
  assert.equal(first(as('a', 'auth'), as('b', 'policy')), 'a');
  assert.equal(first(as('a', 'paused'), as('b', 'policy')), 'a');
  assert.equal(first(as('a', 'paused'), as('b', 'paused')), undefined);
});

test('plan.unattended: what nobody waits for is never asked of the plan of the owner', async () => {
  assert.deepEqual((await forRun({ attended: 1 })).chain, [plan, key]);
  for (const run of [
    { attended: 0 },
    { attended: 0, automation: 'morning' },
    { attended: 1, parent_id: 'run_0' },
  ] as const)
    assert.deepEqual(await forRun(run), { chain: [key], wanted: [] });
});

test('automatic.unattended: what nobody waits for says too why Automatic chose its model', async () => {
  const automatic = { work: 'middle', because: 'this runs by itself' } as const;
  const found: Partial<Resolved> = { mode: 'automatic', chain: [plan, key], chosen: [plan], automatic };
  for (const run of [{ attended: 0 }, { attended: 1, parent_id: 'run_0' }] as const)
    assert.deepEqual(await forRun(run, found), { chain: [key], wanted: [], automatic });
});

test('kept.unattended: a bot that is kept to a plan says why nobody does such work, and a paid one is not asked', async () => {
  const kept: Partial<Resolved> = { chain: [plan], chosen: [plan], isKept: true };
  const row = { id: 'run_1', root_id: 'run_1', needs: null, link_tools: null, attended: 0 };
  const picked = (isCovered: boolean) =>
    modelPicker({
      ...{ sources, control: () => control, leaveCovers: () => isCovered },
      choice: () =>
        ({
          ...{ mayAsk: (_: string, r: ModelRef) => r.profile === 'plan', isKept: () => true },
          resolve: () => ({ ...base, ...kept }),
        }) as unknown as ModelChoice,
      store: () =>
        ({
          readTx: (fn: (r: unknown) => unknown) => fn({ prepare: () => ({ get: () => row }) }),
        }) as unknown as Store,
    })('talk', { ...scope, id: 'run_1' });
  const alone = await picked(false);
  assert.deepEqual(alone.chain, []);
  assert.match(alone.why ?? '', /nothing that you have signed lets this work use it without you/);
  const covered = await picked(true);
  assert.deepEqual([covered.chain, covered.why], [[plan], undefined]);
});
