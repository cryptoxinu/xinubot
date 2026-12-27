import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { Breakers } from '../../src/models/breakers.ts';
import { Profiles } from '../../src/models/profiles.ts';
import type { ModelRef } from '../../src/models/types.ts';
import { type Lab, dayPrice, errorOf, modelLab, refOf, textOf, until } from '../support/model-lab.ts';
import type { ScriptError, Turn } from '../support/scripted-provider/script.ts';
import { codeIs } from '../support/temp-store.ts';
import { ONE, TWO, fails, says, settings, twoProviders } from '../support/two-providers.ts';

const MINUTE = 60_000;
const control = (lab: Lab) => lab.host.port('modelControl');
const stateOf = (lab: Lab, profile: string) =>
  control(lab)
    .profiles()
    .find((p) => p.profile === profile);
const at = (ref: ModelRef, profile: string): ModelRef => ({ ...ref, profile });
const iso = (ms: number): string => new Date(ms).toISOString();
const PUBLIC = { spaces: ['personal'], dataClass: 'personal' as const, private: false, health: false };

test('switch.late_success: an old answer does not end a limit or an outage that came after it began', async (t) => {
  const slow: Turn = { events: [{ text: 'a' }, { stall_ms: 1_000 }, { text: 'b' }, { stop: 'end' }] };
  const table: [ScriptError, string][] = [
    [{ code: 'provider_quota' }, 'quota'],
    [{ code: 'provider_capacity' }, 'cooling'],
    [{ code: 'provider_capacity', status: 529 }, 'cooling'],
  ];
  for (const [error, state] of table) {
    const lab = await twoProviders(t, [slow, fails(error)]);
    await lab.ready();
    let begun = false;
    for await (const e of lab.stream({ chain: [ONE] })) {
      if (begun || e.type !== 'text') continue;
      begun = true;
      await lab.ask({ chain: [ONE] });
      assert.equal(stateOf(lab, lab.first)?.state, state);
      for (let i = 0; i < 3; i++) await lab.clock.advance(1_000);
    }
    assert.equal(stateOf(lab, lab.first)?.state, state, JSON.stringify(error));
    if (state === 'quota')
      assert.ok(
        control(lab)
          .health()
          .some((h) => h.state === 'quota'),
      );
  }
});

test('switch.late_failure: an old failure shortens no hold that came after it began, and hides none', async (t) => {
  const table: [ScriptError, ScriptError, string, number][] = [
    [{ code: 'provider_auth' }, { code: 'provider_quota' }, 'sign_in_lost', 15 * MINUTE],
    [
      { code: 'provider_capacity', status: 503, retryAfterMs: 8_000 },
      { code: 'provider_capacity', status: 529, retryAfterMs: 170_000 },
      ...(['cooling', 170_000] as const),
    ],
    [
      { code: 'provider_capacity', retryAfterMs: 20 * MINUTE },
      { code: 'provider_quota' },
      ...(['cooling', 20 * MINUTE + 1_000] as const),
    ],
    [{ code: 'provider_capacity', retryAfterMs: 8_000 }, { code: 'provider_quota' }, 'quota', 15 * MINUTE],
  ];
  for (const [late, newer, state, ms] of table) {
    const lab = await twoProviders(t, [{ events: [{ stall_ms: 1_000 }, { error: late }] }, fails(newer)]);
    await lab.ready();
    const start = lab.clock.now();
    const old = lab.ask({ chain: [ONE] });
    await until('the first request', () => lab.server.calls().length === 1);
    await lab.ask({ chain: [ONE] });
    await lab.clock.advance(1_000);
    await old;
    const s = stateOf(lab, lab.first);
    assert.deepEqual([s?.state, s?.until, s?.usable], [state, start + ms, false], JSON.stringify(late));
    assert.equal(errorOf(await lab.ask({ chain: [ONE] }))?.skipped?.[0]?.until, start + ms);
    assert.equal(lab.server.calls().length, 2);
  }
});

test('switch.noted_first: a failure counts for the next request, also when the reader stops at the bill', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'provider_quota' })]);
  await lab.ready();
  // The bill itself can take its time; what the failure means does not wait for it.
  lab.gate.onAfter = () => void assert.equal(stateOf(lab, lab.first)?.state, 'quota');
  for await (const e of lab.stream({ chain: [ONE] })) if (e.type === 'usage') break;
  assert.equal(errorOf(await lab.ask({ chain: [ONE] }))?.code, 'provider_quota');
  assert.equal(lab.server.calls().length, 1);
  lab.gate.check();
});

test('switch.held_meanwhile: a limit that comes while the budget thinks sends the request to the next one', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'provider_quota' }), says('two', 'main')]);
  await lab.ready();
  lab.gate.onBefore = async () => {
    lab.gate.onBefore = () => undefined;
    await lab.ask({ chain: [ONE] });
  };
  const events = await lab.ask({ chain: [ONE, TWO] });
  assert.equal(textOf(events), 'two');
  assert.equal(lab.server.calls().length, 2);
  lab.gate.check();
  lab.script.check();
});

test('switch.exhausted: the owner reads which is back first and when, the same the first time as the next', async (t) => {
  const lab = await twoProviders(t, [
    fails({ code: 'provider_capacity', retryAfterMs: MINUTE }),
    fails({ code: 'provider_quota', retryAfterMs: 50 * MINUTE }),
  ]);
  await lab.ready();
  const start = lab.clock.now();
  for (let i = 0; i < 2; i++) {
    const e = errorOf(await lab.ask({ chain: [ONE, TWO] }));
    assert.equal(e?.code, 'provider_capacity');
    assert.match(e.detail, new RegExp(`first back: one/${lab.first} at ${iso(start + MINUTE)}`, 'i'));
    assert.deepEqual(
      e.skipped?.map((s) => [s.ref.provider, s.ref.profile, s.why, s.until]),
      [
        ['one', lab.first, 'cooling', start + MINUTE],
        ['two', lab.second, 'quota', start + 50 * MINUTE],
      ],
    );
    const said = e.skipped?.map((s) => s.detail) ?? [];
    assert.match(said[0] ?? '', /it is at its rate limit$/);
    assert.match(said[1] ?? '', /its credit or its limit is used up$/);
  }
  assert.equal(lab.server.calls().length, 2);
  // When the limit is over first, the empty account is what is left.
  await lab.clock.advance(MINUTE);
  lab.script.add(fails({ code: 'provider_quota', retryAfterMs: 5 * 60 * MINUTE }));
  const e = errorOf(await lab.ask({ chain: [ONE, TWO] }));
  assert.equal(e?.code, 'provider_quota');
  assert.ok(e.detail.includes(iso(start + 50 * MINUTE)), e.detail);
});

test('switch.exhausted: a profile is back when its own hold and that of its vendor are over, stated or not', async (t) => {
  const lab = await twoProviders(t, [
    fails({ code: 'provider_capacity' }),
    fails({ code: 'provider_capacity', status: 529, retryAfterMs: 9 * MINUTE }),
  ]);
  const second = lab.profile('one', 'anthropic', { models: [settings('strong')], allowance: 'own' });
  lab.name(lab.first, 'team');
  await lab.ready();
  const e = errorOf(await lab.ask({ chain: [at(ONE, lab.first), at(ONE, second)] }));
  assert.deepEqual(
    e?.skipped?.map((s) => s.until),
    [lab.clock.now() + 9 * MINUTE, lab.clock.now() + 9 * MINUTE],
  );
  // The first was at a limit of its own; the time is that of the vendor, and so is the reason beside it.
  assert.match(e?.skipped?.[0]?.detail ?? '', /status 429.*, and its vendor is out of capacity$/);
});

test('switch.long_reset: a stated time holds in full, over 32 days and after a restart', async (t) => {
  const DAYS = 24 * 60 * MINUTE;
  const lab = await twoProviders(t, [
    fails({ code: 'provider_quota', retryAfterMs: 39 * DAYS }),
    fails({ code: 'provider_capacity', retryAfterMs: 400 * DAYS }),
  ]);
  await lab.ready();
  const start = lab.clock.now();
  await lab.ask({ chain: [ONE, TWO] });
  const e = errorOf(await lab.ask({ chain: [ONE, TWO] }));
  assert.deepEqual(
    e?.skipped?.map((s) => s.until),
    [start + 39 * DAYS, start + 400 * DAYS],
  );
  // What a daemon that starts anew reads from the same store.
  const profile = new Profiles(() => lab.f.store as never, ['anthropic']).find(ONE);
  assert.ok(profile !== null);
  const later = new Breakers(() => lab.f.store as never, lab.clock);
  assert.deepEqual(later.hold(profile), { cause: 'quota', until: start + 39 * DAYS });
  await lab.clock.advance(38 * DAYS);
  assert.equal(errorOf(await lab.ask({ chain: [ONE] }))?.code, 'provider_quota');
  assert.equal(lab.server.calls().length, 2);
  await lab.clock.advance(DAYS);
  assert.equal(later.hold(profile), null);
});

test('switch.profiles: explicit refs in order take over from each other, and each one passed over says why', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'provider_quota' }), says('second')]);
  const second = lab.profile('one', 'anthropic', { models: [settings('strong')], allowance: 'own' });
  lab.name(lab.first, 'team');
  const off = lab.profile('one', 'anthropic', { models: [settings('strong')], paused: true });
  const small = lab.profile('one', 'anthropic', { models: [settings('other')] });
  await lab.ready(4);
  const all = control(lab).choices([ONE, TWO], PUBLIC);
  assert.deepEqual(
    all.map((c) => [c.ref.profile, c.skipped?.why]),
    [
      [lab.first, undefined],
      [second, undefined],
      [off, 'paused'],
      [small, undefined],
      [lab.second, undefined],
    ],
  );
  // An entry without a profile may become several with one; that is how the part above switches accounts.
  control(lab).orderChain((c) =>
    control(lab)
      .choices(c, PUBLIC)
      .map((x) => x.ref),
  );
  const events = await lab.ask({ chain: [ONE] });
  assert.deepEqual([textOf(events), refOf(events)?.profile], ['second', second]);
  const now = control(lab).choices([ONE], PUBLIC);
  assert.deepEqual([now[0]?.skipped?.why, now[0]?.skipped?.until], ['quota', lab.clock.now() + 15 * MINUTE]);
  assert.deepEqual(
    control(lab)
      .choices([ONE], { ...PUBLIC, dataClass: 'restricted' })
      .map((c) => c.skipped?.why),
    Array(4).fill('policy'),
  );
  lab.script.check();
});

test('order.once: each target is asked once, whatever the names it is given', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'provider_error' }), says('two', 'main')]);
  await lab.ready();
  control(lab).orderChain((c) => [ONE, ONE, at(ONE, lab.first), ...c]);
  const events = await lab.ask({ chain: [ONE, TWO] });
  assert.equal(textOf(events), 'two');
  assert.equal(lab.server.calls().length, 2);
  // The hook gets a copy: the request stays as it was.
  const chain = [ONE, TWO];
  control(lab).orderChain((c) => {
    assert.throws(() => (c as ModelRef[]).splice(0));
    return c;
  });
  lab.script.add(says('one', 'strong'));
  assert.equal(textOf(await lab.ask({ chain })), 'one');
  assert.equal(chain.length, 2);
});

test('order.nothing_left: a choice that leaves nothing says so, with the reasons the part above gave', async (t) => {
  const lab = await twoProviders(t, [says('one', 'strong')]);
  await lab.ready();
  control(lab).orderChain(() => []);
  const none = errorOf(await lab.ask({ chain: [ONE, TWO] }));
  assert.equal(none?.code, 'conflict');
  assert.deepEqual(
    none.skipped?.map((s) => s.why),
    ['left_out', 'left_out'],
  );
  const back = lab.clock.now() + MINUTE;
  const limit = {
    ref: at(ONE, lab.first),
    why: 'limit' as const,
    detail: '90 percent of its week is used',
    until: back,
  };
  control(lab).orderChain(() => ({ refs: [], skipped: [limit] }));
  const stopped = errorOf(await lab.ask({ chain: [ONE] }));
  assert.equal(stopped?.code, 'provider_quota');
  assert.ok(stopped.detail.includes('90 percent') && stopped.detail.includes(iso(back)), stopped.detail);
  assert.deepEqual(stopped.skipped, [limit]);
  assert.equal(errorOf(await lab.ask({ chain: [] }))?.code, 'provider_not_allowed');
  // A broken choice is a preference that is lost, not an outage; it is told.
  control(lab).orderChain(() => {
    throw new Error('no');
  });
  assert.equal(textOf(await lab.ask({ chain: [ONE] })), 'one');
  assert.ok(
    control(lab)
      .health()
      .some((h) => h.component === 'order' && h.state === 'misconfigured'),
  );
});

test('models.denied: a model the vendor denies is skipped until its list is read again', async (t) => {
  const lab = await twoProviders(t, [
    fails({ code: 'model_missing' }),
    says('two', 'main'),
    says('two', 'main'),
  ]);
  await lab.ready();
  const gets = (): number => lab.server.requests.filter((r) => r.method === 'GET').length;
  const before = gets();
  for (let i = 0; i < 2; i++) assert.equal(textOf(await lab.ask({ chain: [ONE, TWO] })), 'two');
  assert.equal(lab.server.calls().length, 3);
  assert.equal(gets(), before);
  await lab.clock.advance(MINUTE);
  await until('the list', () => gets() > before);
  await until('its end', () => control(lab).health().length === 0);
  lab.script.add(says('one', 'strong'));
  assert.equal(textOf(await lab.ask({ chain: [ONE, TWO] })), 'one');
  lab.script.check();
});

test('models.denied: when the list cannot be read, an answer after the wait ends the warning of that model alone', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'model_missing' }), says('one', 'strong')]);
  await lab.ready();
  const component = `one/${lab.first}`;
  const told = (): string[][] =>
    control(lab)
      .health()
      .map((h) => [h.component, h.state]);
  lab.server.catalogue = 500;
  await lab.ask({ chain: [ONE] });
  assert.deepEqual(told(), [[`${component}/strong`, 'retired']]);
  await lab.clock.advance(MINUTE);
  await until('the failed list', () => told().length === 2);
  assert.equal(errorOf(await lab.ask({ chain: [ONE] }))?.code, 'provider_error');
  assert.equal(lab.server.calls().length, 1);
  await lab.clock.advance(14 * MINUTE);
  assert.equal(textOf(await lab.ask({ chain: [ONE] })), 'one');
  assert.deepEqual(told(), [[`${component}#catalogue`, 'unverified']]);
});

test('models.denied: a 404 that names no model speaks of the address, and leaves the model in use', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'provider_error', status: 404 }), says('one', 'strong')]);
  await lab.ready();
  assert.equal(errorOf(await lab.ask({ chain: [ONE] }))?.code, 'provider_error');
  const [h] = control(lab).health();
  assert.deepEqual([h?.component, h?.state], [`one/${lab.first}`, 'misconfigured']);
  assert.equal(textOf(await lab.ask({ chain: [ONE] })), 'one');
  assert.deepEqual(control(lab).health(), []);
});

test('models.per_profile: a suggestion works with the key that was asked for, and a sibling proves nothing', async (t) => {
  const model = { provider: 'fake', model: 'main', contextTokens: 9_000, capabilities: [] };
  const lab = await modelLab(t, { models: [model], turns: [] });
  const bare = lab.profile('fake', 'openai');
  const full = lab.profile('fake', 'openai', { models: [settings('main')] });
  lab.price('fake', 'main', dayPrice('main'));
  await lab.ready();
  const ask = async (profile?: string) =>
    (await lab.route('GET /models', {
      ...{ provider: 'fake', spaces: 'personal' },
      ...(profile === undefined ? {} : { profile }),
    })) as { models: JsonObject[]; suggested: { entry: { models: JsonObject[] } }[] };
  assert.deepEqual((await ask()).suggested[0]?.entry.models, []);
  assert.equal((await ask(full)).suggested[0]?.entry.models.length, 3);
  assert.deepEqual(
    [
      control(lab).models(bare),
      control(lab)
        .models(full)
        .map((m) => m.model),
    ],
    [[], ['main']],
  );
  await assert.rejects(ask('acc_nobody'), codeIs('not_found'));
  // The key that is being set up does not work, and its sibling's does.
  lab.secrets.delete(`provider.fake.${bare}`);
  await assert.rejects(ask(bare), codeIs('provider_auth'));
  await assert.rejects(ask(), codeIs('provider_auth'));
  await ask(full);
});

test('adapters.allowed: a wire format that is not on the reviewed list is neither offered nor used', async (t) => {
  const lab = await twoProviders(t, [says('two', 'main')], { wires: ['openai_compatible'] });
  await lab.ready(1);
  assert.equal(textOf(await lab.ask({ chain: [ONE, TWO] })), 'two');
  assert.match(errorOf(await lab.ask({ chain: [at(ONE, lab.first)] }))?.detail ?? '', /not released/);
  await assert.rejects(lab.route('GET /models', { provider: 'one', spaces: 'work' }), codeIs('not_found'));
  const offered = await lab.host.port('modelClient').catalogue();
  assert.deepEqual([...new Set(offered.map((m) => m.provider))], ['two']);
});

test('control.quota: each count ends at its own time of reset, and one without a time is what was seen', async (t) => {
  const lab = await twoProviders(t, [says('a'), says('b')]);
  await lab.ready();
  const now = lab.clock.now();
  lab.server.headers = {
    ...{ 'anthropic-ratelimit-requests-remaining': '0', 'anthropic-ratelimit-tokens-remaining': '90' },
    'anthropic-ratelimit-requests-reset': iso(now + 5_000),
    'anthropic-ratelimit-tokens-reset': iso(now + 120_000),
  };
  await lab.ask({ chain: [ONE] });
  const quota = () => stateOf(lab, lab.first)?.quota;
  assert.equal(quota()?.requests?.left, 0);
  await lab.clock.advance(6_000);
  assert.deepEqual(quota(), { tokens: { left: 90, resetsAt: now + 120_000 }, seenAt: now });
  await lab.clock.advance(120_000);
  assert.equal(quota(), undefined);
  lab.server.headers = { 'anthropic-ratelimit-requests-remaining': '3' };
  await lab.ask({ chain: [ONE] });
  await lab.clock.advance(24 * 60 * MINUTE);
  assert.deepEqual(quota(), { requests: { left: 3, snapshot: true }, seenAt: now + 126_000 });
});

test('control.state: a refused sign-in may be tried again, own credit comes first, and old limits are dropped', async (t) => {
  const lab = await twoProviders(t, [says('a'), fails({ code: 'provider_auth' })]);
  await lab.ready();
  for (const profile of [undefined, lab.first]) {
    const entry = {
      ...{ kind: 'credit', provider: 'one', loadedMicro: profile === undefined ? 9_000_000 : 5_000_000 },
      ...(profile === undefined ? {} : { profile }),
    };
    await lab.route('POST /prices', { clientOpId: 'op', entry });
  }
  lab.server.headers = {
    'anthropic-ratelimit-requests-remaining': '7',
    'anthropic-ratelimit-requests-reset': iso(lab.clock.now() + MINUTE),
  };
  await lab.ask({ chain: [ONE] });
  const s = stateOf(lab, lab.first);
  assert.deepEqual([s?.creditLeftMicro, s?.sharedCreditLeftMicro], [5_000_000, 9_000_000]);
  assert.equal(s?.quota?.requests?.left, 7);
  await lab.clock.advance(MINUTE);
  assert.equal(stateOf(lab, lab.first)?.quota, undefined);
  await lab.ask({ chain: [ONE] });
  const lost = stateOf(lab, lab.first);
  assert.deepEqual([lost?.state, lost?.usable], ['sign_in_lost', true]);
  lab.f.store?.tx((tx) =>
    tx.prepare("UPDATE accounts SET state = 'needs_sign_in' WHERE id = ?").run([lab.first]),
  );
  assert.equal(stateOf(lab, lab.first)?.usable, false);
});
