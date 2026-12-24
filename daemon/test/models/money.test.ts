import assert from 'node:assert/strict';
import { Meter } from '../../src/models/adapters/usage.ts';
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

const READ = { on: '2027-01-01', sources: ['a page'] };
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
    vendors: [
      {
        wire,
        hosts: [],
        models: [],
        limitsFrom: READ,
        pricesFrom: READ,
        ...(o.unbilled === undefined ? {} : { unbilled: o.unbilled }),
      },
    ],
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

/** Each answer is paid as it was held, or by the counts given beside it. */
async function bills(
  t: TestContext,
  wire: Wire,
  cases: [string, Json[], { input: number; output: number } | null][],
): Promise<void> {
  const lab = await vendor(
    t,
    wire,
    cases.map(([, raw]) => ({ events: [{ raw }] })),
  );
  for (const [i, [name, , counts]] of cases.entries()) {
    const [bill] = usageOf(await lab.ask({ chain: MAIN }));
    const held = lab.gate.before_[i]?.worstCaseMicro;
    if (counts === null) assert.deepEqual([bill?.estimated, bill?.costMicro], [true, held], name);
    else assert.deepEqual([bill?.usage.input, bill?.usage.output], [counts.input, counts.output], name);
    if (counts !== null) assert.ok(bill !== undefined && bill.costMicro < (held ?? 0), name);
  }
}

test('usage.final: only counts that come with the end and agree with each other are a bill', async (t) => {
  const text = (content: string, usage?: JsonObject): Json => ({
    ...(chunk({ role: 'assistant', content }) as JsonObject),
    ...(usage === undefined ? {} : { usage }),
  });
  const stop = chunk({}, 'stop');
  const tokens = (prompt_tokens: number, completion_tokens: number): JsonObject => ({
    ...{ prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens },
  });
  const early = tokens(60, 1);
  await bills(t, 'openai_compatible', [
    ['a count on the first piece', [text('a', early), text('b'), stop], null],
    ['a total below its part', [text('a'), stop, compatUsage({ prompt_tokens: 60, total_tokens: 55 })], null],
    ['a total that is not the sum', [text('a'), stop, compatUsage({ ...early, total_tokens: 90 })], null],
    [
      'an older count that comes again',
      [text('a'), stop, compatUsage(tokens(60, 18)), compatUsage(early)],
      null,
    ],
    ['words that cost nothing', [text('a'), stop, compatUsage(tokens(60, 0))], null],
    ['words after the counts', [stop, compatUsage(tokens(60, 18)), text('a')], null],
    [
      'a count that grows with the answer',
      [text('a', early), text('b', tokens(60, 9)), stop, compatUsage(tokens(60, 18))],
      { input: 60, output: 18 },
    ],
  ]);
  const counts = (usage: JsonObject): JsonObject => compatUsage(usage) as JsonObject;
  const [large, small] = [counts(tokens(73, 11)), counts(tokens(73, 4))];
  const only = counts({ prompt_tokens: 73 });
  const thought = (reasoning_tokens: number): Json =>
    counts({ ...tokens(73, 11), completion_tokens_details: { reasoning_tokens } });
  await bills(t, 'openai_compatible', [
    ['a lower count behind one that leaves it out', [text('a'), stop, large, only, small], null],
    ['a higher final count after a final one', [text('a'), stop, small, large], null],
    ['the same counts twice', [text('a'), stop, large, large], { input: 73, output: 11 }],
    ['counts that a last piece leaves out', [text('a'), stop, large, only], { input: 73, output: 11 }],
    ['an output that was only seen on the way', [text('a', tokens(73, 1)), stop, only], null],
    ['a total below nothing', [text('a'), stop, counts({ ...tokens(73, 11), total_tokens: -1 })], null],
    ['a broken total', [text('a'), stop, counts({ ...tokens(73, 11), total_tokens: 84.2 })], null],
    ['a count in words', [text('a'), stop, counts({ ...tokens(73, 11), total_tokens: '84' })], null],
    ['more reasoning than output', [text('a'), stop, thought(49)], null],
    ['reasoning within the output', [text('a'), stop, thought(9)], { input: 73, output: 11 }],
    [
      'more from the cache than was sent',
      [text('a'), stop, counts({ ...tokens(73, 11), prompt_tokens_details: { cached_tokens: 74 } })],
      null,
    ],
  ]);
  // A side that the end leaves out is worked out, and has to stand up to what was said before all the same.
  const none = { prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } };
  const way = (prompt_tokens: number, completion_tokens: number): JsonObject => ({
    ...{ prompt_tokens, completion_tokens },
  });
  const rest = counts({ prompt_tokens: 73, total_tokens: 77, ...none });
  await bills(t, 'openai_compatible', [
    ['an output worked out below the one seen', [text('a', way(73, 11)), stop, rest], null],
    ['an output worked out above it', [text('a', way(73, 1)), stop, rest], { input: 73, output: 4 }],
    [
      'an input worked out below the one seen',
      [text('a', way(73, 1)), stop, counts({ completion_tokens: 11, total_tokens: 80 })],
      null,
    ],
    [
      'an input below the one that an early total left',
      [text('a', { completion_tokens: 1, total_tokens: 74 }), stop, counts(tokens(60, 14))],
      null,
    ],
  ]);
  const answered = (usage: JsonObject): Json[] => [
    { type: 'response.created', response: { id: 'r', created_at: 1, model: 'main' } },
    { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'm' } },
    { type: 'response.output_text.delta', item_id: 'm', output_index: 0, content_index: 0, delta: 'a' },
    { type: 'response.output_item.done', output_index: 0, item: { type: 'message', id: 'm' } },
    { type: 'response.completed', response: { usage } },
  ];
  const both = { input_tokens: 73, output_tokens: 11, total_tokens: 84 };
  await bills(t, 'openai', [
    ['a whole one', answered(both), { input: 73, output: 11 }],
    ['a total below nothing', answered({ ...both, total_tokens: -1 }), null],
    ['a broken total', answered({ ...both, total_tokens: 84.2 }), null],
    ['more reasoning', answered({ ...both, output_tokens_details: { reasoning_tokens: 49 } }), null],
  ]);
  const part = (words: string, output: number | null, finishReason?: string): Json => ({
    candidates: [
      {
        content: { role: 'model', parts: words === '' ? [] : [{ text: words }] },
        ...{ index: 0, ...(finishReason === undefined ? {} : { finishReason }) },
      },
    ],
    ...(output === null
      ? {}
      : {
          usageMetadata: {
            ...{ promptTokenCount: 50, candidatesTokenCount: output, totalTokenCount: 50 + output },
          },
        }),
  });
  const thinking = (frame: Json, more: JsonObject): Json => {
    const f = frame as { usageMetadata: JsonObject };
    return { ...f, usageMetadata: { ...f.usageMetadata, ...more } };
  };
  await bills(t, 'google', [
    ['an end without counts', [part('a', 1), part('b', null), part('', null, 'STOP')], null],
    ['an end with them', [part('a', 1), part('b', 7, 'STOP')], { input: 50, output: 7 }],
    [
      'reasoning beside the answer',
      [thinking(part('a', 11, 'STOP'), { thoughtsTokenCount: 6, totalTokenCount: 67 })],
      { input: 50, output: 17 },
    ],
    ['a total below nothing', [thinking(part('a', 11, 'STOP'), { totalTokenCount: -1 })], null],
    ['two ends that differ', [part('a', 4, 'STOP'), part('', 11, 'STOP')], null],
    [
      'less than the answer and the reasoning seen',
      [
        thinking(part('a', 11), { thoughtsTokenCount: 6, totalTokenCount: null }),
        thinking(part('b', null, 'STOP'), { promptTokenCount: 50, totalTokenCount: 60 }),
      ],
      null,
    ],
    [
      'reasoning that was only seen on the way',
      [
        thinking(part('a', 1), { thoughtsTokenCount: 6, totalTokenCount: null }),
        thinking(part('b', 11, 'STOP'), { totalTokenCount: null }),
      ],
      null,
    ],
  ]);
  const block = (words: string): Json[] => [
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words } },
    { type: 'content_block_stop', index: 0 },
  ];
  const end = (usage: JsonObject, stop_reason: string | null = 'end_turn'): Json => ({
    ...{ type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage },
  });
  const over = { type: 'message_stop' };
  await bills(t, 'anthropic', [
    // The input was stated at the start and the output at the end, as documented.
    ['two halves', [...block('hello'), end({ output_tokens: 6 }), over], { input: 1, output: 6 }],
    [
      'two ends that differ',
      [
        ...block('hello'),
        end({ output_tokens: 11 }),
        end({ input_tokens: 1 }),
        end({ output_tokens: 4 }),
        over,
      ],
      null,
    ],
    [
      'more reasoning than output',
      [...block('hello'), end({ output_tokens: 6, output_tokens_details: { thinking_tokens: 7 } }), over],
      null,
    ],
    ['a count without an end', [...block('hello'), end({ output_tokens: 6 }, null), over], null],
  ]);
});

test('usage.opening_estimate: the input that Anthropic states at the start is an estimate, and the last count is the bill', async (t) => {
  const said = (usage: JsonObject, stop_reason: string | null = 'end_turn'): Json => ({
    ...{
      type: 'message_delta',
      delta: { stop_reason, stop_sequence: null },
      usage: { output_tokens: 6, ...usage },
    },
  });
  const answer = (...ends: Json[]): Json[] => [
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
    { type: 'content_block_stop', index: 0 },
    ...[...ends, { type: 'message_stop' }],
  ];
  // The server opens every stream with one fresh token.
  await bills(t, 'anthropic', [
    [
      'a wholly cached prompt',
      answer(said({ input_tokens: 0, cache_read_input_tokens: 90 })),
      { input: 0, output: 6 },
    ],
    [
      'a longer one',
      answer(said({ input_tokens: 12, cache_read_input_tokens: 90 })),
      { input: 12, output: 6 },
    ],
    ['a lower count without an end', answer(said({ input_tokens: 0 }, null)), null],
    ['a lower count after the last', answer(said({ input_tokens: 12 }), said({ input_tokens: 0 })), null],
  ]);
  const lab = await vendor(t, 'anthropic', [
    { events: [{ raw: answer(said({ input_tokens: 0, cache_read_input_tokens: 90 })) }] },
  ]);
  const [bill] = usageOf(await lab.ask({ chain: MAIN }));
  assert.deepEqual([bill?.estimated, bill?.usage.input, bill?.usage.cachedRead], [false, 0, 90]);
});

const refusal = (category: string | null, output = 0): Turn => ({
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
            ...{ input_tokens: 143, output_tokens: output, cache_read_input_tokens: 0 },
            cache_creation_input_tokens: 0,
          },
        },
        { type: 'message_stop' },
      ],
    },
  ],
});

test('usage.never_lower: whatever is said and left out, no bill counts less than was seen or followed before', () => {
  const [none, few, many] = [undefined, 2, 5];
  const frames = [none, few, many].flatMap((input) =>
    [none, 1, 3].flatMap((output) =>
      [none, 1].flatMap((thought) => [none, 5, 6, 8, 9].map((total) => ({ input, output, thought, total }))),
    ),
  );
  for (const reasoningApart of [false, true]) {
    /** Both sides as far as one frame gives them, the one that it leaves out worked out from its total. */
    const sides = ({ input, output, thought = 0, total }: (typeof frames)[number]) => {
      const out = output === undefined ? undefined : output + (reasoningApart ? thought : 0);
      return {
        input: input ?? (out === undefined || total === undefined ? 0 : total - out),
        output: out ?? (input === undefined || total === undefined ? thought : total - input),
      };
    };
    let bills = 0;
    for (const early of frames)
      for (const late of frames) {
        const meter = new Meter({
          ...{ input: 'input', output: 'output', total: 'total', cachedRead: 'cached', reasoning: 'thought' },
          ...(reasoningApart ? { reasoningApart } : {}),
        });
        meter.see({ content: true, end: false, usage: early });
        meter.see({ content: false, end: true, usage: late });
        const bill = meter.usage();
        if (bill === null) continue;
        bills += 1;
        const [a, b] = [sides(early), sides(late)];
        const said = JSON.stringify([early, late, bill]);
        assert.ok(bill.input >= Math.max(a.input, b.input), said);
        assert.ok(bill.output >= Math.max(a.output, b.output), said);
      }
    assert.ok(bills > 100);
  }
});

test('refusal.billing: equal counts cost nothing or the full price, as the vendor documents it', async (t) => {
  const unbilled = { early: ['cyber', null] };
  const said = refusal(null, 3).events[0] as { raw: Json[] };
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
  // The start of each answer counts one token of output, so an end with none is not the whole of it.
  const turns = [refusal(null), refusal('cyber'), refusal('bio', 3), late, refusal('bio')];
  const lab = await vendor(t, 'anthropic', turns, { unbilled });
  const costs: unknown[] = [];
  for (let i = 0; i < 5; i++) {
    const events = await lab.ask({ chain: MAIN });
    assert.equal(stopOf(events), 'refused');
    const [bill] = usageOf(events);
    costs.push([bill?.costMicro, bill?.estimated]);
  }
  assert.deepEqual(costs, [
    [0, false],
    [0, false],
    [286 + 30, false],
    [286 + 30, false],
    [lab.gate.before_[4]?.worstCaseMicro, true],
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

test('structured.async: a schema whose check gives no answer at once is refused before anything is held', async (t) => {
  const lab = await vendor(t, 'openai', []);
  const e = errorOf(await lab.ask({ chain: MAIN, output: { $async: true, type: 'integer' } }));
  assert.equal(e?.code, 'invalid_argument');
  assert.deepEqual([lab.server.calls().length, lab.gate.before_.length], [0, 0]);
});

test('cache.stated: each format states its cached and written tokens where its reference says, or they are unreported', async (t) => {
  const block = [
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a' } },
    { type: 'content_block_stop', index: 0 },
  ];
  const answers: Record<Wire, (counts: JsonObject) => Json[]> = {
    anthropic: (usage) => [
      ...block,
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
      { type: 'message_stop' },
    ],
    openai: (usage) => [
      { type: 'response.completed', sequence_number: 9, response: { incomplete_details: null, usage } },
    ],
    google: (usageMetadata) => [
      {
        candidates: [{ content: { role: 'model', parts: [{ text: 'a' }] }, index: 0, finishReason: 'STOP' }],
        usageMetadata,
      },
    ],
    openai_compatible: (usage) => [chunk({ content: 'a' }), chunk({}, 'stop'), compatUsage(usage)],
  };
  const io = { input_tokens: 100, output_tokens: 2 };
  const chat = { prompt_tokens: 100, completion_tokens: 2, total_tokens: 102 };
  const gemini = { promptTokenCount: 100, candidatesTokenCount: 2, totalTokenCount: 102 };
  // Anthropic counts the cached and the written tokens beside the fresh ones, the others within the input.
  const table: [Wire, JsonObject, number[], string[]][] = [
    [
      'anthropic',
      { ...io, input_tokens: 60, cache_read_input_tokens: 30, cache_creation_input_tokens: 10 },
      ...([[60, 30, 10], []] as [number[], string[]]),
    ],
    ['anthropic', io, [100, 0, 0], ['cachedRead', 'cacheWrite']],
    [
      'openai',
      { ...io, total_tokens: 102, input_tokens_details: { cached_tokens: 30, cache_write_tokens: 10 } },
      ...([[60, 30, 10], []] as [number[], string[]]),
    ],
    ['openai', { ...io, total_tokens: 102 }, [100, 0, 0], ['cachedRead', 'cacheWrite']],
    ['google', { ...gemini, cachedContentTokenCount: 30 }, [70, 30, 0], ['cacheWrite']],
    ['google', gemini, [100, 0, 0], ['cachedRead', 'cacheWrite']],
    [
      'openai_compatible',
      { ...chat, prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 10 } },
      ...([[60, 30, 10], []] as [number[], string[]]),
    ],
    ['openai_compatible', chat, [100, 0, 0], ['cachedRead', 'cacheWrite']],
  ];
  for (const [wire, counts, [input, cachedRead, cacheWrite], unreported] of table) {
    const lab = await vendor(t, wire, [{ events: [{ raw: answers[wire](counts) }] }]);
    const [bill] = usageOf(await lab.ask({ chain: MAIN }));
    const u = bill?.usage;
    assert.deepEqual(
      [u?.input, u?.cachedRead, u?.cacheWrite, u?.unreported ?? []],
      [input, cachedRead, cacheWrite, unreported],
      wire,
    );
  }
});

test('cache.life_sent: a longer life of the cache is held and paid only where the request asks for one', async (t) => {
  const usage = { input: 1_000, cacheWrite: 100, output: 2 };
  const answer: Turn = { events: [{ text: 'a' }, { usage }, { stop: 'end' }] };
  const prices = () => [{ input: 4, cachedRead: 0.2, cacheWrite: 5, cacheWriteLong: 8, output: 20 }];
  const plain = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hello' }] }];
  const marked = plain.map((m) => ({ ...m, cacheMark: true as const }));
  for (const [wire, messages, dearer] of [
    ['google', marked, false],
    ['openai_compatible', marked, false],
    ['anthropic', plain, false],
    ['anthropic', marked, true],
    ['openai', plain, true],
  ] as const) {
    const lab = await vendor(t, wire, [answer, answer], { prices });
    const bodies: string[] = [];
    const costs: (number | undefined)[] = [];
    for (const cacheTtl of ['short', 'long'] as const) {
      const [bill] = usageOf(await lab.ask({ chain: MAIN, messages, cacheTtl }));
      costs.push(bill?.costMicro);
      bodies.push(lab.server.calls().at(-1)?.body ?? '');
    }
    const [short, long] = lab.gate.before_;
    assert.equal(bodies[0] !== bodies[1], dearer, wire);
    assert.equal((long?.worstCaseMicro ?? 0) > (short?.worstCaseMicro ?? 0), dearer, wire);
    assert.equal((costs[1] ?? 0) > (costs[0] ?? 0), dearer, wire);
  }
});

test('window.fallback: a request that does not fit into the window of the next model is not sent there', async (t) => {
  const lab = await twoProviders(t, [fails({ code: 'provider_capacity' })]);
  const small = lab.profile('two', 'openai_compatible', {
    models: [{ ...settings('main'), contextTokens: 128, maxOutputTokens: 25 }],
  });
  await lab.ready();
  const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'x'.repeat(8_000) }] }];
  const e = errorOf(await lab.ask({ chain: [ONE, { ...TWO, profile: small }], messages }));
  assert.deepEqual(
    [e?.code, e?.skipped?.map((s) => s.why)], // While the large one rests, a shorter request is what helps.
    ['context_too_long', ['cooling', 'too_long']],
  );
  assert.equal(e?.ref?.profile, small);
  assert.deepEqual([lab.server.calls().length, lab.gate.before_.length], [1, 1]);
  lab.script.add(says('two', 'main'));
  assert.equal(textOf(await lab.ask({ chain: [{ ...TWO, profile: small }] })), 'two');
  lab.gate.check();
  // Whatever failed before it or after it, a shorter request is what helps, and the failure is told beside it.
  await lab.clock.advance(3_600_000);
  const both = [ONE, { ...TWO, profile: small }];
  for (const chain of [both, both.toReversed()]) {
    lab.script.add(fails({ code: 'provider_error' }));
    const failed = errorOf(await lab.ask({ chain, messages }));
    assert.deepEqual([failed?.code, failed?.retryable], ['context_too_long', false]);
    assert.match(failed?.detail ?? '', /status 500/);
    assert.deepEqual(failed?.skipped?.map((s) => s.why).sort(), ['failed', 'too_long']);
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
