import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { checkPlace, openSocket, socketPath } from '../../src/models/local-socket.ts';
import { PolicyFilter } from '../../src/models/policy-filter.ts';
import { Profiles, runsHere } from '../../src/models/profiles.ts';
import type { ContextPolicy, ModelRef } from '../../src/models/types.ts';
import { errorOf, modelLab, refOf, textOf, until } from '../support/model-lab.ts';
import { modelOnSocket, ownFolder } from '../support/model-socket.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { putItem } from '../support/signer.ts';
import { says, settings } from '../support/two-providers.ts';

const HOME: ModelRef = { provider: 'home', model: 'own' };
const AWAY: ModelRef = { provider: 'away', model: 'main' };
const secret: ContextPolicy = { spaces: ['personal'], dataClass: 'personal', private: true, health: false };
const open: ContextPolicy = { spaces: ['personal'], dataClass: 'public', private: false, health: false };
const model = (provider: string, id: string) => ({
  ...{ provider, model: id, contextTokens: 200_000, capabilities: [] },
});

/** The daemon with a model on a socket that the owner signed for, and a vendor beside it. */
async function atHome(t: TestContext, turns: string[]) {
  const folder = ownFolder(t);
  const socket = join(folder, 'model.sock');
  const lab = await modelLab(
    t,
    { models: [model('fake', 'own'), model('fake', 'main')], turns: turns.map((x) => says(x)) },
    { provider: { openai_compatible: 'fake' } },
  );
  let running = await modelOnSocket(t, socket, lab.server);
  const own = lab.profile('home', 'openai_compatible', { socket, auth: 'none', models: [settings('own')] });
  lab.profile('away', 'openai_compatible', { models: [settings('main')] });
  lab.allow('personal', 'home', { socket, models: ['own'] });
  lab.allow('personal', 'away', { models: ['main'] });
  lab.price('home', 'own', { input: 0, output: 0 });
  lab.price('away', 'main', { input: 1, output: 1 });
  await lab.ready();
  const again = async (): Promise<void> => {
    await running.close();
    running = await modelOnSocket(t, socket, lab.server);
  };
  const ask = (chain: ModelRef[], policy = secret) => lab.ask({ chain, policy });
  const health = (): string => JSON.stringify(lab.host.port('modelControl').health());
  return { ...{ lab, folder, socket, own, again, ask, health }, server: () => running };
}

test('socket.private_talk: a model on a socket of this account gets private text, also in a space of "This Mac only"', async (t) => {
  const { lab, ask, again, server } = await atHome(t, ['from home', 'still from home', 'after a restart']);
  assert.ok(server().opened() > 0, 'its catalogue came over the socket');
  assert.equal(textOf(await ask([HOME, AWAY])), 'from home');

  lab.f.store?.tx((tx) =>
    putItem(tx, { kind: 'thing_setting', key: 'local_only.personal', value: true, signature: null, at: 1 }),
  );
  const events = await ask([AWAY, HOME]);
  assert.equal(textOf(events), 'still from home');
  assert.equal(refOf(events)?.provider, 'home');
  assert.match(errorOf(await ask([AWAY]))?.detail ?? '', /kept on this Mac, and away is not/);

  // A server that was started again has a new socket at the same place, and needs no second signature.
  await again();
  assert.equal(textOf(await ask([HOME])), 'after a restart');
  lab.script.check();
});

test('socket.proxy: a private socket cannot make Claude a local reader or a health model', async (t) => {
  const socket = join(ownFolder(t), 'proxy.sock');
  const lab = await modelLab(
    t,
    { models: [model('fake', 'own')], turns: [says('From the proxy.')] },
    { provider: { anthropic: 'fake' } },
  );
  await modelOnSocket(t, socket, lab.server, 'anthropic');
  lab.profile('home', 'anthropic', { socket, auth: 'none', models: [settings('own')] });
  lab.allow('personal', 'home', { socket });
  lab.price('home', 'own', { input: 1, output: 1 });
  await lab.ready();
  assert.equal(textOf(await lab.ask({ chain: [HOME], policy: secret })), 'From the proxy.');
  const call = lab.server.calls()[0] ?? assert.fail();
  assert.equal(call.headers['x-api-key'], undefined);
  assert.equal(call.headers.authorization, undefined);
  lab.script.check();
  const store = () => lab.host.store;
  const profiles = new Profiles(store, ['anthropic']);
  assert.equal(runsHere(profiles.find(HOME)), false);
  assert.deepEqual(lab.host.port('ownModels')(), []);
  const policy = new PolicyFilter(store, profiles, undefined, undefined, undefined, undefined, () => true);
  assert.deepEqual(policy.allowed([HOME], secret), [HOME]);
  assert.deepEqual(policy.allowed([HOME], { ...secret, health: true }), []);
  store().tx((tx) =>
    putItem(tx, { kind: 'thing_setting', key: 'local_only.personal', value: true, signature: null, at: 1 }),
  );
  assert.deepEqual(policy.allowed([HOME], secret), []);
  assert.deepEqual(policy.allowed([HOME], open), []);
});

test('socket.consent: the entry decides what it gets, and holds for the socket that the owner read', async (t) => {
  const { lab, folder, socket, own, ask } = await atHome(t, ['public only']);
  const refused = async (policy: ContextPolicy, why: RegExp): Promise<void> => {
    const e = errorOf(await ask([HOME], policy));
    assert.equal(e?.code, 'provider_not_allowed');
    assert.match(e.detail, why);
  };
  lab.allow('personal', 'home', { socket, models: ['own'], signed: false });
  await refused(secret, /no signed statement/);
  lab.allow('personal', 'home', { socket, models: ['own'], dataClasses: ['public'] });
  await refused(secret, /does not allow personal data/);
  // An entry of a time when it had an address, or that never said where it is.
  lab.allow('personal', 'home', { models: ['own'] });
  await refused(secret, /has allowed another place/);
  assert.equal(textOf(await ask([HOME], open)), 'public only');

  // After the consent the settings name another socket, and then an address.
  lab.allow('personal', 'home', { socket, models: ['own'] });
  const other = join(folder, 'other.sock');
  await modelOnSocket(t, other, lab.server);
  const set = (sql: string, value: string): void =>
    void lab.f.store?.tx((tx) => tx.prepare(sql).run([value, own]));
  set("UPDATE accounts SET config = json_set(config, '$.provider.socket', ?) WHERE id = ?", other);
  for (const policy of [secret, open]) await refused(policy, /has allowed another place/);
  set(
    "UPDATE accounts SET config = json_set(json_remove(config, '$.provider.socket'), '$.provider.baseUrl', ?) WHERE id = ?",
    lab.server.baseUrl('openai_compatible'),
  );
  for (const policy of [secret, open]) await refused(policy, /has allowed another place/);
  lab.script.check();
});

test('socket.refused: with a folder or a socket that others can use, nothing is sent and the next model answers', async (t) => {
  const { lab, folder, socket, ask, server, health } = await atHome(t, [
    'away',
    'away',
    'away',
    'home again',
  ]);
  const calls = () => lab.server.calls().length;
  const bad = async (why: RegExp, chain = [HOME]): Promise<void> => {
    const [asked, took] = [calls(), server().opened()];
    const e = errorOf(await ask(chain));
    assert.equal(e?.code, 'provider_not_allowed');
    assert.match(e.detail, why);
    assert.deepEqual([calls(), server().opened()], [asked, took]);
    assert.match(health(), why);
    const events = await ask([HOME, AWAY]);
    assert.equal(textOf(events), 'away');
  };
  chmodSync(folder, 0o720);
  await bad(/is open to other accounts/);
  chmodSync(folder, 0o700);

  const [root, moved] = [dirname(folder), `${folder}-moved`];
  renameSync(folder, moved);
  symlinkSync(moved, folder);
  await bad(/is a link/);
  rmSync(folder);
  renameSync(moved, folder);

  chmodSync(root, 0o777);
  await bad(/can be changed by other accounts/);
  chmodSync(root, 0o700);

  assert.equal(textOf(await ask([HOME])), 'home again');
  assert.doesNotMatch(health(), /accounts|is a link/);
  assert.equal(socketPath(socket), socket);
  lab.gate.check();
  lab.script.check();
});

test('socket.place: a foreign owner, an open folder, a link and a plain file are each refused by name', (t) => {
  const folder = ownFolder(t);
  const path = join(folder, 'model.sock');
  const refused = (at: string, why: RegExp, account?: number): void =>
    assert.throws(() => checkPlace(at, account), { code: 'provider_not_allowed', message: why });
  assert.equal(checkPlace(path).socket, null, 'a model that does not run is no fault');
  // A folder of the system, and one of this account when the installation runs in another.
  refused('/usr/bin/model.sock', /usr\/bin belongs to another account/);
  refused(path, /belongs to another account/, (process.getuid?.() ?? 0) + 1);
  refused(join(folder, 'gone', 'model.sock'), /is not there/);
  for (const mode of [0o770, 0o702, 0o710, 0o704]) {
    chmodSync(folder, mode);
    refused(path, /is open to other accounts/);
  }
  chmodSync(folder, 0o700);
  writeFileSync(path, '');
  refused(path, /is no socket/);
  rmSync(path);
  symlinkSync('/usr/bin/true', path);
  refused(path, /is a link/);
  for (const v of [
    'model.sock',
    '/a/../b.sock',
    '/a//b.sock',
    '/a/b/',
    '/a/b\n.sock',
    7,
    `/${'x'.repeat(103)}`,
  ])
    assert.throws(() => socketPath(v), { code: 'invalid_argument' });
});

test('socket.exchanged: a socket or a folder that changes between the look and the open gets nothing', async (t) => {
  const { lab, folder, socket } = await atHome(t, []);
  const { signal } = new AbortController();
  // The connection is made in the same step as the look, so what is moved now is moved in between.
  const first = openSocket(socket, signal);
  renameSync(socket, `${socket}.old`);
  await modelOnSocket(t, socket, lab.server);
  await assert.rejects(first, { code: 'provider_not_allowed', message: /was exchanged/ });

  const second = openSocket(socket, signal);
  renameSync(folder, `${folder}-moved`);
  mkdirSync(folder, { mode: 0o700 });
  await modelOnSocket(t, socket, lab.server);
  await assert.rejects(second, { code: 'provider_not_allowed', message: /was exchanged/ });
  assert.equal(lab.server.calls().length, 0);
});

test('socket.entries: the access entries are read once, and again when the folder or the socket has changed', async (t) => {
  const { lab, folder, socket, again } = await atHome(t, []);
  const { signal } = new AbortController();
  const read: string[][] = [];
  let found: string | undefined;
  const open_ = async (): Promise<void> => {
    const line = await openSocket(socket, signal, (paths) => (read.push([...paths]), Promise.resolve(found)));
    line.destroy();
  };
  /** How often they were read for this. */
  const reads = async (fn: () => Promise<void>): Promise<number> => (await fn(), read.splice(0).length);
  // Its catalogue came over it already.
  assert.equal(await reads(open_), 0);
  chmodSync(folder, 0o700);
  assert.deepEqual([await reads(open_), await reads(open_), await reads(open_)], [1, 0, 0]);
  // A server that was started again.
  await again();
  assert.deepEqual([await reads(open_), await reads(open_)], [1, 0]);
  chmodSync(socket, 0o600);
  await open_();
  assert.deepEqual(read.splice(0), [[folder, socket]]);

  // What was found once is looked for again at each request, until it is gone.
  chmodSync(socket, 0o600);
  found = socket;
  for (let n = 0; n < 2; n++)
    await assert.rejects(open_, { code: 'provider_not_allowed', message: /has access entries for other/ });
  assert.equal(read.splice(0).length, 2);
  found = undefined;
  assert.deepEqual([await reads(open_), await reads(open_)], [1, 0]);
  assert.equal(lab.server.calls().length, 0);
});

test(
  'socket.entries: real ones of this Mac are found, which change nothing but the time of the inode',
  ON_MAC,
  async (t) => {
    const { lab, folder, socket } = await atHome(t, []);
    const { signal } = new AbortController();
    execFileSync('/bin/chmod', ['+a', 'everyone allow read', folder]);
    await assert.rejects(openSocket(socket, signal), { message: /has access entries for other/ });
    execFileSync('/bin/chmod', ['-N', folder]);
    (await openSocket(socket, signal)).destroy();
    assert.equal(lab.server.calls().length, 0);
  },
);

test('socket.down: a model that is not running is out of capacity, and the next one answers', async (t) => {
  const { lab, ask, server, socket } = await atHome(t, ['away']);
  await server().close();
  const answer = ask([HOME]);
  await until('the wait', () => lab.f.lines.some((l) => l.includes('models.wait')));
  await lab.clock.advance(5_100);
  const e = errorOf(await answer);
  assert.equal(e?.code, 'provider_capacity');
  assert.match(e.detail, new RegExp(`${socket} cannot be reached`));
  assert.equal(lab.gate.after_[0]?.r, null, 'it cost nothing');
  assert.equal(textOf(await ask([HOME, AWAY])), 'away');
  await until('the settlements', () => lab.gate.after_.length === lab.gate.before_.length);
  lab.gate.check();
});
