import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ErrorCode, JsonObject } from '@xinu/proto';
import type { CanonicalMessage, ContentBlock, ModelEvent, ToolSchema, Wire } from '../../src/models/types.ts';
import { type Lab, WIRES, dayPrice, errorOf, modelLab, textOf, until, user } from '../support/model-lab.ts';
import type { ScriptError, ScriptModel, Turn } from '../support/scripted-provider/script.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import type { TestContext } from 'node:test';

const tool = (name: string): ToolSchema => ({
  ...{ name, description: `The tool ${name}` },
  parameters: { type: 'object', properties: { op: { type: 'string' } } },
});
const model: ScriptModel = {
  ...{ provider: 'fake', model: 'main', contextTokens: 200_000, maxOutputTokens: 8_000 },
  capabilities: ['images', 'cache', 'reasoning'],
};
const MAIN = [{ provider: 'fake', model: 'main' }];

/** One provider with the model `main`, in one wire format. */
async function route(
  t: TestContext,
  wire: Wire,
  turns: Turn[],
  more: Partial<ScriptModel> = {},
): Promise<Lab> {
  const m = { ...model, ...more };
  const lab = await modelLab(t, { models: [m], turns });
  lab.profile('fake', wire, {
    models: [
      {
        ...{
          id: 'main',
          contextTokens: m.contextTokens,
          maxOutputTokens: 8_000,
          capabilities: m.capabilities,
        },
        ...(wire === 'openai_compatible' ? { efforts: ['low', 'medium', 'high'] } : {}),
      },
    ],
  });
  lab.allow('personal', 'fake');
  lab.price('fake', 'main', dayPrice('main'));
  await lab.ready();
  return lab;
}
/** What the harness stores of an answer: the blocks in the order they came. */
function answerOf(events: ModelEvent[]): CanonicalMessage {
  const content: ContentBlock[] = [];
  const texts = new Map<number, { type: 'text'; text: string }>();
  for (const e of events) {
    if (e.type === 'text') {
      let b = texts.get(e.index);
      if (b === undefined) {
        b = { type: 'text', text: '' };
        texts.set(e.index, b);
        content.push(b);
      }
      b.text += e.text;
    } else if (e.type === 'opaque') content.push(e.block);
    else if (e.type === 'tool_call')
      content.push({ type: 'tool_call', id: e.id, name: e.name, args: e.args });
  }
  return { role: 'assistant', content };
}
const calls = (events: ModelEvent[]) => events.filter((e) => e.type === 'tool_call');
const body = (lab: Lab, n: number): JsonObject =>
  JSON.parse(lab.server.calls()[n]?.body ?? '{}') as JsonObject;

test('contract.usage: a silent Anthropic turn pays only for the prompt', async (t) => {
  const lab = await route(t, 'anthropic', [
    { events: [{ text: '' }, { usage: { input: 123, output: 0 } }, { stop: 'end' }] },
  ]);
  const events = await lab.ask({ chain: MAIN });
  const bill = events.find((e) => e.type === 'usage');
  assert.deepEqual(
    [textOf(events), bill?.estimated, bill?.usage.output, bill?.costMicro],
    ['', false, 0, 246],
  );
  lab.script.check();
  lab.gate.check();
});

for (const wire of WIRES) {
  test(`contract.streaming: ${wire}`, async (t) => {
    const turns: Turn[] = [{ events: [{ text: 'Ein Gruß, 你好, in pieces', chunks: 4 }, { stop: 'end' }] }];
    const lab = await route(t, wire, turns);
    const events = await lab.ask({ chain: MAIN });
    const parts = events.filter((e) => e.type === 'text');
    assert.ok(parts.filter((p) => !p.done).length >= 2);
    assert.equal(textOf(events), 'Ein Gruß, 你好, in pieces');
    assert.deepEqual(parts.map((p) => p.done).filter(Boolean), [true]);
    assert.deepEqual(
      events.slice(-2).map((e) => e.type),
      ['usage', 'stop'],
    );
    assert.equal(lab.server.calls().length, 1);
    lab.script.check();
    lab.gate.check();
  });

  test(`contract.parallel_calls: ${wire}`, async (t) => {
    const lab = await route(t, wire, [
      {
        expect: { tools: ['files', 'mail'] },
        events: [
          { tool_call: { name: 'files', args: { op: 'list' } } },
          { tool_call: { name: 'mail', args: {} } },
          { stop: 'tool_calls' },
        ],
      },
      { events: [{ text: 'Both are done' }, { stop: 'end' }] },
    ]);
    const tools = [tool('files'), tool('mail')];
    const first = await lab.ask({ chain: MAIN, tools });
    const made = calls(first);
    assert.deepEqual(
      made.map((c) => [c.name, c.args]),
      [
        ['files', { op: 'list' }],
        ['mail', {}],
      ],
    );
    assert.equal(new Set(made.map((c) => c.id)).size, 2);
    const stop = first.at(-1);
    assert.ok(stop?.type === 'stop' && stop.reason === 'tool_calls');
    const result = (i: number, text: string): ContentBlock => ({
      ...{ type: 'tool_result', callId: made[i]?.id ?? '', isError: i === 1 },
      content: [{ type: 'text', text }],
    });
    // The results come back in the other order, in two messages; they go out in one, in the order of the calls.
    const messages: CanonicalMessage[] = [
      ...[user('go'), answerOf(first)],
      ...[{ role: 'user' as const, content: [result(1, 'mail failed')] }],
      ...[
        {
          role: 'user' as const,
          content: [result(0, 'files listed'), { type: 'text' as const, text: 'and?' }],
        },
      ],
    ];
    const second = await lab.ask({ chain: MAIN, tools, messages });
    assert.equal(textOf(second), 'Both are done');
    const sent = lab.server.calls()[1]?.body ?? '';
    const places = ['files listed', 'mail failed', 'and?'].map((words) => sent.indexOf(words));
    assert.ok(!places.includes(-1), sent);
    assert.deepEqual(
      places,
      places.toSorted((a, b) => a - b),
      sent,
    );
    lab.script.check();
  });

  test(`contract.bad_calls: ${wire}`, async (t) => {
    const lab = await route(t, wire, [
      {
        events: [
          { tool_call: { name: 'files', args: { op: 'a' }, noId: true } },
          { tool_call: { name: 'files', args: { op: 'b' }, noId: true } },
          { stop: 'tool_calls' },
        ],
      },
      {
        events: [
          { raw_tool_call: { name: 'files', args: `{broken${'x'.repeat(3_000)}` } },
          { stop: 'tool_calls' },
        ],
      },
    ]);
    const first = calls(await lab.ask({ chain: MAIN, tools: [tool('files')] }));
    assert.deepEqual(
      first.map((c) => c.id),
      ['call_1_0', 'call_1_1'],
    );
    const broken = await lab.ask({ chain: MAIN, tools: [tool('files')] });
    if (wire === 'google') {
      // It parses the arguments itself and reports a call it could not write.
      assert.equal(errorOf(broken)?.code, 'provider_error');
      return;
    }
    const args = calls(broken)[0]?.args as { invalid: string };
    assert.ok(args.invalid.startsWith('{broken'));
    assert.equal(args.invalid.length, 2_000);
  });

  test(`contract.interruption: ${wire}`, async (t) => {
    const lab = await route(t, wire, [
      {
        events: [
          { text: 'one two three', chunks: 3 },
          { stall_ms: 60_000_000 },
          { text: 'never' },
          { stop: 'end' },
        ],
      },
      { events: [{ text: 'again' }, { stop: 'end' }] },
    ]);
    const stop = new AbortController();
    const events: ModelEvent[] = [];
    let stopped = 0;
    for await (const e of lab.stream({ chain: MAIN }, stop.signal)) {
      events.push(e);
      if (events.length === 3) {
        stopped = performance.now();
        stop.abort();
      }
    }
    assert.equal(events.length, 3);
    await until('the connection to close', () => lab.server.calls()[0]?.closed === true);
    // 200 ms is the rule; a busy test machine gets more.
    assert.ok(performance.now() - stopped < 2_000);
    const settled = lab.gate.after_[0]?.r;
    assert.ok(settled?.estimated === true && settled.costMicro === lab.gate.before_[0]?.worstCaseMicro);
    assert.equal(textOf(await lab.ask({ chain: MAIN })), 'again');
    lab.gate.check();
    lab.script.check();
  });

  test(`contract.usage: ${wire}`, async (t) => {
    const said = { input: 1_000, cachedRead: 500, cacheWrite: 200, output: 50 };
    const counted = wire === 'anthropic' || wire === 'openai';
    const lab = await route(t, wire, [
      { events: [{ text: 'a' }, { usage: said }, { stop: 'end' }] },
      { events: [{ text: 'b' }, { usage: 'omit' }, { stop: 'end' }] },
    ]);
    const usage = (await lab.ask({ chain: MAIN })).find((e) => e.type === 'usage');
    // Where writes are not counted, each fresh token may have been one and is paid as one.
    assert.deepEqual(usage?.usage, {
      ...{ ...said, units: {} },
      ...(counted ? {} : { cacheWrite: 0, unreported: ['cacheWrite'] }),
    });
    assert.equal(usage.costMicro, (counted ? 2_000 + 500 : 2_500) + 50 + 500);
    assert.equal(usage.estimated, !counted);
    // Anthropic states the input when a stream begins, so its usage is never missing altogether.
    if (wire === 'anthropic') return;
    const none = (await lab.ask({ chain: MAIN })).find((e) => e.type === 'usage');
    assert.ok(none?.estimated === true && none.costMicro === lab.gate.before_[1]?.worstCaseMicro);
  });

  test(`contract.errors: ${wire}`, async (t) => {
    const table: [ScriptError, ErrorCode, boolean][] = [
      [{ code: 'provider_capacity' }, 'provider_capacity', true],
      [{ code: 'provider_capacity', status: 503 }, 'provider_capacity', true],
      [{ code: 'provider_capacity', status: 529 }, 'provider_capacity', true],
      [{ code: 'provider_quota' }, 'provider_quota', false],
      [{ code: 'provider_quota', status: 429 }, 'provider_quota', false],
      [{ code: 'provider_auth' }, 'provider_auth', false],
      [{ code: 'provider_auth', status: 403 }, 'provider_auth', false],
      [{ code: 'context_too_long' }, 'context_too_long', false],
      [{ code: 'invalid_argument' }, 'invalid_argument', false],
      [{ code: 'provider_error' }, 'provider_error', true],
      [{ code: 'model_missing' }, 'provider_error', true],
    ];
    const lab = await route(t, wire, []);
    for (const [error, code, again] of table) {
      lab.script.add({ events: [{ error }] });
      const events = await lab.ask({ chain: MAIN });
      const e = errorOf(events);
      const name = `${wire} ${JSON.stringify(error)}`;
      assert.equal(e?.code, code, `${name}: ${e?.detail}`);
      assert.deepEqual([e.retryable, e.hadOutput, e.ref?.model], [again, false, 'main'], name);
      // Refused at the door is taken as free; for anything else all that was held counts.
      const bill = events.find((x) => x.type === 'usage');
      const held = lab.gate.before_.at(-1)?.worstCaseMicro;
      const [status] = [/status (\d+)/.exec(e.detail)?.[1]].map(Number);
      const free = [401, 402, 403, 404, 413, 429].includes(status ?? 0);
      assert.deepEqual([bill?.costMicro, bill?.assumedFreeMicro], free ? [0, held] : [held, undefined], name);
      await lab.clock.advance(20 * 60_000);
    }
    assert.equal(lab.server.calls().length, table.length);
    lab.gate.check();
  });

  test(`contract.broken_stream: ${wire}`, async (t) => {
    const lab = await route(t, wire, [
      { events: [{ text: 'half of' }, { cut: true }] },
      { events: [{ text: 'half of' }, { error: { code: 'provider_error' } }] },
      { events: [{ cut: true }] },
    ]);
    for (const hadOutput of [true, true, false]) {
      const events = await lab.ask({ chain: MAIN });
      const e = events.at(-1);
      assert.ok(e?.type === 'error', JSON.stringify(events));
      assert.deepEqual([e.code, e.hadOutput], ['provider_error', hadOutput]);
    }
    lab.gate.check();
  });

  test(`contract.catalogue: ${wire}`, async (t) => {
    const lab = await route(t, wire, []);
    const info = (await lab.host.port('modelClient').catalogue())[0];
    assert.deepEqual(
      [info?.provider, info?.model, info?.contextTokens, info?.priced],
      ['fake', 'main', 200_000, true],
    );
    assert.deepEqual(info?.capabilities, ['images', 'cache', 'reasoning']);
    assert.deepEqual(info?.efforts, ['low', 'medium', 'high']);
    const asked = lab.server.requests.find((r) => r.method === 'GET');
    assert.ok(asked?.path.includes('/models'));
    lab.script.check();
  });

  test(`contract.images: ${wire}`, async (t) => {
    const lab = await route(t, wire, [{ events: [{ text: '417' }, { stop: 'end' }] }]);
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const { sha256 } = await lab.host.port('blobs').put(
      (async function* () {
        yield await Promise.resolve(png);
      })(),
      { mediaType: 'image/png', origin: 'owner', labels: NO_LABELS, maxBytes: 1_000 },
    );
    const image: ContentBlock = { type: 'image', blob: sha256, mediaType: 'image/png' };
    const ask = {
      chain: MAIN,
      messages: [{ role: 'user' as const, content: [image, ...user('read it').content] }],
    };
    assert.equal(textOf(await lab.ask(ask)), '417');
    const sent = lab.server.calls()[0]?.body ?? '';
    assert.ok(sent.includes(png.toString('base64')));
    // Its bytes are counted by the image, not by the byte.
    const held = lab.gate.before_[0]?.requestBytes ?? 0;
    assert.equal(held, Buffer.byteLength(sent) - png.toString('base64').length);
  });

  test(`contract.unlisted: ${wire}`, async (t) => {
    const lab = await route(t, wire, [{ events: [{ text: 'ok' }, { stop: 'end' }] }], { capabilities: [] });
    const image: ContentBlock = { type: 'image', blob: 'a'.repeat(64), mediaType: 'image/png' };
    const events = await lab.ask({ chain: MAIN, messages: [{ role: 'user', content: [image] }] });
    assert.equal(errorOf(events)?.code, 'unsupported');
    const foreign: ToolSchema = { ...tool('screen'), vendorTool: { provider: 'other', type: 'computer' } };
    assert.equal(errorOf(await lab.ask({ chain: MAIN, tools: [foreign] }))?.code, 'unsupported');
    assert.equal(lab.server.calls().length, 0);
    // No effort and no marks go to a model that does not list them.
    const marked = { system: [{ text: 'sys', cacheMark: true as const }], effort: 'high' as const };
    assert.equal(textOf(await lab.ask({ chain: MAIN, ...marked })), 'ok');
    const sent = lab.server.calls()[0]?.body ?? '';
    assert.ok(!/cache_control|effort|thinkingLevel/.test(sent), sent);
  });

  test(`contract.round_trip: ${wire}`, async (t) => {
    const binds = wire !== 'openai_compatible';
    const lab = await route(t, wire, [], { bindsHistory: binds });
    const messages: CanonicalMessage[] = [];
    const told: string[] = [];
    for (let n = 0; n < 10; n++) {
      const last = messages.at(-1)?.content.find((b) => b.type === 'tool_call');
      const text = `turn ${n}`;
      if (last === undefined) messages.push(user(text));
      else
        messages.push({
          role: 'user',
          content: [
            { type: 'tool_result', callId: last.id, content: [{ type: 'text', text }], isError: false },
          ],
        });
      told.push(text);
      const withCall = n % 2 === 0;
      lab.script.add({
        events: [
          ...[{ think: `thought ${n}` }, { text: `answer ${n}`, chunks: 2 }],
          ...(withCall ? [{ tool_call: { name: 'files', args: { op: `call ${n}` } } }] : []),
          { stop: withCall ? 'tool_calls' : 'end' },
        ],
      });
      const events = await lab.ask({
        chain: MAIN,
        messages,
        tools: [tool('files')],
        system: [{ text: 'sys' }],
      });
      assert.equal(errorOf(events), undefined, JSON.stringify(errorOf(events)));
      messages.push(answerOf(events));
      told.push(`answer ${n}`, ...(withCall ? [`call ${n}`] : []));
    }
    lab.script.check();
    // The last request holds everything once, in order, and every state that was given.
    const sent = lab.server.calls()[9]?.body ?? '';
    let at = 0;
    for (const words of told.slice(0, -1)) {
      assert.equal(sent.split(`${words}`).length, 2, words);
      assert.ok((at = sent.indexOf(words, at)) >= 0, words);
    }
    const states = lab.script.seen.at(-1)?.blocks.filter((b) => b.state !== undefined).length;
    assert.equal(states, binds ? 9 : 0);
    // What the harness keeps knows no vendor: only the state is opaque.
    const kinds = new Set(messages.flatMap((m) => m.content.map((b) => b.type)));
    assert.deepEqual([...kinds].sort(), ['provider_state', 'text', 'tool_call', 'tool_result']);
  });

  test(`structured.output: ${wire}`, async (t) => {
    const lab = await route(t, wire, [
      { events: [{ text: '{"n":7}', chunks: 3 }, { stop: 'end' }] },
      ...[
        { events: [{ stop: 'refused' as const }] },
        { events: [{ text: '{"n":7}' }, { stop: 'end' as const }] },
      ],
      ...[{ events: [{ text: '{"n":' }, { stop: 'length' as const }] }],
      ...[{ events: [{ text: '{"n":"seven"}' }, { stop: 'end' as const }] }],
    ]);
    const output: JsonObject = {
      ...{
        type: 'object',
        additionalProperties: false,
        required: ['n'],
        properties: { n: { type: 'integer' } },
      },
    };
    const good = await lab.ask({ chain: MAIN, output });
    assert.deepEqual(
      good.filter((e) => e.type === 'text').map((e) => e.text),
      ['{"n":7}'],
    );
    const native = wire !== 'openai_compatible';
    assert.equal(lab.script.seen[0]?.schema !== null, native);
    assert.equal(JSON.stringify(body(lab, 0)).includes('match this JSON Schema'), !native);
    // Refused, then right: the same model is asked once more, and both are paid for.
    const second = await lab.ask({ chain: MAIN, output });
    assert.equal(textOf(second), '{"n":7}');
    assert.equal(second.filter((e) => e.type === 'usage').length, 2);
    // Cut, then of another shape: an error, and nothing of either is passed on.
    const bad = await lab.ask({ chain: MAIN, output });
    assert.equal(errorOf(bad)?.code, 'provider_error');
    assert.deepEqual([textOf(bad), errorOf(bad)?.hadOutput], ['', false]);
    lab.script.check();
    lab.gate.check();
  });
}

test('render.stable_bytes: the same request is the same bytes a hundred times, whatever the order of its keys', async (t) => {
  for (const wire of WIRES) {
    const lab = await route(t, wire, []);
    const turned = {
      ...tool('files'),
      parameters: { properties: { op: { type: 'string' } }, type: 'object' },
    };
    for (let i = 0; i < 100; i++) {
      lab.script.add({ events: [{ text: 'x' }, { stop: 'end' }] });
      const tools = [i % 2 === 0 ? tool('files') : turned, tool('a')];
      await lab.ask({ chain: MAIN, tools, system: [{ text: 'sys', cacheMark: true }] });
    }
    lab.script.check();
    assert.equal(lab.server.calls().length, 100, wire);
    assert.equal(new Set(lab.server.calls().map((r) => r.body)).size, 1, wire);
    const { body: sent = '' } = lab.server.calls()[0] ?? {};
    const [files, a] = [sent.indexOf('The tool files'), sent.indexOf('The tool a')];
    assert.ok(files >= 0 && files < a, wire);
  }
});

test('marks.placed: too many marks lose the first system ones; the last one and those of the messages stay', async (t) => {
  const lab = await route(t, 'anthropic', [{ events: [{ text: 'x' }, { stop: 'end' }] }]);
  const system = [1, 2, 3, 4].map((n) => ({ text: `sys ${n}`, cacheMark: true as const }));
  const messages = [1, 2].map((n) => ({ ...user(`message ${n}`), cacheMark: true as const }));
  await lab.ask({ chain: MAIN, system, messages });
  const marked = (body(lab, 0)['system'] as JsonObject[])
    .filter((s) => 'cache_control' in s)
    .map((s) => s['text']);
  assert.deepEqual(marked, ['sys 3', 'sys 4']);
  assert.equal(lab.server.calls()[0]?.body.split('cache_control').length, 5);
});
