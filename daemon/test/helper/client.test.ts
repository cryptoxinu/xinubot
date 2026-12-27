import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HelperMethod, Json, JsonObject, PolicyKnown } from '@xinu/proto';
import { helperMethods } from '@xinu/proto/validators';
import { HelperClient, MAX_LINE } from '../../src/helper/client.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { FakeClock, settle } from '../support/fake-clock.ts';
import { HostMemory } from '../support/host-memory.ts';
import { FakeHelper, type FakeHelperOptions } from '../support/fake-helper.ts';
import { codeIs } from '../support/temp-store.ts';
import { type Fill, fill, knownIn } from './fill.ts';

function connected(o: Partial<FakeHelperOptions> = {}) {
  const clock = new FakeClock();
  const lines: string[] = [];
  const log = createLogger({ write: (l) => lines.push(l), clock, redactor: new PatternRedactor() });
  const helper = new FakeHelper({ fixtures: {}, ...o });
  const client = new HelperClient({ transport: helper.transport, clock, log });
  const why: string[] = [];
  helper.transport.onClose((w) => why.push(w));
  return { clock, lines, helper, client, why };
}

void test('a call that comes before the parts are wired waits for them', async () => {
  const { client, helper } = connected();
  await client.open();
  let answered = false;
  const answer = helper.call('daemon.shutdown', {}).finally(() => (answered = true));
  await settle();
  assert.equal(answered, false);
  client.handle('daemon.shutdown', () => ({ ok: true }));
  client.serve();
  assert.deepEqual(await answer, { ok: true });
});

/** Speaks to the fake as the daemon does, line by line. */
async function lines(helper: FakeHelper) {
  const stream = await helper.transport.open();
  const answers: JsonObject[] = [];
  let got = (): void => undefined;
  stream.on('data', (chunk: Buffer) => {
    for (const l of chunk.toString().trimEnd().split('\n')) answers.push(JSON.parse(l) as JsonObject);
    got();
  });
  let id = 0;
  return async (method: string, params: Json) => {
    const answered = new Promise<void>((resolve) => (got = resolve));
    stream.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`);
    await answered;
    const answer = answers.at(-1) as { id: number; result?: JsonObject; error?: { data: JsonObject } };
    assert.equal(answer.id, id, method);
    return answer;
  };
}

void test('fake-parity: the fake remembers rules as Xinu Host does', async () => {
  interface Key {
    deviceId: string;
    keyId: string;
    pub: string;
  }
  interface Step {
    method: string;
    at?: number;
    learns?: true;
    prunes?: true;
    params: Json;
    verdict?: string;
    known: Json;
  }
  interface Script {
    start: number;
    epoch: number;
    keys: Key[];
    late: Key;
    cases: { name: string; fill?: Fill; steps: Step[] }[];
  }
  const { start, epoch, keys, late, cases } = JSON.parse(
    readFileSync(join(import.meta.dirname, 'rules.json'), 'utf8'),
  ) as Script;
  assert.ok(cases.length > 15);
  for (const { name, steps, fill: filled } of cases) {
    const memory = new HostMemory();
    for (const key of keys) memory.trust(key, epoch);
    let now = start;
    memory.now = () => now;
    if (filled !== undefined) fill(memory, epoch, filled);
    const call = await lines(new FakeHelper({ fixtures: {}, memory }));
    await call('system.health', { schemaVersion: 1 });
    for (const [i, { method, at, learns, prunes, params, verdict, known }] of steps.entries()) {
      if (at !== undefined) now = start + at;
      if (learns) memory.trust(late, epoch);
      if (prunes) memory.prune();
      const { result } = await call(method, params);
      assert.equal(result?.['verdict'], verdict, `${name}, step ${i}`);
      const { result: all } = await call('system.policy_known', {});
      assert.deepEqual(knownIn(all as unknown as PolicyKnown), known, `${name}, step ${i}`);
    }
  }
});

void test('fake-parity: the fake gives the recorded answers', async () => {
  interface Step {
    method: string;
    params: Json;
    result?: JsonObject;
    bundle?: Json;
    error?: { code: string; details?: Json };
  }
  const script = JSON.parse(readFileSync(join(import.meta.dirname, 'parity.json'), 'utf8')) as {
    switches: Record<string, boolean>;
    secrets: Record<string, string>;
    steps: Step[];
  };
  const call = await lines(new FakeHelper({ fixtures: {}, ...script }));
  for (const [i, s] of script.steps.entries()) {
    const answer = await call(s.method, s.params);
    const at = `step ${i}, ${s.method}`;
    if (s.error !== undefined) {
      assert.equal(answer.error?.data['code'], s.error.code, at);
      if (s.error.details !== undefined) assert.deepEqual(answer.error?.data['details'], s.error.details, at);
    } else if (s.bundle !== undefined) {
      assert.deepEqual(JSON.parse(answer.result?.['value'] as string), s.bundle, at);
    } else {
      for (const [k, v] of Object.entries(s.result ?? {})) assert.deepEqual(answer.result?.[k], v, at);
    }
  }
});

void test('the first call is system.health, and another version ends the channel', async () => {
  const { client, helper } = connected();
  assert.equal((await client.open()).macosBuild, 'fake');
  assert.deepEqual(helper.calls[0], { method: 'system.health', params: { schemaVersion: 1 } });

  const other = connected({
    fixtures: {
      'system.health': {
        ...{ schemaVersion: 2, appVersion: '9', macosBuild: 'x', bootTime: 0, epoch: 0 },
        ...{ namespaces: [], posture: [], dates: [], loadPerCore: 0, freeDiskBytes: 0 },
      },
    },
  });
  await assert.rejects(other.client.open(), codeIs('unsupported'));
  assert.deepEqual(other.why, ['version']);
});

void test('a wrong argument and an operation of the other side never leave', async () => {
  const { client, helper } = connected();
  await client.open();
  await assert.rejects(
    client.call('system.notify', { code: 'x', text: 'y'.repeat(201) }),
    codeIs('invalid_argument'),
  );
  await assert.rejects(client.call('daemon.status', {}), codeIs('invalid_argument'));
  assert.equal(helper.calls.length, 1);
});

void test('an error of the helper keeps its code and details', async () => {
  const { client } = connected();
  await client.open();
  await assert.rejects(
    client.call('apple.messages.search', { text: 'a', limit: 1 }),
    (e: { code: string; details: Json }) => {
      assert.equal(e.code, 'permission_missing');
      assert.deepEqual(e.details, { reason: 'switched_off' });
      return true;
    },
  );
});

void test('a read that times out is `timeout`, a write is `outcome_unknown` and is not repeated', async () => {
  const { client, helper, clock } = connected();
  await client.open();
  helper.drop(2);
  const read = client.call('system.session_state', {});
  const write = client.call('system.secret_store', { name: 'mcp.one', value: '{}' });
  const seen = [assert.rejects(read, codeIs('timeout')), assert.rejects(write, codeIs('outcome_unknown'))];
  await clock.advance(10_000);
  await Promise.all(seen);
  assert.equal(helper.calls.filter((c) => c.method === 'system.secret_store').length, 1);
});

void test('one description says which operation changes something', () => {
  const changes = (m: HelperMethod): boolean => helperMethods[m].changes;
  for (const m of [
    ...['system.secret_store', 'files.trash', 'desktop.act', 'daemon.resume'],
    // A pairing is written during the question, and a code that was read is used up.
    ...['system.local_auth', 'system.device_enrol', 'cred.otp_latest'],
  ] as HelperMethod[])
    assert.ok(changes(m), m);
  for (const m of ['system.health', 'files.read', 'desktop.observe', 'daemon.status'] as const)
    assert.ok(!changes(m), m);
});

void test('a call that waits for the owner has 120 seconds', async () => {
  const { client, helper, clock } = connected();
  await client.open();
  helper.hang();
  let ended = false;
  const call = client
    .call('system.local_auth', { purpose: { kind: 'resume' } })
    .finally(() => (ended = true));
  const seen = assert.rejects(call, codeIs('outcome_unknown'));
  await clock.advance(119_999);
  assert.equal(ended, false);
  await clock.advance(1);
  await seen;
});

void test('when the helper goes away every call ends, and a later one is refused', async () => {
  const { client, helper, why } = connected();
  await client.open();
  helper.hang();
  const seen = [
    assert.rejects(client.call('system.session_state', {}), codeIs('tool_failed')),
    assert.rejects(client.call('system.secret_delete', { name: 'hook.a' }), codeIs('outcome_unknown')),
  ];
  await settle();
  helper.exit();
  await Promise.all(seen);
  assert.deepEqual(why, ['exit']);
  await assert.rejects(client.call('system.session_state', {}), codeIs('tool_failed'));
});

void test('no more than 64 requests are open at once, also before the parts are wired', async () => {
  const { client, helper } = connected();
  await client.open();
  const { promise: gate, resolve: open } = Promise.withResolvers<void>();
  let ran = 0;
  client.handle('daemon.pause', async () => {
    ran += 1;
    await gate;
    return { ok: true };
  });
  const calls = Array.from({ length: 64 }, () => helper.call('daemon.pause', {}));
  await settle();
  await assert.rejects(helper.call('daemon.pause', {}), codeIs('conflict'));
  client.serve();
  await settle();
  assert.equal(ran, 64);
  await assert.rejects(helper.call('daemon.pause', {}), codeIs('conflict'));
  open();
  await Promise.all(calls);
  // What was answered makes room.
  assert.deepEqual(await helper.call('daemon.pause', {}), { ok: true });
});

void test('hostile lines reach no handler, and one that is too long ends the channel', async () => {
  const { client, helper, why, lines } = connected();
  await client.open();
  client.serve();
  let ran = 0;
  client.handle('daemon.pause', () => {
    ran += 1;
    return { ok: true };
  });
  const bad = [
    'nonsense',
    '[]',
    '{"jsonrpc":"1.0","id":1,"method":"daemon.pause"}',
    '{"jsonrpc":"2.0","method":"daemon.pause","params":{}}',
    '{"jsonrpc":"2.0","id":7,"method":"daemon.pause","params":{"extra":1}}',
    '{"jsonrpc":"2.0","id":7,"method":"daemon.pause","params":{},"parans":{}}',
    '{"jsonrpc":"2.0","id":7,"method":"daemon.pause","result":{}}',
    '{"jsonrpc":"2.0","id":7,"method":"__proto__","params":{}}',
    '{"jsonrpc":"2.0","id":7,"method":"system.health","params":{"schemaVersion":1}}',
    '{"jsonrpc":"2.0","id":99,"result":{}}',
  ];
  for (const line of bad) helper.raw(`${line}\n`);
  await settle();
  assert.equal(ran, 0);
  assert.deepEqual(await helper.call('daemon.pause', {}), { ok: true });
  helper.raw('x'.repeat(MAX_LINE + 1));
  await settle();
  assert.deepEqual(why, ['rejected']);
  assert.ok(!lines.join('').includes('nonsense'));
});
