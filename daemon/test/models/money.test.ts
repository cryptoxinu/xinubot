import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { NO_PRICE, PriceBook } from '../../src/models/prices.ts';
import type { ModelEvent, Wire } from '../../src/models/types.ts';
import type { VendorList } from '../../src/models/vendor-list.ts';
import {
  type Lab,
  type modelLab as MakeLab,
  dayPrice,
  errorOf,
  modelLab,
  textOf,
  until,
} from '../support/model-lab.ts';
import type { ScriptModel, Turn } from '../support/scripted-provider/script.ts';
import { codeIs, tempStore } from '../support/temp-store.ts';
import { ONE, TWO, fails, says, settings, twoProviders } from '../support/two-providers.ts';

const chain = [ONE, TWO];
const MAIN = [{ provider: 'fake', model: 'main' }];
const usageOf = (events: ModelEvent[]) => events.filter((e) => e.type === 'usage');
const stopOf = (events: ModelEvent[]) => events.find((e) => e.type === 'stop')?.reason;

/** One provider with the model `main`. The vendor list names its loopback address as the vendor's own. */
async function vendor(
  t: TestContext,
  wire: Wire,
  turns: Turn[],
  o: {
    model?: Partial<ScriptModel>;
    unbilled?: VendorList['vendors'][number]['unbilled'];
    own?: false;
    prices?: (now: number) => VendorList['vendors'][number]['models'][number]['prices'];
  } & Parameters<typeof MakeLab>[2] = {},
): Promise<Lab> {
  const list: VendorList = {
    checkedOn: '2020-01-01',
    vendors: [{ wire, hosts: [], models: [], ...(o.unbilled === undefined ? {} : { unbilled: o.unbilled }) }],
  };
  const lab = await modelLab(
    t,
    {
      models: [
        { provider: 'fake', model: 'main', contextTokens: 200_000, capabilities: ['reasoning'], ...o.model },
      ],
      turns,
    },
    { ...o, list },
  );
  const v = list.vendors[0];
  assert.ok(v !== undefined);
  if (o.own !== false) v.hosts.push(new URL(lab.server.baseUrl(wire)).host);
  if (o.prices !== undefined)
    v.models.push({ id: 'main', capabilities: [], efforts: [], prices: o.prices(lab.clock.now()) });
  lab.profile('fake', wire, { models: [settings('main')] });
  lab.allow('personal', 'fake');
  if (o.prices === undefined && o.model?.pricing === undefined) lab.price('fake', 'main', dayPrice('main'));
  await lab.ready();
  return lab;
}
const catalogueRow = (lab: Lab, set: Partial<typeof NO_PRICE>, endpoint?: string): void =>
  lab.host.port('prices') === undefined
    ? undefined
    : lab.f.store?.tx((tx) =>
        new PriceBook(() => lab.f.store as never, lab.clock).put(tx, {
          ...{ ...NO_PRICE, ...set, ...ONE, source: 'catalogue', validFrom: lab.clock.now() },
          endpoint: endpoint ?? lab.server.baseUrl('anthropic'),
        }),
      );

test('prices.one_endpoint: one slug has one address, and a price of the address before is not used', async (t) => {
  const pricing = { input: 1, output: 10 };
  const lab = await vendor(t, 'openai_compatible', [], { model: { pricing } });
  const other = lab.server.baseUrl('openai_compatible').replace('127.0.0.1', 'localhost');
  const second = lab.profile('fake', 'openai_compatible', { baseUrl: other, models: [settings('main')] });
  const ref = { provider: 'fake', model: 'main' };
  const refused = errorOf(await lab.ask({ chain: [{ ...ref, profile: second }] }));
  assert.match(refused?.detail ?? '', /a slug of its own/);
  assert.equal(lab.server.calls().length, 0);
  const health = lab.host.port('modelControl').health();
  assert.ok(health.some((h) => h.component === `fake/${second}` && h.state === 'misconfigured'));
  assert.equal(
    lab.host.port('prices').exact(ref, { input: 0, cachedRead: 0, cacheWrite: 0, output: 1000, units: {} })
      .micro,
    10_000,
  );
  // The slug moves to the other address: what the first one charged says nothing about it.
  lab.f.store?.tx((tx) =>
    tx.prepare("UPDATE accounts SET config = replace(config, '127.0.0.1', 'localhost')").run([]),
  );
  lab.server.catalogue = 500;
  assert.equal(errorOf(await lab.ask({ chain: [ref] }))?.code, 'price_unknown');
  assert.equal(lab.server.calls().length, 0);
});

test('prices.owner_wins: a catalogue never takes the place of what the owner said', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  catalogueRow(lab, { input: 1, output: 1 });
  const usage = { input: 1000, cachedRead: 0, cacheWrite: 0, output: 0, units: {} };
  assert.equal(lab.host.port('prices').exact(ONE, usage).micro, 4_000);
});

test('prices.quote: what was held and what is paid use one price, whatever changes in between', async (t) => {
  const said = { input: 30, cachedRead: 0, cacheWrite: 0, output: 10 };
  const lab = await twoProviders(t, [
    { events: [{ text: 'a' }, { stall_ms: 1_000 }, { usage: said }, { stop: 'end' }] },
    says('b'),
  ]);
  await lab.ready();
  const events: ModelEvent[] = [];
  for await (const e of lab.stream({ chain: [ONE] })) {
    events.push(e);
    if (events.length > 1) continue;
    lab.price('one', 'strong', { input: 0, output: 0 });
    for (let i = 0; i < 3; i++) await lab.clock.advance(1_000);
  }
  assert.deepEqual([usageOf(events)[0]?.costMicro, usageOf(events)[0]?.estimated], [30 * 4 + 10 * 20, false]);
  // A price that changes while the budget thinks is held anew, before anything is sent.
  lab.price('one', 'strong', dayPrice('strong'));
  lab.gate.onBefore = () => {
    lab.gate.onBefore = () => undefined;
    lab.price('one', 'strong', { input: 1, output: 1 });
  };
  await lab.ask({ chain: [ONE] });
  const [, old, now] = lab.gate.before_;
  assert.ok(old !== undefined && now !== undefined && now.priceVersion > old.priceVersion);
  assert.ok(now.worstCaseMicro < old.worstCaseMicro);
  assert.equal(lab.gate.after_[1]?.r, null);
  assert.equal(lab.server.calls().length, 2);
  lab.gate.check();
});

test('abort.late_ticket: a reservation that comes after the end is given back once, and nothing is sent', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  const [entered, open] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  lab.gate.onBefore = () => {
    entered.resolve();
    return open.promise;
  };
  const stop = new AbortController();
  const answer = lab.ask({ chain }, stop.signal);
  await entered.promise;
  stop.abort();
  assert.deepEqual(await answer, []);
  open.resolve();
  await until('the ticket', () => lab.gate.after_.length === 1);
  assert.equal(lab.gate.after_[0]?.r, null);
  assert.equal(lab.server.calls().length, 0);
  lab.gate.check();
});

test('abort.silent: nothing is delivered after the end, neither a bill nor what was held back', async (t) => {
  const lab = await twoProviders(t, [
    says('a'),
    { events: [{ think: 'x' }, { text: 'b' }, { stop: 'end' }] },
  ]);
  await lab.ready();
  const stop = new AbortController();
  lab.gate.onAfter = () => stop.abort();
  const events = await lab.ask({ chain }, stop.signal);
  assert.deepEqual([...new Set(events.map((e) => e.type))], ['text']);
  lab.gate.onAfter = () => undefined;
  const later = new AbortController();
  const seen: string[] = [];
  for await (const e of lab.stream({ chain }, later.signal)) {
    seen.push(e.type);
    if (e.type === 'opaque') later.abort();
  }
  assert.deepEqual(seen, ['opaque']);
  await until('the settlements', () => lab.gate.after_.length === 2);
  lab.gate.check();
});

test('settlement.failed: the hold stays, the caller is told, and that run asks nobody again', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'provider_error' }), says('b')]);
  await lab.ready();
  lab.gate.onAfter = () => {
    throw new Error('the disk is full');
  };
  const events = await lab.ask({ chain });
  assert.deepEqual([errorOf(events)?.code, errorOf(events)?.retryable], ['accounting_failed', false]);
  assert.deepEqual([usageOf(events).length, stopOf(events)], [0, undefined]);
  assert.equal(lab.server.calls().length, 1);
  assert.equal(errorOf(await lab.ask({ chain }))?.code, 'accounting_failed');
  assert.deepEqual([lab.server.calls().length, lab.gate.before_.length], [1, 1]);
});

test('settlement.uncountable: a cost that cannot be worked out is settled as it was held', async (t) => {
  const usage = { input: 9_000_000_000_000_000, output: 5 };
  const lab = await twoProviders(t, [{ events: [{ text: 'a' }, { usage }, { stop: 'end' }] }]);
  await lab.ready();
  const [bill] = usageOf(await lab.ask({ chain }));
  assert.deepEqual([bill?.costMicro, bill?.estimated], [lab.gate.before_[0]?.worstCaseMicro, true]);
  lab.gate.check();
});

const chunk = (delta: Json, finish: string | null = null): Json => ({
  ...{ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm' },
  choices: [{ index: 0, delta, finish_reason: finish }],
});
const compatUsage = (usage: JsonObject): Json => ({ ...(chunk({}) as JsonObject), choices: [], usage });

test('usage.partial: a count that is missing is worked out from the total, or the held cost stands', async (t) => {
  const answer = (usage: JsonObject): Turn => ({
    events: [{ raw: [chunk({ role: 'assistant', content: 'hi' }), chunk({}, 'stop'), compatUsage(usage)] }],
  });
  const lab = await vendor(t, 'openai_compatible', [
    answer({ prompt_tokens: 80, total_tokens: 97 }),
    answer({ prompt_tokens: 80 }),
    answer({ completion_tokens: 80 }),
    answer({ prompt_tokens: 80, completion_tokens: -3 }),
  ]);
  const [first] = usageOf(await lab.ask({ chain: MAIN }));
  assert.deepEqual([first?.usage.input, first?.usage.output], [80, 17]);
  for (let n = 1; n < 4; n++) {
    const events = await lab.ask({ chain: MAIN });
    const [bill] = usageOf(events);
    assert.equal(stopOf(events), 'end');
    assert.deepEqual([bill?.estimated, bill?.costMicro], [true, lab.gate.before_[n]?.worstCaseMicro]);
  }
});

test('usage.interim: counts of an answer that did not end are no bill, at a clean end as at a broken one', async (t) => {
  const interim = {
    candidates: [{ content: { role: 'model', parts: [{ text: 'half' }] }, index: 0 }],
    usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 1, totalTokenCount: 501 },
  };
  const lab = await vendor(t, 'google', [
    { events: [{ raw: [interim] }] },
    { events: [{ raw: [interim] }, { cut: true }] },
  ]);
  for (let n = 0; n < 2; n++) {
    const events = await lab.ask({ chain: MAIN });
    assert.equal(errorOf(events)?.code, 'provider_error');
    const [bill] = usageOf(events);
    assert.deepEqual([bill?.estimated, bill?.costMicro], [true, lab.gate.before_[n]?.worstCaseMicro]);
  }
});

const refusal = (category: string | null): Turn => ({
  events: [
    {
      raw: [
        {
          type: 'message_delta',
          delta: {
            ...{ stop_reason: 'refusal', stop_sequence: null },
            stop_details: { type: 'refusal', category, explanation: null },
          },
          usage: {
            ...{ input_tokens: 143, output_tokens: 0, cache_read_input_tokens: 0 },
            cache_creation_input_tokens: 0,
          },
        },
        { type: 'message_stop' },
      ],
    },
  ],
});

test('refusal.billing: equal counts cost nothing or the full price, as the vendor documents it', async (t) => {
  const unbilled = { early: ['cyber', null] };
  const said = refusal(null).events[0] as { raw: Json[] };
  const late: Turn = {
    events: [
      {
        raw: [
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Well' } },
          { type: 'content_block_stop', index: 0 },
          ...said.raw,
        ],
      },
    ],
  };
  const turns = [refusal(null), refusal('cyber'), refusal('bio'), late];
  const lab = await vendor(t, 'anthropic', turns, { unbilled });
  const costs: unknown[] = [];
  for (let i = 0; i < 4; i++) {
    const events = await lab.ask({ chain: MAIN });
    assert.equal(stopOf(events), 'refused');
    const [bill] = usageOf(events);
    // What was counted is told in any case.
    assert.equal(bill?.usage.input, 143);
    costs.push([bill.costMicro, bill.estimated]);
  }
  assert.deepEqual(costs, [
    [0, false],
    [0, false],
    [286, false],
    [286, false],
  ]);
});

test('refusal.prompt_block: a prompt that Google blocks is free at Google and nowhere else', async (t) => {
  const blocked: Turn = {
    events: [
      {
        raw: [
          {
            promptFeedback: { blockReason: 'PROHIBITED_CONTENT' },
            usageMetadata: { promptTokenCount: 143, totalTokenCount: 143 },
          },
        ],
      },
    ],
  };
  const unbilled = { statuses: [400, 599] as [number, number], early: 'any' as const };
  for (const [own, cost] of [
    [undefined, 0],
    // As input that may have been written to a cache.
    [false, 358],
  ] as const) {
    const lab = await vendor(t, 'google', [blocked], { unbilled, ...(own === undefined ? {} : { own }) });
    const events = await lab.ask({ chain: MAIN });
    assert.equal(stopOf(events), 'refused');
    assert.equal(usageOf(events)[0]?.costMicro, cost);
  }
});

test('refusal.status: a refused request is free where that is documented, and held in full elsewhere', async (t) => {
  const unbilled = { statuses: [400, 599] as [number, number] };
  for (const own of [true, false]) {
    const lab = await vendor(t, 'google', [], { unbilled, ...(own ? {} : { own }) });
    for (const status of [400, 408, 500, 502, 503, 529]) {
      lab.script.add(fails({ code: 'provider_error', status }));
      const [bill] = usageOf(await lab.ask({ chain: MAIN }));
      const held = lab.gate.before_.at(-1)?.worstCaseMicro;
      assert.deepEqual([bill?.costMicro, bill?.estimated], own ? [0, false] : [held, true], String(status));
      await lab.clock.advance(20 * 60_000);
    }
  }
});

test('refusal.at_the_door: a request refused before any answer is taken as free, and what it would have cost is kept', async (t) => {
  const lab = await vendor(t, 'openai_compatible', []);
  for (const status of [401, 402, 403, 404, 413, 429]) {
    lab.script.add(fails({ code: 'provider_error', status }));
    const [bill] = usageOf(await lab.ask({ chain: MAIN }));
    const held = lab.gate.before_.at(-1)?.worstCaseMicro;
    assert.ok(held !== undefined && held > 0);
    const seen = [bill?.costMicro, bill?.estimated, bill?.assumedFreeMicro];
    assert.deepEqual(seen, [0, true, held], String(status));
    assert.equal(lab.gate.after_.at(-1)?.r?.assumedFreeMicro, held);
    await lab.clock.advance(32 * 24 * 60 * 60_000);
  }
  // The same words inside an answer that had begun: the worst case stands.
  lab.script.add({ events: [{ text: 'a' }, { error: { code: 'provider_capacity' } }] });
  const [bill] = usageOf(await lab.ask({ chain: MAIN }));
  assert.equal(bill?.costMicro, lab.gate.before_.at(-1)?.worstCaseMicro);
  assert.equal(bill?.assumedFreeMicro, undefined);
  lab.gate.check();
});

test('refusal.at_the_door: a hundred of them leave the budget of the day as it was', async (t) => {
  const lab = await vendor(t, 'anthropic', []);
  let left = Infinity;
  lab.gate.onBefore = (a) => {
    if (left === Infinity) left = 2 * a.worstCaseMicro;
    if (a.worstCaseMicro > left) throw new XinuError('out_of_budget', 'the day is used up');
  };
  lab.gate.onAfter = (_ticket, r) => void (left -= r?.costMicro ?? 0);
  for (let i = 0; i < 100; i++) {
    lab.script.add(fails({ code: 'provider_capacity', retryAfterMs: 6_000 }));
    assert.equal(errorOf(await lab.ask({ chain: MAIN }))?.code, 'provider_capacity', String(i));
    await lab.clock.advance(6_000);
  }
  assert.equal(lab.server.calls().length, 100);
  assert.equal(left, 2 * (lab.gate.before_[0]?.worstCaseMicro ?? 0));
  lab.script.add(says('at last'));
  assert.equal(textOf(await lab.ask({ chain: MAIN })), 'at last');
});

test('prices.unusable: a catalogue price that is negative, broken or without a step’s rate is no price', async (t) => {
  const s = tempStore(t);
  const ref = { provider: 'p', model: 'm' };
  const b = new PriceBook(() => s.store, s.clock);
  const put = (set: Partial<typeof NO_PRICE>): void =>
    s.store.tx((tx) => b.put(tx, { ...NO_PRICE, ...set, ...ref, source: 'catalogue', validFrom: 0 }));
  const step = { above: 10, input: -5, cached: null, write: null, writeLong: null, output: 5 };
  for (const set of [
    { input: -1_000_000, output: -2_000_000 },
    { input: 5, output: Number.NaN },
    { input: 5, output: 1.5 },
    { input: 5, output: Infinity },
    { input: 5, output: 5, steps: [step] },
    { units: { image: -4 } },
  ]) {
    put(set);
    assert.equal(b.priced(ref), false, JSON.stringify(set));
  }
  // A side rate that makes no sense counts as not stated, which is dearer.
  put({ input: 5_000_000, output: 5_000_000, cached: -1 });
  const usage = { input: 0, cachedRead: 10, cacheWrite: 0, output: 0, units: {} };
  assert.equal(b.exact(ref, usage).micro, 50);
  assert.throws(() => b.exact(ref, { ...usage, output: -20 }), codeIs('price_unknown'));
  assert.throws(() => b.exact(ref, { ...usage, output: 9e15 }), codeIs('price_unknown'));
  // A price that turns into none ends the one before.
  put({ input: -1, output: 1 });
  assert.throws(() => b.exact(ref, usage), codeIs('price_unknown'));
  const lab = await vendor(t, 'openai_compatible', [], {
    model: { pricing: { prompt: '-0.1', completion: '1' } },
  });
  assert.equal(errorOf(await lab.ask({ chain: MAIN }))?.code, 'price_unknown');
});

test('length.empty: an empty answer that was cut is an answer, unless reasoning is seen to have used the room', async (t) => {
  const cut = (reasoning?: number): Turn => ({
    events: [
      {
        raw: [
          chunk({ role: 'assistant', content: '' }),
          chunk({}, 'length'),
          compatUsage({
            ...{ prompt_tokens: 9, completion_tokens: 40, total_tokens: 49 },
            ...(reasoning === undefined
              ? {}
              : { completion_tokens_details: { reasoning_tokens: reasoning } }),
          }),
        ],
      },
    ],
  });
  const lab = await vendor(t, 'openai_compatible', [cut(), cut(0), cut(40)]);
  for (let i = 0; i < 2; i++) {
    const events = await lab.ask({ chain: MAIN });
    assert.deepEqual([stopOf(events), errorOf(events)], ['length', undefined]);
  }
  assert.match(errorOf(await lab.ask({ chain: MAIN }))?.detail ?? '', /reasoning used up/);
});

test('calls.ids: given, missing and repeated ids come out different, also from those of the history', async (t) => {
  const call = (index: number, id?: string): Json =>
    chunk({
      tool_calls: [
        {
          index,
          ...(id === undefined ? {} : { id }),
          type: 'function',
          function: { name: 'f', arguments: '{}' },
        },
      ],
    });
  const turn = (...ids: (string | undefined)[]): Turn => ({
    events: [{ raw: [...ids.map((id, i) => call(i, id)), chunk({}, 'tool_calls')] }],
  });
  const lab = await vendor(t, 'openai_compatible', [
    turn('call_1_1', undefined, 'call_1_1', undefined),
    turn('call_0', undefined),
    says('ok'),
  ]);
  const tools = [{ name: 'f', description: 'f', parameters: { type: 'object' } }];
  const ids = (events: ModelEvent[]): string[] =>
    events.flatMap((e) => (e.type === 'tool_call' ? [e.id] : []));
  const first = ids(await lab.ask({ chain: MAIN, tools }));
  assert.equal(new Set(first).size, 4, first.join());
  assert.equal(first[0], 'call_1_1');
  const use = (id: string) => ({ type: 'tool_call' as const, id, name: 'f', args: {} });
  const back = (id: string) => ({
    ...{ type: 'tool_result' as const, callId: id, isError: false },
    content: [{ type: 'text' as const, text: `for ${id}` }],
  });
  const messages = [
    { role: 'user' as const, content: [{ type: 'text' as const, text: 'go' }] },
    { role: 'assistant' as const, content: ['call_0', 'call_3_1'].map(use) },
    { role: 'user' as const, content: ['call_3_1', 'call_0'].map(back) },
  ];
  const second = ids(await lab.ask({ chain: MAIN, tools, messages }));
  assert.equal(new Set([...second, 'call_0', 'call_3_1']).size, 4, second.join());
  // Results that come back in the other order still find their calls.
  await lab.ask({ chain: MAIN, tools, messages });
  const sent = JSON.parse(lab.server.calls().at(-1)?.body ?? '{}') as { messages: JsonObject[] };
  const results = sent.messages
    .filter((m) => m['role'] === 'tool')
    .map((m) => [m['tool_call_id'], m['content']]);
  assert.deepEqual(results, [
    ['call_0', 'for call_0'],
    ['call_3_1', 'for call_3_1'],
  ]);
});

test('structured.schema: a schema that cannot be checked costs nothing, and one the vendor lacks is asked in words', async (t) => {
  const lab = await vendor(t, 'openai', [says('{"a":"x"}'), says('{"a":"x"}'), says('{"a":"x"}')]);
  const bad = { type: 'object', additionalProperties: false, properties: { a: { $ref: '#/$defs/none' } } };
  assert.equal(errorOf(await lab.ask({ chain: MAIN, output: bad }))?.code, 'invalid_argument');
  assert.deepEqual([lab.server.calls().length, lab.gate.before_.length], [0, 0]);
  const base = { type: 'object', additionalProperties: false };
  const cases: [JsonObject, boolean][] = [
    [{ ...base, required: ['a'], properties: { a: { type: 'string' } } }, true],
    [{ ...base, required: ['a'], properties: { a: { type: 'string' }, b: { type: 'integer' } } }, false],
    [{ ...base, required: ['a'], properties: { a: { type: 'string', pattern: '^x$' } } }, false],
  ];
  for (const [output, native] of cases) {
    assert.equal(textOf(await lab.ask({ chain: MAIN, output })), '{"a":"x"}');
    assert.equal(lab.script.seen.at(-1)?.schema !== null, native, JSON.stringify(output));
  }
});

test('cache.write_uncounted: from the day a write costs more, input that may have been written pays for it', async (t) => {
  const DAY = 24 * 60 * 60_000;
  const answer: Turn = {
    events: [{ text: 'a' }, { usage: { input: 1_000, cachedRead: 100, output: 10 } }, { stop: 'end' }],
  };
  const lab = await vendor(t, 'google', [answer, answer], {
    prices: (now) => [
      { input: 4, cachedRead: 0.2, output: 20 },
      { validFrom: new Date(now + DAY).toISOString(), input: 4, cachedRead: 0.2, cacheWrite: 5, output: 20 },
    ],
  });
  const [before] = usageOf(await lab.ask({ chain: MAIN }));
  assert.deepEqual([before?.costMicro, before?.estimated], [4_000 + 20 + 200, false]);
  await lab.clock.advance(DAY);
  const [after] = usageOf(await lab.ask({ chain: MAIN }));
  assert.deepEqual([after?.costMicro, after?.estimated], [5_000 + 20 + 200, true]);
  assert.ok(after !== undefined);
  assert.ok((lab.gate.before_[1]?.worstCaseMicro ?? 0) >= after.costMicro);
});

test('google.one_request: an answer that Google would continue ends in an error, after one request and one hold', async (t) => {
  const part = {
    candidates: [
      {
        content: { role: 'model', parts: [{ text: 'half', thoughtSignature: 'c2ln' }] },
        ...{ index: 0, finishReason: 'CONTINUATION', continuationToken: 'more' },
      },
    ],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 },
  };
  const lab = await vendor(t, 'google', [{ events: [{ raw: [part] }] }]);
  const events = await lab.ask({ chain: MAIN, maxOutputTokens: 5_000 });
  assert.deepEqual([errorOf(events)?.code, errorOf(events)?.hadOutput], ['provider_error', true]);
  assert.deepEqual([lab.server.calls().length, lab.gate.before_.length], [1, 1]);
  lab.gate.check();
});
