import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';
import { test } from 'node:test';
import type { CanonicalMessage } from '../../src/models/types.ts';
import { errorOf, refOf, textOf, until, user } from '../support/model-lab.ts';
import type { ScriptError } from '../support/scripted-provider/script.ts';
import { ONE, TWO, fails, says, settings, twoProviders } from '../support/two-providers.ts';

const chain = [ONE, TWO];
const HOUR = 60 * 60_000;

test('chain.capacity: 429, 503, 529, a server error and an empty account move on in order; 400 and refusal do not', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  const moves: ScriptError[] = [
    ...[{ code: 'provider_capacity' as const }, { code: 'provider_capacity' as const, status: 503 }],
    ...[{ code: 'provider_capacity' as const, status: 529 }, { code: 'provider_error' as const }],
    ...[{ code: 'provider_quota' as const }, { code: 'provider_auth' as const }],
  ];
  for (const error of moves) {
    lab.script.add(fails(error), says('from two', 'main'));
    const events = await lab.ask({ chain });
    assert.equal(textOf(events), 'from two', JSON.stringify(error));
    assert.equal(errorOf(events), undefined);
    assert.equal(refOf(events)?.provider, 'two');
    await lab.clock.advance(HOUR);
  }
  for (const code of ['invalid_argument', 'context_too_long'] as const) {
    lab.script.add(fails({ code }));
    assert.equal(errorOf(await lab.ask({ chain }))?.code, code);
  }
  lab.script.add({ events: [{ stop: 'refused' }] });
  const refused = (await lab.ask({ chain })).at(-1);
  assert.ok(refused?.type === 'stop' && refused.reason === 'refused');
  lab.script.check();
  lab.gate.check();
});

test('chain.capacity: silence of 120 seconds, or of 60 within a stream, moves on', async (t) => {
  const lab = await twoProviders(t, [
    { events: [{ stall_ms: 10 * HOUR }] },
    says('from two'),
    { events: [{ think: 'hm' }, { stall_ms: 10 * HOUR }] },
    says('from two'),
  ]);
  await lab.ready();
  for (const [ms, played] of [
    [120_000, 1],
    [60_000, 3],
  ] as const) {
    const answer = lab.ask({ chain });
    await until('the request', () => lab.script.seen.length === played);
    // The first byte of the second one has to be here before its silence begins.
    if (played === 3) for (let i = 0; i < 200; i++) await lab.clock.advance(0);
    await lab.clock.advance(ms - 1);
    assert.equal(lab.script.seen.length, played);
    await lab.clock.advance(1);
    assert.equal(textOf(await answer), 'from two');
  }
  lab.gate.check();
});

test('chain.no_switch_after_output: after one piece of text or one call, a cut stream ends in an error', async (t) => {
  const lab = await twoProviders(t, [
    { events: [{ text: 'half' }, { cut: true }] },
    { events: [{ tool_call: { name: 'files', args: {} } }, { cut: true }] },
    { events: [{ text: 'half' }, { error: { code: 'provider_capacity', status: 529 } }] },
  ]);
  await lab.ready();
  for (const code of ['provider_error', 'provider_error', 'provider_capacity']) {
    const e = errorOf(await lab.ask({ chain }));
    assert.deepEqual([e?.code, e?.hadOutput], [code, true]);
  }
  assert.equal(lab.server.calls().length, 3);
  lab.script.check();
});

test('chain.cooling: a cooled provider gets no request until its time, which doubles up to 15 minutes', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  const two = lab.first;
  for (const minutes of [1, 2, 4, 8, 15, 15]) {
    lab.script.add(fails({ code: 'provider_capacity', status: 503 }), says('two'));
    await lab.ask({ chain });
    await lab.clock.advance(minutes * 60_000 - 1);
    lab.script.add(says('two', 'main'));
    assert.equal(textOf(await lab.ask({ chain })), 'two');
    assert.equal(
      lab.host
        .port('modelControl')
        .profiles()
        .find((p) => p.profile === two)?.state,
      'cooling',
    );
    await lab.clock.advance(1);
  }
  // A stated time counts, and it outlives a success at the other provider.
  lab.script.add(fails({ code: 'provider_capacity', retryAfterMs: 7 * 60_000 }));
  const only = errorOf(await lab.ask({ chain: [ONE] }));
  const until = new Date(lab.clock.now() + 7 * 60_000).toISOString();
  assert.equal(only?.code, 'provider_capacity');
  assert.ok(only.detail.includes(until), only.detail);
  const again = errorOf(await lab.ask({ chain: [ONE] }));
  assert.ok(again?.code === 'provider_capacity' && again.detail.includes(until), again?.detail);
  await lab.clock.advance(7 * 60_000);
  lab.script.add(says('one', 'strong'), fails({ code: 'provider_capacity', status: 503 }));
  assert.equal(textOf(await lab.ask({ chain })), 'one');
  // After a success the first wait is a minute again.
  await lab.ask({ chain: [ONE] });
  await lab.clock.advance(60_000);
  lab.script.add(says('one', 'strong'));
  assert.equal(textOf(await lab.ask({ chain })), 'one');
  lab.script.check();
});

test('chain.capacity: a stated wait of 5 seconds or less is waited for once, on the same model', async (t) => {
  const short = fails({ code: 'provider_capacity', retryAfterMs: 5_000 });
  const lab = await twoProviders(t, [short, says('one', 'strong'), short, short, says('two', 'main')]);
  await lab.ready();
  for (const [words, before] of [
    ['one', 1],
    ['two', 3],
  ] as const) {
    const answer = lab.ask({ chain });
    await until(
      'the wait',
      () => lab.f.lines.filter((l) => l.includes('models.wait')).length === (before + 1) / 2,
    );
    await lab.clock.advance(4_999);
    assert.equal(lab.server.calls().length, before);
    await lab.clock.advance(1);
    assert.equal(textOf(await answer), words);
  }
  lab.script.check();
});

test('chain.unreachable: a local server that is not there counts as out of capacity and is never paid', async (t) => {
  const lab = await twoProviders(t, [says('two', 'main')]);
  await lab.ready();
  const closed = createServer().listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const { port } = closed.address() as AddressInfo;
  await new Promise((resolve) => closed.close(resolve));
  lab.profile('local', 'openai_compatible', {
    ...{ baseUrl: `http://127.0.0.1:${port}/v1`, auth: 'none', models: [settings('own')] },
  });
  lab.allow('personal', 'local', { models: ['own'] });
  lab.price('local', 'own', { input: 0, output: 0 });
  const own = { provider: 'local', model: 'own' };
  assert.equal(textOf(await lab.ask({ chain: [own, TWO] })), 'two');
  assert.equal(lab.gate.after_[0]?.r, null);
  // With nobody else it is waited for once, as it may be back in a moment.
  const alone = lab.ask({ chain: [own] });
  await until('the wait', () => lab.f.lines.some((l) => l.includes('models.wait')));
  await lab.clock.advance(5_100);
  assert.equal(errorOf(await alone)?.code, 'provider_capacity');
});

test('chain.reasoning_only: an answer that is all reasoning is an error and the next model answers', async (t) => {
  const empty = { events: [{ think: 'and on it goes' }, { stop: 'length' as const }] };
  const lab = await twoProviders(t, [empty, says('two', 'main'), empty]);
  await lab.ready();
  const events = await lab.ask({ chain });
  assert.equal(textOf(events), 'two');
  // It was paid for, and its state is not passed on.
  assert.equal(events.filter((e) => e.type === 'usage').length, 2);
  assert.ok(!events.some((e) => e.type === 'opaque'));
  const alone = errorOf(await lab.ask({ chain: [ONE] }));
  assert.ok(alone?.code === 'provider_error' && /reasoning used up/.test(alone.detail));
  lab.script.check();
});

test('chain.switch_drops_state: the next provider, model, profile or key gets the whole history without any state', async (t) => {
  const lab = await twoProviders(t, []);
  const other = lab.profile('one', 'anthropic', { models: [settings('strong')] });
  await lab.ready();
  const from = { ...ONE, profile: lab.first };
  const messages: CanonicalMessage[] = [user('first question')];
  lab.script.add({
    events: [
      ...[{ think: 'hm' }, { text: 'I look' }, { tool_call: { name: 'files', args: { op: 'list' } } }],
      { stop: 'tool_calls' },
    ],
  });
  const events = await lab.ask({ chain: [from], messages });
  const call = events.find((e) => e.type === 'tool_call');
  const state = events.find((e) => e.type === 'opaque')?.block;
  assert.ok(call !== undefined && state !== undefined);
  messages.push(
    { role: 'assistant', content: [state, { type: 'text', text: 'I look' }, call] },
    {
      role: 'user',
      content: [
        { type: 'tool_result', callId: call.id, content: [{ type: 'text', text: 'a.txt' }], isError: false },
      ],
    },
  );
  const sent = async (chainNow: typeof chain): Promise<string> => {
    lab.script.add(says('done'));
    assert.equal(textOf(await lab.ask({ chain: chainNow, messages })), 'done');
    return lab.server.calls().at(-1)?.body ?? '';
  };
  const signature = /"signature":"(state1\.\w+)"/;
  assert.match(await sent([from]), signature);
  for (const to of [TWO, { ...ONE, profile: other }]) {
    const text = await sent([to]);
    assert.ok(!/state1|signature|thinking":"hm/.test(text), text);
    for (const words of ['first question', 'I look', 'a.txt'])
      assert.equal(text.split(words).length, 2, words);
    assert.equal(text.split(call.id).length, 3);
  }
  lab.secrets.set(`provider.one.${lab.first}`, 'another-key-of-the-same-profile');
  assert.doesNotMatch(await sent([from]), signature);
});
