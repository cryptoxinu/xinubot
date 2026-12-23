import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROUTES, type JsonObject, type RouteId } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { mountTransient } from '../../src/gateway/mount.ts';
import { routes } from '../../src/routes.ts';
import { putAction, putCard, question } from '../support/cards.ts';
import type { FakeGateway } from '../support/fake-gateway.ts';
import { paired } from '../support/paired.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';

/** All that a request can change, but the stored answers. */
const effects = (g: FakeGateway): unknown => [
  ...[
    'events',
    'messages',
    'runs',
    'threads',
    'cards',
    'devices',
    'approval_keys',
    'push_tokens',
    'audit_log',
  ].map((table) => g.rows(`SELECT * FROM ${table}`)),
  // The engine may be told twice, since only a change in the database makes it do anything.
  [...new Set(g.engine.told)],
  [...g.mac.calls],
  g.mac.enrolled.length,
  g.decisions.taken.length,
];
/** Every byte on the disk and in the log. */
const everything = (g: FakeGateway): string =>
  [
    ...readdirSync(g.dir.root, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1')),
    ...g.f.lines,
  ].join('\n');

test('ops.idempotent: every mutation, twice at once and again after a restart, has one effect and one answer', async (t) => {
  const secrets: string[] = [];
  const { g, phone, add } = await paired(t, {
    wire(h) {
      h.provide('notify', { cardAgain: (id) => Promise.resolve([{ deviceId: id, at: 1 }]) });
      h.provide('secretCarrier', { put: (name) => (secrets.push(name), Promise.resolve()) });
    },
  });
  const mac = await add('mac');
  const thread = g.thread();
  const text = (s: string): JsonObject => ({ blocks: [{ type: 'text', text: s, inputKind: 'typed' }] });
  const run = async (): Promise<string> => (await phone.send(g.thread(), 'go'))['runId'] as string;
  const own = (d: ScriptedDevice, body: JsonObject & { kind: 'resume' }): JsonObject => ({
    authority: d.own(body) as unknown as JsonObject,
  });
  const cases: Partial<Record<RouteId, () => Promise<[string, JsonObject, ScriptedDevice?]>>> = {
    'POST /threads': () => Promise.resolve(['/threads', { bot: 'primary', space: 'work', title: 'New' }]),
    'POST /threads/{id}/messages': () => Promise.resolve([`/threads/${thread}/messages`, text('hello')]),
    'POST /runs/{id}/steer': async () => [`/runs/${await run()}/steer`, text('to the left')],
    'POST /runs/{id}/cancel': async () => [`/runs/${await run()}/cancel`, {}],
    'POST /cards/{id}/answer': () =>
      Promise.resolve([`/cards/${putCard(g, thread, question())}/answer`, { answer: { text: 'neither' } }]),
    'POST /cards/{id}/seen': () => Promise.resolve([`/cards/${putCard(g, thread, question())}/seen`, {}]),
    'POST /cards/{id}/notify': () => Promise.resolve([`/cards/${putCard(g, thread, question())}/notify`, {}]),
    'POST /actions/{id}/decision': async () => {
      const { actionId } = putAction(g, thread, await run());
      const body = canonicalJson({
        ...{ v: 1, kind: 'approval', actionId, digest: 'x', decision: 'once', epoch: 1, policyVersion: 1 },
        ...{ expiresAt: g.clock.now() + 60_000, deviceId: phone.id, nonce: phone.nonce() },
      });
      const signature = phone.approve?.sign(body) ?? '';
      const authority = { kind: 'approval', body, keyId: phone.approve?.keyId ?? '', signature };
      return [`/actions/${actionId}/decision`, { decision: 'once', authority }];
    },
    'POST /pause': () => Promise.resolve(['/pause', {}]),
    'POST /resume': () => Promise.resolve(['/resume', own(phone, { kind: 'resume' })]),
    'POST /push/register': () =>
      Promise.resolve([
        '/push/register',
        { kind: 'alert', token: 'abc', environment: 'sandbox', topic: 'app', pushKey: 'key' },
      ]),
    'POST /secrets/{name}': () => Promise.resolve(['/secrets/a-key', { value: 'a value' }]),
    'POST /devices/enrol': () => {
      const next = mac.offer({ approve: true });
      const owner = phone.ownDevice(next) as unknown as JsonObject;
      return Promise.resolve(['/devices/enrol', { owner, hostTag: 'tag', proof: next.proof }]);
    },
    'POST /devices/{id}/drop-approval': async () => {
      const other = await add('mac');
      return [`/devices/${other.id}/drop-approval`, { keyId: other.approve?.keyId ?? '' }, other];
    },
    'POST /devices/{id}/revoke': async () => [`/devices/${(await add('cli')).id}/revoke`, {}],
  };
  const mounted = (Object.keys(ROUTES) as RouteId[]).filter(
    (id) => ROUTES[id].mutation && !ROUTES[id].transient && routes.get(id) !== undefined,
  );
  assert.deepEqual(Object.keys(cases).sort(), mounted.sort(), 'a new route needs its case here');

  for (const [id, make] of Object.entries(cases)) {
    const [path, body, by = phone] = await make();
    const op = { clientOpId: randomUUID(), ...body };
    const [a, b] = await Promise.all([by.call('POST', path, op), by.call('POST', path, op)]);
    assert.deepEqual(a, b, id);
    const after = effects(g);
    assert.deepEqual(await by.call('POST', path, op), a, id);
    assert.deepEqual(effects(g), after, id);
    await g.restart();
    // A Mac shows that it has its new key, and the helper hears again of a key it retired. That is not this request.
    const kept = effects(g);
    assert.deepEqual(await by.call('POST', path, op), a, id);
    assert.deepEqual(effects(g), kept, id);
    const other = by.call('POST', path, {
      ...op,
      ...(id === 'POST /threads' ? { title: 'Other' } : { x: 1 }),
    });
    await assert.rejects(other, { code: id === 'POST /threads' ? 'conflict' : 'invalid_argument' }, id);
  }
  assert.deepEqual(secrets, ['a-key']);
  assert.equal(g.rows('SELECT id FROM messages WHERE thread_id = ?', thread).length, 1);
});

test('ops.idempotent: two different bodies under one id, at the same moment: one is taken', async (t) => {
  const { g, phone } = await paired(t);
  const path = `/threads/${g.thread()}/messages`;
  const clientOpId = randomUUID();
  const send = (text: string): Promise<JsonObject> =>
    phone.call('POST', path, { clientOpId, blocks: [{ type: 'text', text, inputKind: 'typed' }] });
  const both = await Promise.allSettled([send('one'), send('two')]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal((both.find((r) => r.status === 'rejected')?.reason as { code: string }).code, 'conflict');
  assert.equal(g.rows('SELECT id FROM messages').length, 1);
});

test('ops.transient_routes: run once, and nothing of query, body or error is kept', async (t) => {
  const canary = 'papaya-of-the-provider';
  const start = 'POST /accounts/{id}/oauth/start';
  const finish = 'POST /accounts/{id}/oauth/finish';
  const calls: string[] = [];
  let release = (): void => undefined;
  const { g, phone } = await paired(t, {
    wire(h) {
      mountTransient(start, {
        async run(_q, c) {
          calls.push('start');
          await new Promise<void>((resolve) => (release = resolve));
          assert.equal(c.deviceId.startsWith('dev'), true);
          return {
            status: 200,
            response: { authorizeUrl: `https://example.test/?state=${canary}`, handle: canary },
          };
        },
        present: () => ({ status: 200, response: { state: 'started' } }),
      });
      mountTransient(finish, {
        run(q) {
          calls.push('finish');
          throw new Error(`the provider said ${JSON.stringify(q)}`);
        },
        present: () => ({ status: 200, response: { state: 'failed' } }),
      });
      void h;
    },
  });
  const body = { clientOpId: randomUUID(), redirect: { kind: 'app_scheme' } };
  const first = phone.raw('POST', '/accounts/acc_1/oauth/start', body);
  // While the first is still at work, a repeat is only told the state.
  await until(() => calls.length > 0);
  const repeat = await phone.raw('POST', '/accounts/acc_1/oauth/start', body);
  assert.deepEqual([repeat.status, repeat.body], [200, { state: 'started' }]);
  release();
  assert.ok((await first).bytes.toString().includes(canary));

  const second = { clientOpId: randomUUID(), code: canary, state: canary };
  const failed = await phone.raw('POST', '/accounts/acc_1/oauth/finish', second);
  assert.equal(failed.body['code'], 'tool_failed');
  assert.ok(!failed.bytes.toString().includes(canary));
  await phone.raw('POST', `/accounts/acc_1/oauth/finish?x=${canary}`, {
    ...second,
    clientOpId: randomUUID(),
  });
  await g.restart();
  const later = await phone.raw('POST', '/accounts/acc_1/oauth/finish', second);
  assert.deepEqual(later.body, { state: 'failed' });
  assert.deepEqual(calls, ['start', 'finish']);
  assert.ok(!everything(g).includes(canary));
});

test('secrets.pass_through: the value reaches the carrier and nothing else', async (t) => {
  const canary = 'papaya-secret-value';
  const got: [string, string][] = [];
  let broken = false;
  const { g, phone } = await paired(t, {
    wire: (h) =>
      h.provide('secretCarrier', {
        put(name, value) {
          got.push([name, value]);
          return broken ? Promise.reject(new Error(`cannot store ${value}`)) : Promise.resolve();
        },
      }),
  });
  const body = { clientOpId: randomUUID(), value: canary };
  assert.deepEqual(await phone.call('POST', '/secrets/model-key', body), {});
  await phone.change('POST', '/secrets/bundle', { value: canary, entry: 'refresh' });
  assert.deepEqual(got, [
    ['model-key', canary],
    ['bundle', JSON.stringify({ entry: 'refresh', value: canary })],
  ]);
  broken = true;
  const failed = await phone.raw('POST', '/secrets/model-key', { ...body, clientOpId: randomUUID() });
  assert.equal(failed.body['code'], 'tool_failed');
  assert.ok(!failed.bytes.toString().includes(canary));
  const [stored] = g.rows("SELECT body_digest FROM client_ops WHERE route = 'POST /secrets/{name}'");
  await g.stop();
  assert.ok(!everything(g).includes(canary));
  assert.ok(stored !== undefined);

  const none = await paired(t);
  await assert.rejects(none.phone.change('POST', '/secrets/model-key', { value: canary }), {
    code: 'unsupported',
  });
});
