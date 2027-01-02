import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type JsonObject, type OwnerSigned, ROUTES, type RouteId } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Budget } from '../../src/engine/types.ts';
import { mountTransient } from '../../src/gateway/mount.ts';
import { routes } from '../../src/routes.ts';
import { putAction, putCard, question } from '../support/cards.ts';
import type { FakeGateway } from '../support/fake-gateway.ts';
import { PhoneBox } from '../support/fake-push.ts';
import { NOT_ME, cardOf, isTheirs } from '../support/newcomers.ts';
import { paired } from '../support/paired.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';
import { PairOfKeys } from '../support/vault-keys.ts';
import { vaultLab } from '../support/vault-lab.ts';
import { askOf } from '../support/vault-owner.ts';

/** All that a request can change, but the stored answers, and when a device was last seen: once a minute that is any contact. */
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
    'vault_items',
    'vault_versions',
    'vault_takes',
    'vault_keys',
    'vault_asks',
  ].map((table) => g.rows(`SELECT * FROM ${table}`).map((row) => ({ ...row, last_seen_at: null }))),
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
  const x = await vaultLab(t, {
    wire(h) {
      h.provide('notify', {
        askBack: () => undefined,
        cardAgain: (id) => Promise.resolve([{ deviceId: id, at: 1 }]),
      });
      h.provide('secretCarrier', {
        put: (name) => (secrets.push(name), Promise.resolve()),
        aside: () => Promise.reject(new Error('every device here is the owner’s')),
      });
    },
  });
  const { g, phone, add } = x;
  const mac = await add('mac');
  const thread = g.thread();
  const text = (s: string): JsonObject => ({ blocks: [{ type: 'text', text: s, inputKind: 'typed' }] });
  const run = async (): Promise<string> => (await phone.send(g.thread(), 'go'))['runId'] as string;
  const own = (
    d: ScriptedDevice,
    body: JsonObject & { kind: 'resume' | 'link_relay' | 'owner_place' },
  ): JsonObject => ({
    authority: d.own(body) as unknown as JsonObject,
  });
  /** The page "Connection" as it stands, with this Mac on both relays. */
  const rev = async (): Promise<number> => {
    g.host.port('linkSwitch').seen({ free: 'https://free.example/', freeOn: true, ownOn: true });
    return Number((await phone.call('GET', '/link'))['rev']);
  };
  const cases: Partial<Record<RouteId, () => Promise<[string, JsonObject, ScriptedDevice?]>>> = {
    'POST /threads': () => Promise.resolve(['/threads', { bot: 'primary', space: 'work', title: 'New' }]),
    'POST /threads/{id}/messages': () => Promise.resolve([`/threads/${thread}/messages`, text('hello')]),
    'PUT /threads/{id}/place': () => Promise.resolve([`/threads/${g.thread()}/place`, { place: 'away' }]),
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
    'PUT /link/relay': () =>
      Promise.resolve(['/link/relay', own(phone, { kind: 'link_relay', url: 'https://relay.example/' })]),
    'PUT /owner-place': () => Promise.resolve(['/owner-place', own(phone, { kind: 'owner_place' })]),
    'DELETE /owner-place': () => Promise.resolve(['/owner-place', {}]),
    'PUT /link/choice': async () => ['/link/choice', { choice: 'free', rev: await rev() }],
    'POST /link/more': async () => {
      const month = new Date(g.clock.now()).toISOString().slice(0, 7);
      return ['/link/more', { month, rev: await rev() }];
    },
    'POST /devices/continuity': () => Promise.resolve(['/devices/continuity', { secret: 'A'.repeat(43) }]),
    'POST /push/register': () =>
      Promise.resolve([
        '/push/register',
        {
          kind: 'alert',
          token: 'abc',
          environment: 'sandbox',
          topic: 'app',
          pushKey: new PhoneBox().pushKey,
        },
      ]),
    'POST /push/unfollow': () => Promise.resolve(['/push/unfollow', { token: 'def' }]),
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
    'POST /devices/{id}/stop': async () => {
      const gone = await add('cli');
      await phone.change('POST', `/devices/${gone.id}/revoke`);
      return [`/devices/${gone.id}/stop`, {}];
    },
    'POST /vault/save': () =>
      Promise.resolve(['/vault/save', { message: { threadId: g.thread(), ...text('under the blue pot') } }]),
    'POST /vault/items/{id}/put-back': async () => {
      const { messageId } = await x.say(g.thread(), 'the door code is 4471');
      return [`/vault/items/${x.items().find((i) => i.kind === 'code')?.id}/put-back`, { messageId }];
    },
    'POST /vault/items/{id}/use': async () => {
      await x.say(g.thread(), 'my password for https://point.me is marmaladejar7');
      const { messageId } = await x.say(g.thread(), '> my password for https://point.me is kettledrum55');
      return [`/vault/items/${x.items().find((i) => i.kind === 'login')?.id}/use`, { messageId }];
    },
    'POST /vault/items/{id}/edge': async () => {
      const { messageId } = await x.say(g.thread(), 'the hulu password is salt and pepper');
      const item = x.items().find((i) => i.title === 'Hulu');
      return [`/vault/items/${item?.id}/edge`, { messageId, reads: 'longer' }];
    },
    'POST /vault/items/{id}/forget': async () => {
      await x.say(g.thread(), 'the alarm code is 9082');
      const item = x.items().find((i) => i.kind === 'code' && i.state !== 'removed');
      return [`/vault/items/${item?.id}/forget`, {}];
    },
  };
  const signedBy = (authority: OwnerSigned): JsonObject => ({
    authority: authority as unknown as JsonObject,
  });
  const vault: typeof cases = {
    'POST /vault/setup': () => {
      x.mac.vault.recoveryPub = new PairOfKeys().pub;
      const wraps = [x.owner.letIn(phone.id, x.chip.pub), x.owner.letIn('recovery', x.mac.vault.recoveryPub)];
      const setup = phone.own({ kind: 'vault_setup', ownerPub: x.owner.pub, wraps });
      return Promise.resolve(['/vault/setup', signedBy(setup)]);
    },
    'POST /vault/device': async () => {
      // The owner has not said yet that it is theirs, and its new key from above waits for its first word.
      await mac.call('GET', '/inbox');
      await isTheirs(x, mac);
      const { deviceId: forDevice, ...of } = x.owner.letIn(mac.id, x.chip.pub);
      const its = { ownerPub: x.owner.pub, forDevice, ...of };
      return ['/vault/device', signedBy(phone.own({ kind: 'vault_device', ...its }))];
    },
    'POST /secrets/vault': () => {
      const item = { kind: 'key', space: 'personal', fields: [{ name: 'key', value: 'under the blue pot' }] };
      return Promise.resolve(['/secrets/vault', { item }]);
    },
    'POST /vault/items/{id}/choice': async () => {
      const item = x.items().find((i) => i.kind === 'key')?.id ?? '';
      return [`/vault/items/${item}/choice`, signedBy(await x.signChoice(item, 'always'))];
    },
    'POST /vault/ask': () => Promise.resolve(['/vault/ask', { ask: askOf(mac, new PairOfKeys()) }, mac]),
    'POST /vault/locks': async () => {
      const { locks } = await x.prepareRekey();
      return ['/vault/locks', { locks: locks as unknown as JsonObject[] }];
    },
    'POST /vault/rekey': async () => ['/vault/rekey', signedBy(phone.own((await x.prepareRekey()).body))],
    'POST /vault/show': async () => {
      const lost = await add('mac');
      await x.say(g.thread(), 'the safe code is 7306');
      const item = x.items().find((i) => i.kind === 'code' && i.state !== 'removed')?.id ?? '';
      const own = g.thread({ privateTo: lost.id });
      g.host.store.tx((tx) =>
        tx.prepare('UPDATE vault_versions SET source_thread = ? WHERE item_id = ?').run([own, item]),
      );
      await phone.change('POST', `/devices/${lost.id}/revoke`);
      const { items, digest } = (await phone.call('GET', '/vault/items'))['unseen'] as JsonObject;
      return [
        '/vault/show',
        signedBy(phone.own({ kind: 'vault_show', items: items ?? 0, digest: digest ?? '' })),
      ];
    },
    'POST /vault/throw-away': async () => {
      const stranger = await add('mac');
      await x.say(g.thread({ privateTo: stranger.id }), 'the gate code is 5528', stranger);
      await phone.answer(cardOf({ g }, stranger), NOT_ME);
      const { items, digest } = (await phone.call('GET', '/vault/items'))['notYours'] as JsonObject;
      return ['/vault/throw-away', { items: items ?? 0, digest: digest ?? '' }];
    },
  };
  Object.assign(cases, vault);
  const mounted = (Object.keys(ROUTES) as RouteId[]).filter(
    (id) => ROUTES[id].mutation && !ROUTES[id].transient && routes.get(id) !== undefined,
  );
  assert.deepEqual(Object.keys(cases).sort(), mounted.sort(), 'a new route needs its case here');

  for (const [id, make] of Object.entries(cases)) {
    const [path, body, by = phone] = await make();
    const op = { clientOpId: randomUUID(), ...body };
    const method = id.split(' ')[0] ?? '';
    const [a, b] = await Promise.all([by.call(method, path, op), by.call(method, path, op)]);
    assert.deepEqual(a, b, id);
    const after = effects(g);
    assert.deepEqual(await by.call(method, path, op), a, id);
    assert.deepEqual(effects(g), after, id);
    await g.restart();
    // A Mac shows that it has its new key, and the helper hears again of a key it retired. That is not this request.
    const kept = effects(g);
    assert.deepEqual(await by.call(method, path, op), a, id);
    assert.deepEqual(effects(g), kept, id);
    const other = by.call(method, path, {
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

test('ops.transient_ended: a repeat that has waited tells nothing to a device that was removed meanwhile', async (t) => {
  const canary = 'papaya-of-the-page';
  const [ends, goes] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let waiting = 0;
  const { g, phone } = await paired(t, {
    wire(h) {
      mountTransient('POST /accounts/{id}/reauth', {
        async run() {
          waiting += 1;
          await ends.promise;
          return { status: 200, response: { status: 'connected' } };
        },
        async present() {
          waiting += 1;
          await goes.promise;
          return { status: 200, response: { status: 'on_page', card: canary } };
        },
      });
      void h;
    },
  });
  const body = { clientOpId: randomUUID(), mode: 'sign_in' };
  const ask = () => phone.raw('POST', '/accounts/acc_1/reauth', body);
  const first = ask();
  await until(() => waiting === 1);
  const repeat = ask();
  await until(() => waiting === 2);
  g.host.port('devices').revoke(phone.id, 'cli');
  goes.resolve();
  const told = await repeat;
  assert.equal(told.body['code'], 'device_revoked');
  assert.ok(!told.bytes.toString().includes(canary));
  ends.resolve();
  await first;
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
        aside: () => Promise.reject(new Error('the phone is the owner’s')),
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

test('ops.pause_whole: the switch, its event and the stored answer are one commit', async (t) => {
  const { g, phone } = await paired(t);
  const redact = g.f.redactor.redactJson.bind(g.f.redactor);
  let broken = false;
  // The answer of the operation is written last, so everything before it was done already.
  g.f.redactor.redactJson = (v) => {
    if (broken && typeof v === 'object' && v !== null && 'paused' in v) throw new Error('on purpose');
    return redact(v);
  };
  const stands = (): unknown => ({
    paused: g.rows("SELECT value FROM meta WHERE key = 'paused'")[0]?.['value'],
    barrier: g.switch.barrier,
    events: g.rows("SELECT type FROM events WHERE type LIKE 'system.%'").map((e) => e['type']),
    audit: g.rows("SELECT kind FROM audit_log WHERE kind IN ('pause', 'resume')").map((e) => e['kind']),
    ops: g.rows("SELECT route FROM client_ops WHERE route IN ('POST /pause', 'POST /resume')").length,
  });
  const pause = { clientOpId: 'pause-1' };
  broken = true;
  const failed = await phone.raw('POST', '/pause', pause);
  assert.equal(failed.status, 500);
  assert.deepEqual(stands(), { paused: '0', barrier: false, events: [], audit: [], ops: 0 });
  await g.restart();
  broken = false;
  await phone.call('POST', '/pause', pause);
  const paused = { paused: '1', barrier: true, events: ['system.paused'], audit: ['pause'], ops: 1 };
  assert.deepEqual(stands(), paused);

  // A resume that is not stored leaves everything stopped.
  const resume = (id: string): Promise<{ status: number }> =>
    phone.raw('POST', '/resume', {
      clientOpId: id,
      authority: phone.own({ kind: 'resume' }) as unknown as JsonObject,
    });
  broken = true;
  assert.equal((await resume('resume-1')).status, 500);
  assert.deepEqual(stands(), paused);
  broken = false;
  assert.equal((await resume('resume-2')).status, 200);
  assert.deepEqual(g.switch.writes.at(-1), { on: false, barrier: true }, 'it falls after the commit');
  const resumed = {
    ...{ paused: '0', barrier: false, events: ['system.paused', 'system.resumed'] },
    ...{ audit: ['pause', 'resume'], ops: 2 },
  };
  assert.deepEqual(stands(), resumed);
  // The answer to the pause had been lost. Asked for again it stops nothing now.
  assert.deepEqual(await phone.call('POST', '/pause', pause), { paused: true });
  assert.deepEqual(stands(), resumed);
});

test('runs.device_kinds: a run and its family tell which kinds of devices spoke to them', async (t) => {
  const { g, phone, add } = await paired(t);
  const cli = await add('cli');
  const thread = g.thread();
  const kinds = (runId: string): string[] =>
    g.host.store.readTx((r) => g.host.port('devices').spokeTo(r, runId));
  const take = (runId: string): void =>
    void g.host.store.tx((x) =>
      x.prepare('UPDATE messages SET run_id = ? WHERE run_id IS NULL').run([runId]),
    );
  const { runId } = (await phone.send(thread, 'from the phone')) as { runId: string };
  assert.deepEqual(kinds(runId), [], 'what no run has taken yet moves nobody');
  take(runId);
  assert.deepEqual(kinds(runId), ['phone']);
  const child = `run_${'0'.repeat(25)}1`;
  g.host.store.tx((x) =>
    x
      .prepare(
        `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane,
           budget_micro, spent_micro, generation, created_at)
         SELECT ?, root_id, id, thread_id, bot, space, source, mode, attended, 'succeeded', model, lane, 0, 0, 0, 0
         FROM runs WHERE id = ?`,
      )
      .run([child, runId]),
  );
  // A message that comes in the middle counts from when it is taken, for the whole family.
  await cli.send(thread, 'and from a command line');
  take(runId);
  assert.deepEqual(
    [kinds(runId), kinds(child)],
    [
      ['cli', 'phone'],
      ['cli', 'phone'],
    ],
  );
  const other = (await phone.send(g.thread(), 'elsewhere')) as { runId: string };
  take(other.runId);
  assert.deepEqual(kinds(other.runId), ['phone']);
});

test('usage.report: the one of the budget, for the device that asks', async (t) => {
  const report = (deviceId?: string): object => ({ deviceId, today: 7 });
  const { phone } = await paired(t, { wire: (h) => h.provide('budget', { report } as Budget) });
  assert.deepEqual(await phone.call('GET', '/usage'), { deviceId: phone.id, today: 7 });
});
