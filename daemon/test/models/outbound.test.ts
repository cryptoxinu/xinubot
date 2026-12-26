import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { loadedAdapters } from '../../src/models/adapters/index.ts';
import { isSubscriptionToken } from '../../src/models/secrets.ts';
import type { CanonicalMessage, ModelRequest } from '../../src/models/types.ts';
import { WIRES, dayPrice, errorOf, modelLab, textOf, until, user } from '../support/model-lab.ts';
import { SECRETS } from '../support/secrets.ts';
import { fake } from '../support/temp-store.ts';
import { ONE, TWO, fails, says, settings, twoProviders } from '../support/two-providers.ts';

const SRC = join(import.meta.dirname, '..', '..', 'src');
const chain = [ONE, TWO];

test('adapters.lazy: no adapter is loaded at the start, and requests are served while every catalogue hangs', async (t) => {
  // This file runs in a process of its own and this test is its first.
  assert.deepEqual(loadedAdapters(), []);
  const lab = await twoProviders(t, [says('from one')]);
  lab.server.catalogue = 'hang';
  await lab.ready(0);
  await until('both catalogue requests', () => lab.server.requests.length === 2);
  assert.deepEqual(loadedAdapters(), []);
  assert.deepEqual(
    (await lab.host.port('modelClient').catalogue()).map((m) => m.model),
    ['strong', 'main'],
  );
  assert.equal(textOf(await lab.ask({ chain })), 'from one');
  assert.deepEqual(loadedAdapters(), ['anthropic']);
  // After 10 seconds they count as unverified, and are asked for again after 1, 5, 30 and 30 minutes.
  await lab.clock.advance(10_000);
  const unverified = (): number =>
    lab.host
      .port('modelControl')
      .health()
      .filter((h) => h.state === 'unverified').length;
  await until('the health', () => unverified() === 2);
  lab.server.catalogue = 500;
  let asked = 2;
  for (const minutes of [1, 5, 30, 30]) {
    await lab.clock.advance(minutes * 60_000 - 1);
    assert.equal(lab.server.requests.filter((r) => r.method === 'GET').length, asked);
    await lab.clock.advance(1);
    asked += 2;
    await until(
      'the next requests',
      () => lab.server.requests.filter((r) => r.method === 'GET').length === asked,
    );
    await until('their end', () => lab.clock.waiting >= 2);
    for (let i = 0; i < 50; i++) await lab.clock.advance(0);
  }
});

test('attempts.exactly_once: an answer, an error, an abort, a timeout, a refused reservation and a fail-over settle once', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  const { gate, script } = lab;
  script.add(says('ok'));
  await lab.ask({ chain });
  script.add(fails({ code: 'invalid_argument' }));
  await lab.ask({ chain });
  script.add(fails({ code: 'provider_error' }), says('ok'));
  await lab.ask({ chain });
  script.add({ events: [{ text: 'half' }, { cut: true }] });
  await lab.ask({ chain });
  // The reader goes away in the middle.
  script.add({ events: [{ text: 'a' }, { stall_ms: 1e9 }] });
  for await (const e of lab.stream({ chain })) if (e.type === 'text') break;
  // Aborted before the first byte, and before anything was sent.
  const stop = new AbortController();
  script.add({ events: [{ stall_ms: 1e9 }] });
  const n = script.seen.length;
  const waiting = lab.ask({ chain }, stop.signal);
  await until('the request', () => script.seen.length > n);
  stop.abort();
  assert.deepEqual(await waiting, []);
  const early = new AbortController();
  gate.onBefore = () => early.abort();
  assert.deepEqual(await lab.ask({ chain }, early.signal), []);
  await until('the settlement', () => gate.after_.length === gate.before_.length);
  assert.equal(gate.after_.at(-1)?.r, null);
  gate.onBefore = () => undefined;
  gate.check();
  // Where usage came it is billed, and else the worst case stands.
  const [ok, refused, broken] = gate.after_.map((a) => a.r);
  assert.equal(ok?.estimated, false);
  assert.deepEqual([refused?.costMicro, refused?.estimated], [gate.before_[1]?.worstCaseMicro, true]);
  assert.equal(broken?.costMicro, gate.before_[2]?.worstCaseMicro);
  assert.deepEqual(gate.before_.map((b) => b.attempt).slice(0, 4), [1, 1, 1, 2]);

  // No reservation: nothing is sent, no other model is tried, and the caller learns why.
  const { XinuError } = await import('../../src/errors.ts');
  gate.onBefore = () => {
    throw new XinuError('out_of_budget', 'the day is used up');
  };
  const before = lab.server.calls().length;
  const e = errorOf(await lab.ask({ chain }));
  assert.deepEqual([e?.code, lab.server.calls().length], ['out_of_budget', before]);
  gate.check();
  script.check();
});

/** The same request with a canary in every field that can hold text. */
function everywhere(text: string): Partial<ModelRequest> {
  const messages: CanonicalMessage[] = [
    user(`please ${text}`),
    {
      role: 'assistant',
      content: [
        { type: 'text', text: `I saw ${text}` },
        { type: 'tool_call', id: 'c1', name: 'files', args: { note: text, list: [text] } },
      ],
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          callId: 'c1',
          isError: false,
          content: [{ type: 'text', text: `got ${text}` }],
        },
      ],
    },
  ];
  return {
    ...{ chain, messages, system: [{ text: `rule ${text}`, cacheMark: true }] },
    tools: [
      {
        ...{ name: 'files', description: `Files ${text}` },
        parameters: { type: 'object', properties: { op: { type: 'string', description: text } } },
      },
    ],
  };
}

test('attempts.broken: a connection that breaks before any answer is asked once more where the caller wants it, and is paid for', async (t) => {
  const lab = await twoProviders(t, []);
  const { gate, script } = lab;
  // The first model is one of a vendor, so `fetch` asks it, and the server of the test answers for that vendor.
  const here = lab.server.baseUrl('anthropic');
  const away = here.replace(new URL(here).origin, 'https://one.example');
  lab.f.store?.tx((tx) =>
    tx
      .prepare("UPDATE accounts SET config = json_set(config, '$.provider.baseUrl', ?) WHERE id = ?")
      .run([away, lab.first]),
  );
  const real = globalThis.fetch;
  let breaks = { code: '', left: 0 };
  t.mock.method(globalThis, 'fetch', (...[to, init]: Parameters<typeof fetch>) => {
    const { code } = breaks;
    if (breaks.left-- > 0)
      return Promise.reject(
        new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) }),
      );
    return real((to instanceof Request ? to.url : String(to)).replace(away, here), init);
  });
  await lab.ready();
  /** Asks one model, and lets the connection break so often. */
  const asked = async (code: string, times: number, repeats: number) => {
    breaks = { code, left: times };
    let may = repeats;
    const from = gate.before_.length;
    const events = await lab.ask({ chain: [ONE], repeatsBroken: () => may-- > 0 });
    breaks.left = 0;
    const bills = gate.after_.slice(from).map((x) => x.r);
    const held = gate.before_.slice(from).map((x) => x.worstCaseMicro);
    // What was learned of the provider does not reach into the next case.
    await lab.clock.advance(60 * 60_000);
    return { events, bills, held };
  };
  const cooling = (): boolean =>
    lab.host
      .port('modelControl')
      .profiles()
      .some((p) => p.state === 'cooling');

  for (const code of ['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE', 'ECONNREFUSED', 'ENOTFOUND']) {
    script.add(says('ok'));
    const once = await asked(code, 1, 1);
    assert.equal(textOf(once.events), 'ok', code);
    assert.equal(once.held.length, 2, code);
    // It may have been read before it broke, and then it is billed. One that never got there is not.
    const [bill] = once.bills;
    if (['ECONNREFUSED', 'ENOTFOUND'].includes(code)) assert.equal(bill, null, code);
    else assert.deepEqual([bill?.costMicro, bill?.estimated], [once.held[0], true], code);
    const twice = await asked(code, 2, 1);
    assert.deepEqual([errorOf(twice.events)?.hadOutput, twice.held.length], [false, 2], code);
    assert.equal((await asked(code, 1, 0)).held.length, 1, code);
  }
  for (const code of ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'CERT_HAS_EXPIRED'])
    assert.equal((await asked(code, 1, 1)).held.length, 1, code);
  // Once an answer has begun, or a status has come, it is no broken connection.
  for (const turn of [
    fails({ code: 'provider_error' }),
    fails({ code: 'provider_capacity' }),
    { events: [{ cut: true as const }] },
    { events: [{ text: 'half' }, { cut: true as const }] },
  ]) {
    script.add(turn);
    assert.equal((await asked('', 0, 1)).held.length, 1, JSON.stringify(turn));
  }
  // On a real socket, also to a model on this Mac, and the provider is not taken for one that is down.
  for (const model of chain)
    for (const how of ['reset', 'closed'] as const) {
      script.add({ events: [{ breaks: how }] }, says('ok'));
      const events = await lab.ask({ chain: [model], repeatsBroken: () => true });
      assert.equal(textOf(events), 'ok', `${model.provider} ${how}`);
      assert.ok(!cooling(), `${model.provider} ${how}`);
    }
  script.check();
  gate.check();
});

test('redaction.outbound: no canary in any field reaches a provider, and two runs send the same bytes', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  for (const { name, text, secret } of SECRETS) {
    const bodies: string[] = [];
    for (let run = 0; run < 2; run++) {
      lab.script.add(says('ok'));
      assert.equal(textOf(await lab.ask({ ...everywhere(text), chain: [ONE] })), 'ok', name);
      bodies.push(lab.server.calls().at(-1)?.body ?? '');
    }
    assert.equal(bodies[0], bodies[1], name);
    // As text and as it stands inside a JSON string.
    for (const form of [
      secret,
      JSON.stringify(secret).slice(1, -1),
      JSON.stringify(JSON.stringify(secret).slice(1, -1)).slice(1, -1),
    ])
      assert.ok(!bodies[0]?.includes(form), name);
  }
  const counted = lab.audit.entries.filter((e) => e.kind === 'redaction');
  assert.equal(counted.length, 2 * SECRETS.length);
  const all = JSON.stringify(lab.audit.entries) + lab.f.lines.join('');
  for (const { name, secret } of SECRETS) assert.ok(!all.includes(secret), name);
});

test('redaction.outbound: a secret split over two blocks is found, a schema keeps its form, and changed words lose the state', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  const key = fake('sk-ant-api03-', 90);
  const half = (from: number, to?: number) => ({ type: 'text' as const, text: key.slice(from, to) });
  lab.script.add(says('ok'));
  await lab.ask({ chain: [ONE], messages: [{ role: 'user', content: [half(0, 20), half(20)] }] });
  const split = lab.server.calls().at(-1)?.body ?? '';
  assert.ok(!split.includes(key.slice(20)) && !split.includes(key.slice(0, 20)));

  lab.script.add({ events: [{ think: 'hm' }, { text: 'hi' }, { stop: 'end' }] });
  const properties: JsonObject = { password: { type: 'string' }, token: { type: 'object', properties: {} } };
  const tools = [{ name: 'login', description: 'x', parameters: { type: 'object', properties } }];
  const events = await lab.ask({ chain: [ONE], tools });
  const sent = JSON.parse(lab.server.calls().at(-1)?.body ?? '') as { tools: { input_schema: JsonObject }[] };
  assert.deepEqual(sent.tools[0]?.input_schema['properties'], properties);

  const state = events.find((e) => e.type === 'opaque')?.block;
  assert.ok(state !== undefined);
  const go = async (said: string): Promise<string> => {
    lab.script.add(says('ok'));
    const answer: CanonicalMessage = { role: 'assistant', content: [state, { type: 'text', text: said }] };
    await lab.ask({ chain: [ONE], messages: [user('hello'), answer, user('go on')] });
    return lab.server.calls().at(-1)?.body ?? '';
  };
  assert.ok((await go('hi')).includes('signature'));
  assert.ok(!(await go(`hi ${key}`)).includes('signature'));
});

test('redaction.outbound: when the check itself fails, nothing is sent', async (t) => {
  const lab = await twoProviders(t, []);
  await lab.ready();
  const redactor = lab.host.port('redactor');
  t.mock.method(redactor, 'redact', () => {
    throw new Error('broken');
  });
  const e = errorOf(await lab.ask({ chain }));
  assert.equal(e?.code, 'tool_failed');
  assert.equal(lab.server.calls().length, 0);
});

test('subscription_token.refused: a token of a sign-in is never sent, and the variables of the library are not read', async (t) => {
  const token = fake('sk-ant-oat01-', 80);
  const names = [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'OPENAI_API_KEY',
    'GOOGLE_GENERATIVE_AI_API_KEY',
  ];
  for (const name of names) {
    const before = process.env[name];
    process.env[name] = token;
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
  for (const wire of WIRES) {
    const model = { provider: 'fake', model: 'main', contextTokens: 9_000, capabilities: [] };
    const lab = await modelLab(t, { models: [model], turns: [says('ok')] });
    const bad = lab.profile('fake', wire, { key: token, models: [settings('main')] });
    lab.allow('personal', 'fake');
    lab.price('fake', 'main', dayPrice('main'));
    await lab.ready(0);
    const ask = [{ provider: 'fake', model: 'main', profile: bad }];
    await until('the refusal', () => lab.host.port('modelControl').health().length > 0);
    assert.equal(lab.server.requests.length, 0, wire);
    // With a right key the request holds that and nothing of the environment.
    lab.secrets.set(`provider.fake.${bad}`, 'the-right-key');
    await lab.clock.advance(60_000);
    await until('the catalogue', () => lab.f.lines.some((l) => l.includes('models.catalogue')));
    assert.equal(textOf(await lab.ask({ chain: ask })), 'ok', wire);
    assert.equal(lab.script.seen[0]?.key, 'the-right-key');
    lab.secrets.set(`provider.fake.${bad}`, token);
    assert.equal(errorOf(await lab.ask({ chain: ask }))?.code, 'invalid_argument', wire);
    const all = JSON.stringify(lab.server.requests) + lab.f.lines.join('');
    assert.ok(!all.includes(token), wire);
  }
  assert.ok(
    isSubscriptionToken(fake('sess-', 40), 'openai') && isSubscriptionToken(fake('ya29.', 60), 'google'),
  );
  assert.ok(!isSubscriptionToken(fake('sk-ant-api03-', 90), 'anthropic'));
});

test('keys.not_in_environment: a key is in no variable, argument, log line, error or stored row', async (t) => {
  const lab = await twoProviders(t, [
    says('ok'),
    fails({ code: 'provider_auth' }),
    fails({ code: 'provider_auth' }),
  ]);
  await lab.ready();
  await lab.ask({ chain });
  const events = await lab.ask({ chain });
  const rows = lab.f.store?.readTx((r) =>
    ['accounts', 'breakers', 'prices', 'events'].map((x) => r.prepare(`SELECT * FROM ${x}`).all()),
  );
  const places = JSON.stringify([
    process.env,
    process.argv,
    process.execArgv,
    lab.f.lines,
    events,
    rows,
    lab.audit,
  ]);
  for (const id of [lab.first, lab.second]) {
    assert.ok(lab.key(id).length > 20);
    assert.ok(!places.includes(lab.key(id)));
  }
  lab.secrets.clear();
  assert.equal(errorOf(await lab.ask({ chain }))?.code, 'provider_auth');
});

test('transport.address: only https, or http on this machine; a redirect is not followed', async (t) => {
  const lab = await twoProviders(t, []);
  const bad = lab.profile('far', 'openai_compatible', { baseUrl: 'http://example.com/v1' });
  await lab.ready(2);
  assert.ok(
    lab.host
      .port('modelControl')
      .health()
      .some((h) => h.component === bad && h.state === 'misconfigured'),
  );
  lab.allow('personal', 'far', { models: ['x'] });
  assert.equal(errorOf(await lab.ask({ chain: [{ provider: 'far', model: 'x' }] }))?.code, 'provider_auth');
  lab.script.add(fails({ code: 'provider_error', status: 307 }));
  lab.server.headers = { location: `${lab.server.baseUrl('openai')}/elsewhere` };
  assert.equal(errorOf(await lab.ask({ chain: [ONE] }))?.code, 'provider_error');
  assert.equal(lab.server.calls().length, 1);
});

test('ids.none_in_source: no name of a vendor’s model stands in the program', () => {
  const id =
    /\b(claude-(opus|sonnet|haiku|fable|mythos|\d)|gpt-\d|gemini-\d|o\d-(mini|pro)|llama-?\d|glm-\d|deepseek-)/i;
  const files = readdirSync(SRC, { recursive: true, withFileTypes: true }).filter((f) =>
    f.name.endsWith('.ts'),
  );
  assert.ok(files.length > 30);
  for (const f of files) assert.doesNotMatch(readFileSync(join(f.parentPath, f.name), 'utf8'), id, f.name);
});

test('library.one_seam: only the folder of the adapters knows the library', () => {
  const files = readdirSync(SRC, { recursive: true, withFileTypes: true }).filter((f) =>
    f.name.endsWith('.ts'),
  );
  const users = files.filter((f) => readFileSync(join(f.parentPath, f.name), 'utf8').includes('@ai-sdk/'));
  assert.ok(users.length > 0 && users.every((f) => f.parentPath.endsWith(join('models', 'adapters'))));
});
