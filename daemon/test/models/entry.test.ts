import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { registerPlanDoor } from '../../src/models/plan-door.ts';
import { checkEntry, entryWith, entryWithout, givesTo } from '../../src/models/entry.ts';
import type { Profile } from '../../src/models/profiles.ts';
import { fakeModule } from '../support/fake-start.ts';
import { modelLab } from '../support/model-lab.ts';

const ID = `acc_${'0'.repeat(25)}1`;
const KEY: Profile = {
  ...{ kind: 'endpoint', provider: 'cloud', profile: ID, wire: 'openai_compatible' },
  ...{ baseUrl: 'https://models.example/v1', auth: 'api_key', keyName: 'provider.cloud' },
  ...{ models: [], allowance: null, paused: false, signInLost: false, rev: 1, binding: 1 },
};
const YES = { [ID]: { at: 'https://models.example/v1', outputUpTo: 30 } };

test('entry.with: what the owner says of one sign-in is put into the entry, and all else stays', () => {
  const fresh = entryWith(undefined, KEY, 'work', { every: true, models: [] });
  assert.deepEqual(fresh, {
    ...{ slug: 'cloud', kind: 'model', trains: 'unknown', dataClasses: ['public', 'work'] },
    ...{ profiles: { [ID]: true }, models: [], everyModel: YES },
  });
  const before = {
    ...{ ...fresh, trains: 'no', checkedAt: '2026-12-01', dataClasses: ['public'] },
    models: [{ model: 'big', role: 'primary' }, { model: 'small' }],
  };
  const marked = entryWith(before, KEY, 'work', { models: ['small', 'new'], automatic: true });
  assert.deepEqual(marked, {
    ...before,
    models: [
      { model: 'big', role: 'primary' },
      { model: 'small', automatic: true },
      { model: 'new', automatic: true },
    ],
  });
  const named = entryWith(marked, KEY, 'work', { every: false, models: ['small'], automatic: false });
  assert.deepEqual(named['models'], [{ model: 'small' }]);
  assert.deepEqual(named['everyModel'], { [ID]: null });
  const plan: Profile = {
    ...{ kind: 'plan_login', runtime: 'claude', provider: 'cloud', profile: ID, models: [] },
    ...{ allowance: null, paused: false, signInLost: false, rev: 1, binding: 1 },
  };
  const onPlan = entryWith(undefined, plan, 'personal', { models: [], every: true, noExtraUseAt: 7 });
  const said = { plan: true, overage: false, account: ID, at: 7 };
  assert.deepEqual(onPlan['billing'], said);
  const later = entryWith(onPlan, plan, 'personal', { models: ['one'] });
  assert.deepEqual(later['billing'], said, 'a yes to something else is no new word about what is paid');
  assert.deepEqual(onPlan['everyModel'], { [ID]: { at: 'plan:claude', outputUpTo: 30 } });

  // What was said of training was said of the account before, so a new word on what is paid ends it.
  const both = { models: [], trainsNot: true, noExtraUseAt: 7 };
  const signed = entryWith(undefined, plan, 'personal', both);
  assert.equal(signed['trains'], 'no');
  assert.equal(entryWith(signed, plan, 'personal', { models: ['one'] })['trains'], 'no');
  assert.equal(entryWith(signed, plan, 'personal', { models: [], noExtraUseAt: 8 })['trains'], 'unknown');
  assert.equal(entryWith(signed, plan, 'personal', { ...both, noExtraUseAt: 8 })['trains'], 'no');
  assert.equal(entryWith(signed, plan, 'personal', { models: [], trainsNot: false })['trains'], 'unknown');
});

test('entry.without: a space that is turned off says no to this sign-in, and keeps what it says of others', () => {
  const other = `acc_${'0'.repeat(25)}2`;
  const before = {
    ...entryWith(undefined, KEY, 'work', { every: true, models: ['big'], trainsNot: true }),
    profiles: { [ID]: true, [other]: true },
  };
  assert.deepEqual(entryWithout(before, KEY), {
    ...before,
    ...{ profiles: { [ID]: false, [other]: true }, everyModel: { [ID]: null } },
  });
  const gives = (value: JsonObject) => ['personal', 'work'].map((space) => givesTo(value, space, ID));
  assert.deepEqual(gives(before), [true, true]);
  assert.deepEqual(gives({ kind: 'model' }), [true, false], 'Personal may where nothing is said');
  assert.deepEqual(gives(entryWithout({ kind: 'model' }, KEY)), [false, false]);
});

test('entry.check: a yes for every model that says no place or no price is not put before the owner', () => {
  const good: JsonObject[] = [{}, { everyModel: {} }, { everyModel: { [ID]: null } }, { everyModel: YES }];
  for (const v of good) assert.doesNotThrow(() => checkEntry(v), JSON.stringify(v));
  const bad: JsonObject[] = [
    ...[{ everyModel: true }, { everyModel: [] }, { everyModel: { [ID]: true } }],
    ...[{ everyModel: { [ID]: { at: '', outputUpTo: 30 } } }, { everyModel: { [ID]: { at: 'x' } } }],
    { everyModel: { [ID]: { at: 'x', outputUpTo: Number.POSITIVE_INFINITY } } },
  ];
  for (const v of bad) assert.throws(() => checkEntry(v), { code: 'invalid_argument' }, JSON.stringify(v));
});

test('plan.assumed: a limit that the program of a plan does not tell is a low one of our own, and marked as that', async (t) => {
  const told = { efforts: [], takesImages: false };
  const door = fakeModule('door', {
    wire: () =>
      registerPlanDoor({
        ...{ runtime: 'claude', program: () => ({ step: 'ready' }), install: () => undefined },
        signIn: () => ({ step: 'signed_in' }),
        ...{
          start: () => Promise.resolve(),
          cancel: () => Promise.resolve(),
          stop: () => Promise.resolve(),
          signOut: () => Promise.resolve(),
          forget: () => Promise.resolve(),
          removeBy: '',
        },
        models: () => [
          { ...told, id: 'whole', contextTokens: 300_000, maxOutputTokens: 64_000 },
          { ...told, id: 'half', contextTokens: 300_000 },
          { ...told, id: 'little-1' },
        ],
        ...{ room: () => null, training: { ask: '', where: '' }, unasked: '' },
      }),
  });
  const checked = { on: '2026-12-01', sources: [] };
  const list = {
    vendors: [
      {
        ...{ wire: 'anthropic' as const, hosts: [], plans: ['claude'], models: [] },
        families: [{ word: 'little', strength: 'small' as const, goodFor: 'Quick questions' }],
        ...{ limitsFrom: checked, pricesFrom: checked },
      },
    ],
  };
  const lab = await modelLab(t, { models: [], turns: [] }, { list, modules: [door] });
  const models = [{ id: 'other', contextTokens: 1, maxOutputTokens: 1, capabilities: [] }];
  const provider = { slug: 'plan', kind: 'plan_login', runtime: 'claude', models };
  lab.f.store?.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'provider', 'My plan', 'ok', 0, 1, 1, 1, ?, 0)`,
      )
      .run([ID, JSON.stringify({ provider })]),
  );
  assert.deepEqual(
    lab.host
      .port('modelControl')
      .models(ID)
      .map((m) => [m.model, m.contextTokens, m.maxOutputTokens, m.assumed]),
    [
      ['whole', 300_000, 64_000, undefined],
      ['half', 300_000, 16_000, ['maxOutputTokens']],
      ['little-1', 128_000, 8_000, ['contextTokens', 'maxOutputTokens']],
    ],
  );
});
