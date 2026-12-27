import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import {
  FIRST_RATIO,
  IMAGE_TOKENS,
  JOINED,
  NO_PRICE,
  PriceBook,
  type PriceSet,
} from '../../src/models/prices.ts';
import { type KnownModel, SHIPPED, type VendorList, publishedPrices } from '../../src/models/vendor-list.ts';
import type { ModelRef, TokenUsage } from '../../src/models/types.ts';
import { type Lab, dayPrice, errorOf, modelLab, textOf, until } from '../support/model-lab.ts';
import { codeIs, randomFrom, tempStore } from '../support/temp-store.ts';
import { ONE, says, twoProviders } from '../support/two-providers.ts';
import type { TestContext } from 'node:test';

const REF: ModelRef = { provider: 'p', model: 'm' };
const used = (o: Partial<TokenUsage>): TokenUsage => ({
  ...{ input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} },
  ...o,
});
function book(t: TestContext, set: Partial<PriceSet>, source: 'owner' | 'catalogue' = 'owner'): PriceBook {
  const s = tempStore(t);
  const b = new PriceBook(() => s.store, s.clock);
  s.store.tx((tx) => b.put(tx, { ...NO_PRICE, ...set, ...REF, source, validFrom: 0 }));
  return b;
}
const post = (lab: Lab, entry: JsonObject): Promise<JsonObject> =>
  lab.route('POST /prices', { clientOpId: 'op-1', entry });

test('cost.table: cached, written, long-lived, tiered and free answers cost what a hand works out', (t) => {
  const plain = book(t, dayPrice('strong'));
  const cost = (b: PriceBook, u: Partial<TokenUsage>, ttl?: 'long'): number =>
    b.exact(REF, used(u), ttl).micro;
  assert.equal(cost(plain, { input: 1_000, output: 100 }), 4_000 + 2_000);
  assert.equal(
    cost(plain, { input: 10, cachedRead: 10_000, cacheWrite: 2_000, output: 1 }),
    40 + 2_000 + 10_000 + 20,
  );
  // Each part is rounded up.
  assert.equal(
    cost(book(t, dayPrice('background')), { input: 1, cachedRead: 1, cacheWrite: 1, output: 1 }),
    4,
  );
  // Without a price for a write it counts twice the input; a cached token without a price counts as a fresh one.
  const bare = book(t, { input: 1_000_000, output: 2_000_000 });
  assert.equal(
    cost(bare, { input: 1, cachedRead: 10, cacheWrite: 100, output: 1_000 }),
    1 + 10 + 200 + 2_000,
  );
  const long = book(t, { ...dayPrice('strong'), writeLong: 8_000_000 });
  assert.deepEqual([cost(long, { cacheWrite: 100 }), cost(long, { cacheWrite: 100 }, 'long')], [500, 800]);
  const step = {
    above: 100_000,
    input: 5_000_000,
    cached: 500_000,
    write: null,
    writeLong: null,
    output: 9_000_000,
  };
  const tiered = book(t, { input: 1_000_000, output: 2_000_000, steps: [step] });
  assert.equal(cost(tiered, { input: 100_000, output: 10 }), 100_000 + 20);
  assert.equal(cost(tiered, { input: 1, cachedRead: 100_000, output: 10 }), 5 + 50_000 + 90);
  assert.equal(cost(book(t, { input: 0, output: 0 }), { input: 5_000, output: 900 }), 0);
});

test('cost.version: a price put together from two rows names both of them', async (t) => {
  const s = tempStore(t);
  const b = new PriceBook(() => s.store, s.clock);
  const put = (set: Partial<typeof NO_PRICE>, source: 'owner' | 'catalogue', validFrom: number): void =>
    s.store.tx((tx) => b.put(tx, { ...NO_PRICE, ...set, ...REF, source, validFrom }));
  const now = s.clock.now();
  put({ input: 2_000_000, output: 1 }, 'catalogue', now);
  put({ input: 7_000_000, output: 1 }, 'catalogue', now + 1_000);
  assert.equal(b.quote(REF).worst({ requestBytes: 0, ratio: 1, maxOutputTokens: 1 }).priceVersion, 1);
  put({ units: { image: 9 } }, 'owner', now);
  const seen = (): number[] => {
    const c = b.exact(REF, used({ input: 100 }));
    return [c.micro, Math.floor(c.priceVersion / JOINED), c.priceVersion % JOINED];
  };
  assert.deepEqual(seen(), [200, 3, 1]);
  await s.clock.advance(1_000);
  assert.deepEqual(seen(), [700, 3, 2]);
});

test('cost.units: a search, a post, a picture and a second have prices of their own', (t) => {
  const b = book(t, { units: { search_call: 5_000, second: 0.5 }, upTo: ['search_call'] });
  assert.deepEqual(b.exact(REF, used({ units: { search_call: 3 } })), {
    micro: 15_000,
    priceVersion: 1,
    estimated: true,
  });
  assert.equal(b.exact(REF, used({ units: { second: 3 } })).micro, 2);
  const none = { requestBytes: 0, ratio: null, maxOutputTokens: 0 };
  assert.equal(b.worstCase(REF, { ...none, units: { search_call: 2 } }).micro, 10_000);
  assert.throws(() => b.exact(REF, used({ units: { x_post: 1 } })), codeIs('price_unknown'));
  assert.throws(() => b.exact(REF, used({ input: 1 })), codeIs('price_unknown'));
  assert.throws(() => b.worstCase({ ...REF, model: 'x' }, none), codeIs('price_unknown'));
});

test('cost.ratio: 1.5 times the estimate until a ratio was seen, then that ratio; pictures count by the piece', (t) => {
  const b = book(t, { input: 1_000_000, write: 1_000_000, output: 1_000_000 });
  const micro = (ratio: number | null, images = 0): number =>
    b.worstCase(REF, { requestBytes: 4_000, ratio, images, maxOutputTokens: 100 }).micro;
  assert.equal(FIRST_RATIO, 0.375);
  assert.equal(micro(null), 1_500 + 2 + 100);
  assert.equal(micro(0.5), 2_000 + 2 + 100);
  assert.equal(micro(0.5, 2), 2_000 + 2 * IMAGE_TOKENS + 2 + 100);
});

test('cost.worst_case_bounds_exact: no answer within the held ratio costs more than was held', (t) => {
  const random = randomFrom(7);
  const books = [
    ...[book(t, dayPrice('strong')), book(t, dayPrice('background')), book(t, { input: 3, output: 7 })],
    book(t, {
      ...{ input: 1_000_000, cached: 100_000, output: 2_000_000 },
      steps: [
        {
          above: 3_000,
          input: 4_000_000,
          cached: 9_000_000,
          write: null,
          writeLong: null,
          output: 5_000_000,
        },
      ],
    }),
  ];
  for (let n = 0; n < 3_000; n++) {
    const b = books[n % books.length] ?? books[0];
    assert.ok(b !== undefined);
    const requestBytes = 1 + random(40_000);
    const ratio = (1 + random(100)) / 100;
    const maxOutputTokens = random(4_000);
    const ttl = n % 3 === 0 ? 'long' : 'short';
    const most = Math.floor(requestBytes * ratio);
    const cachedRead = random(most + 1);
    const cacheWrite = random(most - cachedRead + 1);
    const u = used({
      cachedRead,
      cacheWrite,
      input: most - cachedRead - cacheWrite,
      output: random(maxOutputTokens + 1),
    });
    const held = b.worstCase(REF, { requestBytes, ratio, maxOutputTokens }, ttl).micro;
    const paid = b.exact(REF, u, ttl).micro;
    assert.ok(paid <= held, JSON.stringify({ u, paid, held, requestBytes, ratio }));
  }
  // Above the ratio the overrun is the difference and no more.
  const strong = books[0];
  assert.ok(strong !== undefined);
  const held = strong.worstCase(REF, { requestBytes: 1_000, ratio: 0.25, maxOutputTokens: 0 }).micro;
  assert.ok(strong.exact(REF, used({ cacheWrite: 300 })).micro - held <= 50 * 5);
});

test('cost.price_unknown: nothing goes to a model without a price, on loopback, without a key or with a zero in a catalogue', async (t) => {
  const own = { provider: 'fake', model: 'own' };
  const lab = await modelLab(t, { models: [{ ...own, contextTokens: 9_000, capabilities: [] }], turns: [] });
  lab.profile('fake', 'openai_compatible', { auth: 'none' });
  lab.allow('personal', 'fake');
  await lab.ready();
  const { store } = lab.f;
  assert.ok(store !== null);
  const prices = new PriceBook(() => store, lab.clock);
  store.tx((tx) =>
    prices.put(tx, { ...NO_PRICE, input: 0, output: 0, ...own, source: 'catalogue', validFrom: 0 }),
  );
  store.tx((tx) =>
    prices.put(tx, { ...NO_PRICE, input: 5, output: 0, ...own, source: 'catalogue', validFrom: 0 }),
  );
  assert.equal(errorOf(await lab.ask({ chain: [own] }))?.code, 'price_unknown');
  assert.deepEqual([lab.server.calls().length, lab.gate.before_.length], [0, 0]);
});

test('prices.routes: prices with their source, what lacks one, and what the owner may enter', async (t) => {
  const lab = await modelLab(
    t,
    {
      models: [{ provider: 'fake', model: 'own', contextTokens: 9_000, capabilities: [] }],
      turns: [says('free')],
    },
    {},
  );
  lab.profile('fake', 'openai_compatible', { auth: 'none' });
  lab.allow('personal', 'fake');
  await lab.ready();
  const chain = [{ provider: 'fake', model: 'own' }];
  assert.equal(errorOf(await lab.ask({ chain }))?.code, 'price_unknown');
  assert.equal(lab.host.port('modelControl').health()[0]?.state, 'unpriced');
  const missing = [{ provider: 'fake', model: 'own' }];
  assert.deepEqual(await lab.route('GET /prices', {}), { prices: [], missing, credits: [] });
  assert.equal(lab.server.calls().length, 0);

  // prices.zero_stated: zero is a price once the owner says so.
  await post(lab, { kind: 'price', provider: 'fake', model: 'own', input: 0, output: 0 });
  assert.equal(textOf(await lab.ask({ chain })), 'free');
  assert.equal(lab.gate.after_[0]?.r?.costMicro, 0);
  const after = (await lab.route('GET /prices', {})) as { prices: JsonObject[]; missing: JsonObject[] };
  assert.deepEqual(
    [after.prices[0]?.['source'], after.prices[0]?.['input'], after.missing],
    ['owner', 0, []],
  );
  assert.deepEqual(lab.audit.entries[0]?.kind, 'price.set');

  // A service billed by the item: refused until the owner accepts an "up to", which is then what is held.
  const search = { provider: 'finder', model: 'search' };
  const prices = lab.host.port('prices');
  const one = { requestBytes: 0, ratio: null, maxOutputTokens: 0, units: { search_call: 1 } };
  assert.throws(() => prices.worstCase(search, one), codeIs('price_unknown'));
  await post(lab, { kind: 'per_item', ...search, unit: 'search_call', acceptedMicro: 20_000 });
  assert.equal(prices.worstCase(search, one).micro, 20_000);

  await post(lab, { kind: 'credit', provider: 'finder', loadedMicro: 1_000_000 });
  const { credits } = await lab.route('GET /prices', {});
  assert.deepEqual(credits, [
    { provider: 'finder', profile: null, loadedMicro: 1_000_000, leftMicro: 1_000_000 },
  ]);

  for (const entry of [
    ...[
      { kind: 'price', provider: 'fake', model: 'own', input: 1 },
      { kind: 'gift', provider: 'fake', model: 'own' },
    ],
    ...[
      { kind: 'price', provider: 'fake', model: 'own', input: -1, output: 1 },
      { kind: 'price', provider: 'fake' },
    ],
    { kind: 'price', provider: 'fake', model: 'own', input: 1, output: 1, note: 'x' },
  ])
    await assert.rejects(post(lab, entry), codeIs('invalid_argument'), JSON.stringify(entry));
});

test('prices.routes: a price that the catalogue states is not overwritten, and without an audit log none is taken', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  const { store } = lab.f;
  assert.ok(store !== null);
  const prices = new PriceBook(
    () => store,
    lab.clock,
    () => endpoint,
  );
  const row = { provider: 'one', model: 'new' };
  const endpoint = lab.server.baseUrl('anthropic');
  store.tx((tx) =>
    prices.put(tx, { ...NO_PRICE, input: 5, output: 6, ...row, source: 'catalogue', endpoint, validFrom: 0 }),
  );
  await assert.rejects(post(lab, { kind: 'price', ...row, input: 1, output: 1 }), codeIs('conflict'));
  // A unit that the catalogue does not price is added, and the prices of tokens stay the catalogue's.
  await post(lab, { kind: 'price', ...row, units: { image: 9 } });
  store.tx((tx) =>
    prices.put(tx, {
      ...NO_PRICE,
      input: 7,
      output: 8,
      ...row,
      source: 'catalogue',
      endpoint,
      validFrom: lab.clock.now(),
    }),
  );
  assert.deepEqual([prices.current(row)?.input, prices.current(row)?.units.image], [7, 9]);

  const silent = await twoProviders(t, [], { withoutAudit: true });
  await assert.rejects(post(silent, { kind: 'price', ...ONE, input: 1, output: 1 }), codeIs('unsupported'));
});

test('prices.published: the dated list prices the models at the vendor itself, from the day they hold', (t) => {
  const s = tempStore(t);
  const b = new PriceBook(() => s.store, s.clock);
  const at = (wire: 'google' | 'anthropic', baseUrl: string) =>
    publishedPrices(SHIPPED, {
      ...{ provider: 'v', profile: 'p', wire, baseUrl, auth: 'api_key', keyName: 'k', models: [] },
      ...{ kind: 'endpoint', allowance: null, paused: false, signInLost: false, rev: 1, binding: 1 },
    });
  assert.equal(at('anthropic', 'https://proxy.example.com/v1').length, 0);
  assert.ok(at('anthropic', 'https://api.anthropic.com/v1').length > 5);
  const rows = at('google', 'https://generativelanguage.googleapis.com/v1beta');
  for (const vendor of SHIPPED.vendors)
    for (const m of vendor.models)
      assert.ok(
        m.prices.every((p) => p.input > 0 && p.output > 0),
        m.id,
      );
  const later = rows.find((r) => r.validFrom > Date.parse('2026-12-23'));
  assert.ok(later !== undefined);
  const model = rows.filter((r) => r.model === later.model);
  s.store.tx((tx) => {
    for (const { model: m, validFrom, checkedAt, set } of model)
      b.put(tx, { ...set, provider: 'v', model: m, source: 'catalogue', validFrom, checkedAt });
  });
  const ref = { provider: 'v', model: later.model };
  const newest = model
    .filter((r) => r.validFrom <= s.clock.now())
    .sort((x, y) => y.validFrom - x.validFrom)[0];
  assert.equal(b.current(ref)?.input, newest?.set.input);
  assert.equal(b.current(ref)?.write, newest?.set.write);
  // Written again, they add no row.
  const count = b.rows().length;
  s.store.tx((tx) => {
    for (const { model: m, validFrom, checkedAt, set } of model)
      b.put(tx, { ...set, provider: 'v', model: m, source: 'catalogue', validFrom, checkedAt });
  });
  assert.equal(b.rows().length, count);
});

const DAY = 24 * 60 * 60_000;
const dated = (on: number, limits = on): VendorList => {
  const at = (ms: number) => ({ on: new Date(ms).toISOString().slice(0, 10), sources: ['a page'] });
  const model: KnownModel = {
    ...{ id: 'main', contextTokens: 200_000, maxOutputTokens: 8_000, capabilities: [], efforts: [] },
    prices: [{ input: 4, output: 20 }],
  };
  return {
    vendors: [{ wire: 'openai', hosts: [], limitsFrom: at(limits), pricesFrom: at(on), models: [model] }],
  };
};
/** A provider with nothing but the dated list and a catalogue of ids behind it. */
async function listed(t: TestContext, list: VendorList, own = true): Promise<Lab> {
  const model = { provider: 'fake', model: 'main', contextTokens: 9_000, capabilities: [] };
  const lab = await modelLab(t, { models: [model], turns: [says('ok')] }, { list });
  if (own) list.vendors[0]?.hosts.push(new URL(lab.server.baseUrl('openai')).host);
  lab.profile('fake', 'openai');
  lab.allow('personal', 'fake');
  await lab.ready();
  return lab;
}
const told = (lab: Lab): string[][] =>
  lab.host
    .port('modelControl')
    .health()
    .map((h) => [h.component, h.state]);

test('published.age: old figures are told after 90 days and not used after 180, limits and prices each by their own date', async (t) => {
  // The fake clock stands at 2027-01-15.
  const now = Date.parse('2027-01-15');
  const chain = [{ provider: 'fake', model: 'main' }];
  const fresh = await listed(t, dated(now - 10 * DAY));
  assert.deepEqual([textOf(await fresh.ask({ chain })), told(fresh)], ['ok', []]);
  const old = await listed(t, dated(now - 100 * DAY));
  assert.equal(textOf(await old.ask({ chain })), 'ok');
  assert.deepEqual(told(old), [
    ['fake#limits', 'outdated'],
    ['fake#prices', 'outdated'],
  ]);
  const noLimits = await listed(t, dated(now - 10 * DAY, now - 200 * DAY));
  assert.equal(errorOf(await noLimits.ask({ chain }))?.code, 'provider_error');
  // The owner's settings give the limits; the price is too old until the owner confirms it.
  const noPrice = await listed(t, dated(now - 200 * DAY, now - 10 * DAY));
  assert.equal(errorOf(await noPrice.ask({ chain }))?.code, 'price_unknown');
  await post(noPrice, { kind: 'price', provider: 'fake', model: 'main', input: 4, output: 20 });
  assert.equal(textOf(await noPrice.ask({ chain })), 'ok');
  for (const lab of [noLimits]) assert.equal(lab.server.calls().length, 0);
});

test('published.own_address: what a vendor publishes is nothing about another server that speaks its format', async (t) => {
  const lab = await listed(t, dated(Date.parse('2027-01-10')), false);
  const e = errorOf(await lab.ask({ chain: [{ provider: 'fake', model: 'main' }] }));
  assert.equal(e?.skipped?.[0]?.why, 'model');
});

test('prices.age: a catalogue price that was not seen again for 180 days is none, and one that is seen stays', async (t) => {
  const s = tempStore(t);
  const b = new PriceBook(() => s.store, s.clock);
  const see = (): void =>
    s.store.tx((tx) =>
      b.put(tx, { ...NO_PRICE, input: 4, output: 5, ...REF, source: 'catalogue', validFrom: s.clock.now() }),
    );
  see();
  for (let i = 0; i < 100; i++) {
    await s.clock.advance(3 * DAY);
    see();
  }
  assert.equal(b.priced(REF), true);
  // Seen a hundred times at one price, so there is one price, and when it was seen last.
  assert.deepEqual(
    b.rows().map((r) => r.checkedAt),
    [s.clock.now()],
  );
  await s.clock.advance(181 * DAY);
  assert.equal(b.priced(REF), false);
  see();
  assert.equal(b.priced(REF), true);
});

test('prices.last_seen: each look at a price counts, however soon, and none changes a price or a request under way', (t) => {
  const s = tempStore(t);
  const b = new PriceBook(() => s.store, s.clock);
  const now = s.clock.now();
  const see = (daysAgo: number, input = 4): void =>
    s.store.tx((tx) =>
      b.put(tx, {
        ...{ ...NO_PRICE, input, output: 5, ...REF, source: 'catalogue' },
        ...{ validFrom: now - daysAgo * DAY, checkedAt: now - daysAgo * DAY },
      }),
    );
  see(182);
  assert.equal(b.priced(REF), false);
  see(155);
  assert.equal(b.priced(REF), true);
  const quote = b.quote(REF);
  see(100);
  assert.equal(quote.stands(), true);
  // An older page that is read again takes nothing back.
  see(130);
  assert.deepEqual(
    b.rows().map((r) => [r.version, r.checkedAt]),
    [[1, now - 100 * DAY]],
  );
  see(50, 6);
  assert.equal(quote.stands(), false);
  assert.deepEqual(
    b.rows().map((r) => [r.version, r.input, r.checkedAt]),
    [
      [1, 4, now - 100 * DAY],
      [2, 6, now - 50 * DAY],
    ],
  );
  const set = (what: string) => () => s.store.tx((tx) => tx.prepare(`UPDATE prices SET ${what}`).run([]));
  assert.throws(set('output_micro_per_m = 1'));
  assert.throws(set('valid_from = 1'));
});

test('prices.seen_health: a catalogue price is told after 90 days without a look, and again once it expired', async (t) => {
  const model = { provider: 'fake', model: 'main', contextTokens: 9_000, capabilities: [] };
  const lab = await modelLab(t, { models: [model], turns: [says('ok')] });
  lab.profile('fake', 'openai_compatible', {
    models: [{ id: 'main', contextTokens: 9_000, maxOutputTokens: 1_000, capabilities: [] }],
  });
  lab.allow('personal', 'fake');
  const seen = (daysAgo: number): void =>
    lab.f.store?.tx((tx) =>
      new PriceBook(() => lab.f.store as never, lab.clock).put(tx, {
        ...{ ...NO_PRICE, input: 4, output: 5, provider: 'fake', model: 'main', source: 'catalogue' },
        ...{ validFrom: lab.clock.now() - daysAgo * DAY, checkedAt: lab.clock.now() - daysAgo * DAY },
        endpoint: lab.server.baseUrl('openai_compatible'),
      }),
    );
  const prices = () =>
    lab.host
      .port('modelControl')
      .health()
      .find((h) => h.component === 'fake#prices');
  seen(101);
  await lab.ready();
  assert.equal(textOf(await lab.ask({ chain: [{ provider: 'fake', model: 'main' }] })), 'ok');
  assert.equal(prices()?.state, 'outdated');
  assert.match(prices()?.detail ?? '', /main/);
  assert.doesNotMatch(prices()?.detail ?? '', /not used/);
  await lab.clock.advance(80 * DAY);
  await until('the next look', () => /not used/.test(prices()?.detail ?? ''));
  assert.equal(
    errorOf(await lab.ask({ chain: [{ provider: 'fake', model: 'main' }] }))?.code,
    'price_unknown',
  );
  seen(0);
  await lab.clock.advance(DAY);
  await until('the look after it', () => prices() === undefined);
});

test('models.suggested: the dearest writes, the cheapest works in the background, the middle one talks', async (t) => {
  const names = ['strong', 'main', 'background'];
  const lab = await modelLab(t, {
    models: names.map((m) => ({ provider: 'fake', model: m, contextTokens: 9_000, capabilities: [] })),
    turns: [],
  });
  const profile = lab.profile('fake', 'openai_compatible');
  type Entry = {
    models: { model: string; role?: string }[];
    dataClasses: string[];
    trains: string;
    profiles?: Record<string, boolean>;
  };
  const ask = async (): Promise<{ space: string; entry: Entry }[]> =>
    (await lab.route('GET /models', { provider: 'fake', spaces: 'personal,work' }))['suggested'] as never;
  assert.equal(await lab.daemon.need('models'), 'ready');
  const roles = async (): Promise<Record<string, string>> =>
    Object.fromEntries(((await ask())[0]?.entry.models ?? []).map((m) => [m.role ?? '', m.model]));

  assert.deepEqual(
    (await ask())[0]?.entry.models,
    names.map((model) => ({ model })),
  );
  lab.price('fake', 'main', dayPrice('main'));
  assert.deepEqual(await roles(), { primary: 'main', writing: 'main', background: 'main' });
  lab.price('fake', 'background', dayPrice('background'));
  assert.deepEqual(await roles(), { primary: 'main', writing: 'main', background: 'background' });
  lab.price('fake', 'strong', dayPrice('strong'));
  assert.deepEqual(await roles(), { primary: 'main', writing: 'strong', background: 'background' });
  const [personal, work] = await ask();
  assert.deepEqual(
    [personal?.entry.dataClasses, work?.entry.dataClasses],
    [
      ['public', 'personal'],
      ['public', 'work'],
    ],
  );
  assert.equal(work?.entry.trains, 'unknown');
  // The Work space has to be told that it may use this profile; the Personal space may by itself.
  assert.deepEqual([personal?.entry.profiles, work.entry.profiles], [undefined, { [profile]: true }]);

  const chain = [{ provider: 'fake', model: 'main' }];
  const policy = { spaces: ['personal'], dataClass: 'personal', private: false, health: false } as const;
  const allowed = () => lab.host.port('allowedChain')(chain, { ...policy, spaces: ['personal'] }).length;
  const items = lab.f.store?.readTx((r) => r.prepare('SELECT count(*) AS n FROM policy_items').get()?.['n']);
  assert.deepEqual([items, allowed()], [0, 0]);
  lab.allow('personal', 'fake');
  assert.equal(allowed(), 1);

  lab.server.catalogue = 401;
  await assert.rejects(ask(), codeIs('provider_auth'));
  await assert.rejects(lab.route('GET /models', { provider: 'nobody', spaces: 'work' }), codeIs('not_found'));
});
