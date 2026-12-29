import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContentBlock, Effort, ModelRef } from '../../src/models/types.ts';
import { effortFor } from '../../src/models/chain.ts';
import { sharesAllowance } from '../../src/models/switch-policy.ts';
import { type Lab, errorOf, refOf, textOf, until, user } from '../support/model-lab.ts';
import { ONE, TWO, fails, says, settings, twoProviders } from '../support/two-providers.ts';

const stateOf = (lab: Lab, profile: string) =>
  lab.host
    .port('modelControl')
    .profiles()
    .find((p) => p.profile === profile);
const healthOf = (lab: Lab) => lab.host.port('modelControl').health();
const at = (ref: ModelRef, profile: string): ModelRef => ({ ...ref, profile });

test('profiles.default: without a profile the first one in use answers, with its own key and address', async (t) => {
  const lab = await twoProviders(t, [says('a'), says('b'), says('c')]);
  const second = lab.profile('one', 'anthropic', { models: [settings('strong')] });
  await lab.ready();
  assert.equal(refOf(await lab.ask({ chain: [ONE] }))?.profile, lab.first);
  assert.equal(refOf(await lab.ask({ chain: [at(ONE, second)] }))?.profile, second);
  lab.f.store?.tx((tx) => tx.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([lab.first]));
  assert.equal(refOf(await lab.ask({ chain: [ONE] }))?.profile, second);
  assert.deepEqual(
    lab.script.seen.map((s) => s.key),
    [lab.key(lab.first), lab.key(second), lab.key(second)],
  );
  assert.equal(errorOf(await lab.ask({ chain: [at(ONE, lab.first)] }))?.code, 'provider_auth');
  assert.equal(stateOf(lab, lab.first)?.state, 'paused');
  assert.equal(lab.gate.before_[1]?.ref.profile, second);
});

test('profiles.quota: an empty account moves to the next profile with a limit of its own, and no entry on it is tried again', async (t) => {
  const lab = await twoProviders(t, [
    fails({ code: 'provider_quota' }),
    says('from the second'),
    says('two', 'main'),
  ]);
  const second = lab.profile('one', 'anthropic', {
    ...{ models: [settings('strong'), settings('other')], allowance: 'own' },
  });
  lab.name(lab.first, 'team');
  await lab.ready();
  const chain = [at(ONE, lab.first), at({ ...ONE, model: 'strong' }, lab.first), at(ONE, second), TWO];
  const events = await lab.ask({ chain });
  assert.deepEqual([textOf(events), refOf(events)?.profile], ['from the second', second]);
  assert.equal(lab.server.calls().length, 2);
  assert.equal(stateOf(lab, lab.first)?.state, 'quota');
  assert.equal(stateOf(lab, lab.first)?.until, lab.clock.now() + 15 * 60_000);
  assert.equal(stateOf(lab, second)?.state, 'ok');
  assert.ok(healthOf(lab).some((h) => h.state === 'quota' && h.component === `one/${lab.first}`));
  assert.equal(textOf(await lab.ask({ chain: [at(ONE, lab.first), TWO] })), 'two');
  assert.equal(errorOf(await lab.ask({ chain: [at(ONE, lab.first)] }))?.code, 'provider_quota');
  lab.script.check();
});

test('profiles.rate_limit: a limit cools the profile; an outage cools the vendor for all its profiles', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'provider_capacity' }), says('second')]);
  const second = lab.profile('one', 'anthropic', { models: [settings('strong')], allowance: 'own' });
  lab.name(lab.first, 'team');
  await lab.ready();
  const both = [at(ONE, lab.first), at(ONE, second)];
  assert.equal(textOf(await lab.ask({ chain: both })), 'second');
  assert.deepEqual([stateOf(lab, lab.first)?.state, stateOf(lab, second)?.state], ['cooling', 'ok']);
  await lab.clock.advance(60_000);
  lab.script.add(fails({ code: 'provider_capacity', status: 529 }), says('two', 'main'));
  assert.equal(textOf(await lab.ask({ chain: [...both, TWO] })), 'two');
  assert.deepEqual([stateOf(lab, lab.first)?.state, stateOf(lab, second)?.state], ['cooling', 'cooling']);
  assert.equal(stateOf(lab, lab.second)?.state, 'ok');
  lab.script.check();
});

test('profiles.state: quota left, reset, credit and a lost sign-in are told for each profile', async (t) => {
  const lab = await twoProviders(t, [says('a'), fails({ code: 'provider_auth' }), says('c')]);
  await lab.ready();
  const reset = new Date(lab.clock.now() + 90_000).toISOString();
  lab.server.headers = {
    ...{ 'anthropic-ratelimit-requests-remaining': '7', 'anthropic-ratelimit-tokens-remaining': '1200' },
    'anthropic-ratelimit-tokens-reset': reset,
  };
  await lab.route('POST /prices', {
    ...{
      clientOpId: 'op',
      entry: { kind: 'credit', provider: 'one', profile: lab.first, loadedMicro: 5_000_000 },
    },
  });
  await lab.ask({ chain: [ONE] });
  const s = stateOf(lab, lab.first);
  const now = lab.clock.now();
  assert.deepEqual(s?.quota, {
    ...{ requests: { left: 7, snapshot: true }, tokens: { left: 1200, resetsAt: now + 90_000 }, seenAt: now },
  });
  assert.equal(s?.creditLeftMicro, 5_000_000);
  await lab.ask({ chain: [ONE] });
  assert.equal(stateOf(lab, lab.first)?.state, 'sign_in_lost');
  assert.equal(stateOf(lab, lab.second)?.state, 'ok');
  // A key that works again ends it.
  await lab.ask({ chain: [ONE] });
  assert.equal(stateOf(lab, lab.first)?.state, 'ok');
  assert.deepEqual(healthOf(lab), []);
});

test('profiles.order: the part above may reorder a chain or leave entries out, and never adds one', async (t) => {
  const lab = await twoProviders(t, [says('two', 'main'), says('one', 'strong')]);
  await lab.ready();
  const control = lab.host.port('modelControl');
  control.orderChain((c) => [{ provider: 'one', model: 'stranger' }, ...c.toReversed()]);
  assert.equal(textOf(await lab.ask({ chain: [ONE, TWO] })), 'two');
  control.orderChain(() => {
    throw new Error('no');
  });
  assert.equal(textOf(await lab.ask({ chain: [ONE, TWO] })), 'one');
  control.orderChain(() => []);
  assert.ok(errorOf(await lab.ask({ chain: [ONE, TWO] })) !== undefined);
  assert.equal(lab.server.calls().length, 2);
});

test('profiles.effort: a level that a model lacks becomes the nearest below it', async (t) => {
  const has: Effort[] = ['low', 'high', 'max'];
  const table = {
    minimal: 'low',
    low: 'low',
    medium: 'low',
    high: 'high',
    xhigh: 'high',
    max: 'max',
  } as const;
  for (const [asked, got] of Object.entries(table)) assert.equal(effortFor(has, asked as Effort), got);
  assert.equal(effortFor([], 'high'), null);
  const lab = await twoProviders(t, [says('a')]);
  await lab.ready();
  await lab.ask({ chain: [ONE], effort: 'max' });
  assert.equal(lab.script.seen[0]?.effort, 'high');
});

test('profiles.vision: a request with a picture skips models that read none', async (t) => {
  const lab = await twoProviders(t, [says('two', 'main')], { models: { capabilities: ['cache'] } });
  const blind = lab.profile('one', 'anthropic', { models: [{ ...settings('strong'), capabilities: [] }] });
  await lab.ready();
  const { sha256 } = await lab.host.port('blobs').put(
    (async function* () {
      yield await Promise.resolve(Buffer.from('picture'));
    })(),
    {
      ...{ mediaType: 'image/png', origin: 'owner', maxBytes: 100 },
      labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
    },
  );
  const inside: ContentBlock[] = [{ type: 'image', blob: sha256, mediaType: 'image/png' }];
  const messages = [{ role: 'user' as const, content: [...inside, ...user('look').content] }];
  assert.equal(textOf(await lab.ask({ chain: [at(ONE, blind), TWO], messages })), 'two');
  assert.equal(errorOf(await lab.ask({ chain: [at(ONE, blind)], messages }))?.code, 'unsupported');
  assert.equal(lab.server.calls().length, 1);
});

test('profiles.retired: a model that the vendor no longer lists is reported and skipped, never replaced', async (t) => {
  const lab = await twoProviders(t, [
    says('two', 'main'),
    fails({ code: 'model_missing' }),
    says('two', 'main'),
  ]);
  const profile = lab.profile('one', 'anthropic', { models: [settings('gone')] });
  lab.allow('personal', 'one', { models: ['strong', 'gone'] });
  lab.price('one', 'gone', { input: 1, output: 1 });
  await lab.ready();
  const gone = at({ provider: 'one', model: 'gone' }, profile);
  const told = healthOf(lab).find((h) => h.state === 'retired');
  assert.equal(told?.component, `one/${profile}/gone`);
  const events = lab.f.store?.readEvents({ after: 0, limit: 100 }) ?? [];
  assert.ok(events.some((e) => e.type === 'health.changed' && JSON.stringify(e.payload).includes('retired')));
  assert.equal(textOf(await lab.ask({ chain: [gone, TWO] })), 'two');
  assert.equal(errorOf(await lab.ask({ chain: [gone] }))?.code, 'provider_error');
  assert.equal(lab.server.calls().length, 1);
  // One that the provider denies in an answer is reported too, and its catalogue is read again.
  await lab.clock.advance(61_000);
  const before = lab.server.requests.filter((r) => r.method === 'GET').length;
  assert.equal(textOf(await lab.ask({ chain: [ONE, TWO] })), 'two');
  await until('the catalogue', () => lab.server.requests.filter((r) => r.method === 'GET').length > before);
  lab.script.check();
});

test('profiles.retired: an answer that holds no list retires nothing, an empty list does, and a bare list is one', async (t) => {
  const lab = await twoProviders(t, [says('one'), says('two', 'main'), says('one'), says('two', 'main')]);
  await lab.ready();
  const MINUTE = 60_000;
  /** Both lists are asked for again after this long, and get this answer. */
  const answers = async (list: Lab['server']['catalogue'], ms: number, state: string | undefined) => {
    lab.server.catalogue = list;
    const gets = (): number => lab.server.requests.filter((r) => r.method === 'GET').length;
    const before = gets();
    await lab.clock.advance(ms);
    const states = (): string[] => healthOf(lab).map((h) => h.state);
    await until('both lists', () => gets() === before + 2);
    await until(`the health ${state}`, () =>
      state === undefined ? states().length === 0 : states().filter((s) => s === state).length === 2,
    );
  };
  await answers({ says: {} }, 24 * 60 * MINUTE, 'unverified');
  assert.equal(textOf(await lab.ask({ chain: [ONE] })), 'one');
  await answers('ok', MINUTE, undefined);
  await answers({ says: { data: null } }, 24 * 60 * MINUTE, 'unverified');
  assert.equal(textOf(await lab.ask({ chain: [TWO] })), 'two');

  await answers({ says: { data: [] } }, MINUTE, 'retired');
  for (const chain of [[ONE], [TWO]]) assert.equal(errorOf(await lab.ask({ chain }))?.code, 'provider_error');
  await answers({ says: [{ id: 'strong' }, { id: 'main' }] }, 24 * 60 * MINUTE, undefined);
  assert.equal(textOf(await lab.ask({ chain: [ONE] })), 'one');
  assert.equal(textOf(await lab.ask({ chain: [TWO] })), 'two');
  lab.script.check();
});

const PLAN = { slug: 'claude', kind: 'plan_login', runtime: 'claude' };
function planned(lab: Lab, provider: object): string {
  const id = `acc_${String(lab.clock.now()).padStart(26, '0')}`;
  lab.f.store?.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'provider', 'My plan', 'ok', 0, 1, 1, 1, ?, ?)`,
      )
      .run([id, JSON.stringify({ provider }), lab.clock.now()]),
  );
  return id;
}

test('profiles.plan: a plan is a sign-in that can be chosen, that names its program, and that no request goes to', async (t) => {
  const lab = await twoProviders(t, [says('two', 'main')]);
  const id = planned(lab, { ...PLAN, allowance: 'my-plan', models: [settings('strong')] });
  const plan = { provider: 'claude', model: 'strong', profile: id };
  lab.allow('personal', 'claude', { models: ['strong'], profiles: { [id]: true } });
  await lab.ready();
  const control = lab.host.port('modelControl');
  assert.deepEqual(stateOf(lab, id), {
    ...{ provider: 'claude', profile: id, kind: 'plan_login', runtime: 'claude', allowance: 'my-plan' },
    ...{ state: 'ok', usable: true },
  });
  assert.deepEqual([control.runtimeOf(plan), control.runtimeOf(ONE)], ['claude', null]);
  assert.deepEqual(
    control.models(id).map((m) => [m.model, m.priced]),
    [['strong', true]],
  );
  const policy = { spaces: ['personal'], dataClass: 'personal', private: false, health: false } as const;
  assert.deepEqual(
    control.choices([{ provider: 'claude', model: 'strong' }], { ...policy, spaces: ['personal'] }),
    [{ ref: plan }],
  );
  const events = await lab.ask({ chain: [plan, TWO] });
  assert.equal(textOf(events), 'two');
  const alone = errorOf(await lab.ask({ chain: [plan] }));
  assert.deepEqual([alone?.code, alone?.skipped?.[0]?.why], ['unsupported', 'unsupported']);
  lab.script.check();
});

test('profiles.plan_holds_nothing: a plan with a key, a token, an address or a login path is not taken', async (t) => {
  const lab = await twoProviders(t, []);
  const models = [settings('strong')];
  const faults: object[] = [
    ...['keyName', 'token', 'baseUrl', 'wire', 'configDir'].map((k) => ({ ...PLAN, models, [k]: 'x' })),
    { ...PLAN, models, runtime: 'somebody' },
    { ...PLAN, models: [] },
    { ...PLAN, models, allowance: 'Not A Name' },
  ];
  for (const f of faults) {
    planned(lab, f);
    await lab.clock.advance(1);
  }
  const states = lab.host.port('modelControl').profiles();
  assert.deepEqual(
    states.map((p) => p.provider),
    ['one', 'two'],
  );
});

test('profiles.allowance: two of one provider share a limit, unless the owner named both and the names differ', () => {
  const p = (provider: string, allowance: string | null) => ({ provider, allowance });
  assert.equal(sharesAllowance(p('one', null), p('one', null)), true);
  assert.equal(sharesAllowance(p('one', 'a'), p('one', null)), true);
  assert.equal(sharesAllowance(p('one', 'a'), p('one', 'b')), false);
  assert.equal(sharesAllowance(p('one', 'a'), p('two', 'a')), true);
  assert.equal(sharesAllowance(p('one', null), p('two', null)), false);
});
