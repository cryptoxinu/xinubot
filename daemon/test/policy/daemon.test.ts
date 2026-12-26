import assert from 'node:assert/strict';
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { systemClock } from '../../src/clock.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { type Program, freePort, program } from '../support/program.ts';
import { type ScriptedDevice, ScriptedClients, until } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { tempRoot } from '../support/temp-store.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

interface Item {
  key: string;
  value: Json;
  counts: boolean;
  why?: string;
}
/** The rights of a bot are of another kind than a setting for a tool. */
const itemFor = (key: string, value: Json): JsonObject => ({
  ...{ kind: key.startsWith('primary.') ? 'bot_permission' : 'thing_setting', key, value },
});
/** Asks for a change on the phone, and gives the owner's signature on it. */
async function signed(phone: ScriptedDevice, key: string, value: Json): Promise<JsonObject> {
  const asked = await phone.change('POST', '/policy/pending', { items: [itemFor(key, value)] });
  const { pendingId, diff, policyVersion } = asked as {
    pendingId: string;
    diff: string;
    policyVersion: number;
  };
  return phone.own({
    kind: 'policy',
    pendingId,
    diffDigest: sha256Hex(diff),
    policyVersion,
  }) as unknown as JsonObject;
}
const sign = async (phone: ScriptedDevice, key: string, value: Json): Promise<unknown> =>
  phone.change('POST', '/policy/confirm', { authority: await signed(phone, key, value) });
const itemOf = async (phone: ScriptedDevice, key: string): Promise<Item | undefined> =>
  ((await phone.call('GET', '/policy'))['items'] as unknown as Item[]).find((i) => i.key === key);
const verdictOf = async (phone: ScriptedDevice, key: string): Promise<unknown[]> => {
  const item = await itemOf(phone, key);
  return [item?.value, item?.counts, item?.why];
};

/** The program as Xinu Host starts it, on one folder and one port, with a phone that is paired. */
async function onThisMac(t: TestContext) {
  const [root, port] = [tempRoot(t), await freePort()];
  let d!: Program;
  const start = async (): Promise<Program> => {
    d = program(t, root, port);
    await d.says('"step":"work"');
    return d;
  };
  await start();
  const clients = new ScriptedClients(t, { port, clock: systemClock });
  const phone = await clients.device('phone').pair(await d.pair());
  return {
    ...{ root, clients, phone, start, daemon: () => d },
    async kill(): Promise<void> {
      d.process.kill('SIGKILL');
      await d.ended;
    },
  };
}

test('policy.started: a permission that was taken back does not come back with an old copy of the database', async (t) => {
  const x = await onThisMac(t);
  const [key, other] = ['*/*/web.fetch', '*/*/web.search'];
  await sign(x.phone, key, 'allow');
  await x.kill();
  const [state, copy] = [join(dataDir(x.root).database, '..'), join(tempRoot(t), 'copy')];
  cpSync(state, copy, { recursive: true });

  await x.start();
  assert.deepEqual(
    await verdictOf(x.phone, key),
    ['allow', true, undefined],
    'a kill alone takes nothing away',
  );
  await sign(x.phone, key, 'block');
  await sign(x.phone, other, 'block');
  await x.kill();
  rmSync(state, { recursive: true });
  cpSync(copy, state, { recursive: true });

  await x.start();
  assert.deepEqual(await verdictOf(x.phone, key), ['block', false, 'not_the_newest']);
  assert.deepEqual(await verdictOf(x.phone, other), ['block', false, 'not_the_newest'], 'its row is gone');
  const { entries } = (await x.phone.call('GET', '/audit?after=0&q=refused')) as unknown as {
    entries: { kind: string; body: JsonObject }[];
  };
  const told = entries.filter((r) => r.kind === 'policy').map((r) => [r.body['refused'], r.body['key']]);
  assert.deepEqual(told.sort(), [
    ['missing', other],
    ['old', key],
  ]);

  // The way through is a signature, and it needs no other step.
  await sign(x.phone, key, 'allow');
  assert.deepEqual(await verdictOf(x.phone, key), ['allow', true, undefined]);
  await sign(x.phone, other, null);
  assert.equal(await itemOf(x.phone, other), undefined);
});

test('policy.started: a permission that was taken back just before a kill is taken back at the Mac too', async (t) => {
  const x = await onThisMac(t);
  const key = '*/*/web.fetch';
  await sign(x.phone, key, 'allow');
  const { helper } = x.daemon();
  const authority = await signed(x.phone, key, null);
  helper.hang();
  const lost = assert.rejects(x.phone.change('POST', '/policy/confirm', { authority }));
  const told = (): number => helper.calls.filter((c) => c.method === 'system.policy_seen').length;
  const before = told();
  await until(() => told() > before, 'the word to Xinu Host');
  await x.kill();
  await lost;
  assert.equal(helper.memory.known().rules[0]?.removed, false);

  await x.start();
  assert.equal(x.daemon().helper.memory.known().rules[0]?.removed, true);
  assert.equal(await itemOf(x.phone, key), undefined);
  await x.kill();
  const db = new DatabaseSync(dataDir(x.root).database);
  assert.deepEqual(db.prepare('SELECT key FROM policy_items WHERE key = ?').all(key), []);
  db.close();
});

test('policy.started: what was closed without a signature, or beside a silent Xinu Host, stays closed', async (t) => {
  const x = await onThisMac(t);
  const [local, key] = ['local_only.work', '*/*/web.fetch'];
  const keep = () => x.phone.change('POST', '/policy/pending', { items: [itemFor(local, true)] });
  await keep();
  await sign(x.phone, local, false);
  assert.equal((await itemOf(x.phone, local))?.value ?? false, false);
  await sign(x.phone, key, 'allow');
  await x.kill();
  const [state, copy] = [join(dataDir(x.root).database, '..'), join(tempRoot(t), 'copy')];
  cpSync(state, copy, { recursive: true });

  await x.start();
  const { helper } = x.daemon();
  helper.hang();
  // The owner gets the answer although nobody says a word at the Mac.
  await sign(x.phone, key, 'block');
  assert.deepEqual(await verdictOf(x.phone, key), ['block', true, undefined]);
  assert.equal((await keep())['inForce'], true);
  await assert.rejects(sign(x.phone, key, 'allow'), /policy_blocked|Xinu Host is not answering/);
  await x.kill();

  await x.start();
  const { rules } = x.daemon().helper.memory.known();
  assert.deepEqual(
    rules.map((r) => [r.key, r.closed, r.removed]),
    [
      [key, undefined, false],
      [local, 'rule', false],
    ],
  );
  await x.kill();
  rmSync(state, { recursive: true });
  cpSync(copy, state, { recursive: true });
  await x.start();
  assert.deepEqual(await verdictOf(x.phone, key), ['block', false, 'not_the_newest']);
  assert.equal((await itemOf(x.phone, local))?.value, true);
});

test('policy.started: with "approve on this Mac" switched off the key of that Mac goes, and signing still works', async (t) => {
  const x = await onThisMac(t);
  const host = 'mac_approval_on_host';
  await sign(x.phone, host, 'allow');
  const mac = x.clients.device('mac');
  mac.daemonPub = x.phone.daemonPub;
  await x.phone.enrol(mac.offer({ approve: true, hostInstalled: true }));
  await mac.wait();
  // Its key counts from its first call.
  await mac.call('GET', '/devices');
  // The daemon that runs keeps the database for itself.
  const signs = async (): Promise<boolean> => {
    const { devices } = (await x.phone.call('GET', '/devices')) as unknown as { devices: JsonObject[] };
    return devices.find((d) => d['id'] === mac.id)?.['approvalKeyId'] !== undefined;
  };
  assert.equal(await signs(), true);
  await sign(x.phone, host, null);
  assert.equal(await signs(), false);

  await x.kill();
  await x.start();
  const key = '*/*/web.fetch';
  await sign(x.phone, key, 'allow');
  assert.deepEqual(await verdictOf(x.phone, key), ['allow', true, undefined]);
});

test('policy.started: a bot acts by what the owner signed last, whatever row lies in the database', async (t) => {
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    {
      facts: () =>
        Promise.resolve(factsOf({ target: { to: 'the board' }, payload: new TextEncoder().encode('Noon') })),
    },
  );
  const posts: Turn[] = [
    { events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'hi' } } }, { stop: 'tool_calls' }] },
    { events: [{ text: 'Done.' }, { stop: 'end' }] },
  ];
  const d = await wholeDaemon(t, [...posts, ...posts, ...posts], { tools: [post] });
  const key = '*/*/post.send';
  const row = () =>
    d.rows('SELECT * FROM policy_items WHERE key = ?', key)[0] as Record<string, string | number>;
  await sign(d.phone, 'primary.mode', 'run_everything');
  await sign(d.phone, key, 'allow');
  const allowed = row();
  assert.equal(await d.ask(await d.thread(), 'Tell them.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 1);

  await sign(d.phone, key, 'block');
  const { value, signature } = allowed;
  assert.ok(value !== undefined && signature !== undefined);
  d.store.tx((tx) =>
    tx.prepare('UPDATE policy_items SET value = ?, signature = ? WHERE key = ?').run([value, signature, key]),
  );
  assert.equal(row()['value'], '"allow"');
  assert.equal(await d.ask(await d.thread(), 'Tell them.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 1, 'the row says yes, and Xinu Host knows better');

  await sign(d.phone, key, 'always_ask');
  assert.equal(await d.ask(await d.thread(), 'Tell them.'), 'needs_owner', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 1);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(post.ran.length, 2);
  d.script.check();
});
