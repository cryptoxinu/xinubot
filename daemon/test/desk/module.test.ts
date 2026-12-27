import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { type Socket, connect } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HelperParams, HelperResults, Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { LOOKED_EVERY_MS } from '../../src/desk/home.ts';
import { HostMac } from '../../src/desk/host-mac.ts';
import { macModule } from '../../src/desk/module.ts';
import { REST_MS } from '../../src/desk/lifecycle.ts';
import { MOST_HOSTS } from '../../src/desk/pace.ts';
import { MacReady } from '../../src/desk/ready.ts';
import { MOST_MEMORY_BYTES } from '../../src/desk/size.ts';
import type { FixtureMap } from '../support/fake-helper.ts';
import { FakeProxy } from '../support/fake-mac.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { onEnd } from '../support/on-end.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { readyFacts } from './facts.ts';

const GIB = 1024 ** 3;
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const SENTENCE = 'You run one copy of macOS on a Mac that you own.';

/** Xinu Host with `xinu-vm`, as far as its answers go. */
class VmHost {
  readonly orders: string[] = [];
  starts: HelperParams['vm.start'][] = [];
  wakes: HelperParams['vm.wake'][] = [];
  run: (Pick<HelperResults['vm.status'], 'stage' | 'resting' | 'inside'> & { attempt: number }) | null = null;
  about: Partial<HelperResults['vm.precheck']> = { guestSpace: 'work', guestOs: '27.0' };

  readonly fixtures: FixtureMap = {
    'vm.precheck': () =>
      ({
        ...{ role: 'operator', memoryMb: 48 * 1024, place: 'open', startDiskFree: 200e9 },
        ...{ volume: { used: 27e9, free: 37e9 }, liveHeld: 27e9, copies: ['setup'] },
        ...{ hostOs: '27.0', imageOs: '27.0', shares: [] },
        ...(this.run === null ? {} : { attempt: this.run.attempt }),
        ...this.about,
      }) as unknown as Json,
    'vm.status': () =>
      (this.run === null ? { stage: 'off' } : { ...this.run, volumeFree: 30e9 }) as unknown as Json,
    'vm.start': (p) => {
      const asked = p as unknown as HelperParams['vm.start'];
      this.starts.push(asked);
      this.run = { attempt: asked.attempt, stage: 'started' };
      return this.#order('start');
    },
    'vm.stop': () => {
      this.run = null;
      return this.#order('stop');
    },
    'vm.rest': () => {
      if (this.run !== null) this.run.resting = true;
      return this.#order('rest');
    },
    'vm.wake': (p) => {
      this.wakes.push(p as unknown as HelperParams['vm.wake']);
      if (this.run !== null) this.run = { attempt: this.run.attempt, stage: 'ready' };
      return this.#order('wake');
    },
    'vm.pause': () => {
      this.run = null;
      return this.#order('pause');
    },
  };

  #order(name: string): Json {
    this.orders.push(name);
    return { ok: true };
  }
}

/** Nobody has made a guest yet. */
const EMPTY: VmHost['about'] = { volume: { used: 0, free: 64e9 }, liveHeld: 0, copies: [] };
const freeMemory = (d: WholeDaemon, freeBytes: number): void => {
  d.mac.macMemory = { freeBytes, pressure: 1, swappedOutBytes: 0 };
};

interface Lab {
  d: WholeDaemon;
  vm: VmHost;
  proxy: FakeProxy;
}
interface LabOptions {
  /** A way to the web that the test sees into. Without it, the one that ships, to an internet of the test. */
  hasWay: boolean;
  /** As the build after the second audit makes one. The module that ships makes none. */
  makes?: boolean;
  about?: VmHost['about'];
  root?: string;
}
/** The daemon with every module that ships. */
async function lab(t: TestContext, o: LabOptions = { hasWay: true }): Promise<Lab> {
  const vm = new VmHost();
  if (o.about !== undefined) vm.about = o.about;
  const proxy = new FakeProxy();
  const d = await wholeDaemon(t, () => says('Here I am.'), {
    fixtures: vm.fixtures,
    ...(o.root === undefined ? {} : { root: o.root }),
    ...(o.hasWay
      ? {
          swap: (m) =>
            m.name === 'mac' ? macModule({ proxy, ...(o.makes === true ? { isMakingOpen: true } : {}) }) : m,
        }
      : { web: await startFixtureWeb(t) }),
  });
  await d.host.need('mac');
  freeMemory(d, 30 * GIB);
  d.mac.freeOutside = 200e9;
  return { d, vm, proxy };
}

const MAKES: LabOptions = { hasWay: true, makes: true };

/** The owner changes a setting on the phone, reads it and signs. */
async function set(d: WholeDaemon, key: string, value: Json): Promise<string> {
  const asked = await d.phone.change('POST', '/policy/pending', {
    items: [{ kind: 'thing_setting', key, value }],
  });
  await sign(d, asked as unknown as Pending);
  return asked['diff'] as string;
}
interface Pending {
  pendingId: string;
  diffDigest: string;
  policyVersion: number;
}
async function sign(d: WholeDaemon, { pendingId, diffDigest, policyVersion }: Pending): Promise<void> {
  const by = d.phone.approve ?? assert.fail('this phone cannot approve');
  const body = canonicalJson({
    ...{ v: 1, kind: 'policy', pendingId, diffDigest, policyVersion },
    ...{ expiresAt: d.host.clock.now() + 60_000, deviceId: d.phone.id, nonce: d.phone.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
  });
  await d.phone.change('POST', '/policy/confirm', {
    authority: { body, keyId: by.keyId, signature: by.sign(body) },
  });
}
/** What was chosen at the Mac and waits on the phone, by its card. */
function waiting(d: WholeDaemon): (Pending & { diff: string })[] {
  return d
    .rows(
      `SELECT p.id, p.diff, json_extract(p.source, '$.policyVersion') AS version FROM proposals p
       JOIN cards c ON json_extract(c.body, '$.proposalId') = p.id AND c.kind = 'proposal' AND c.state = 'open'
       WHERE p.state = 'open' AND json_extract(p.source, '$.about') = 'own_mac'`,
    )
    .map((r) => {
      const diff = String(r['diff']);
      return {
        ...{ pendingId: String(r['id']), diff, diffDigest: sha256Hex(diff) },
        policyVersion: Number(r['version']),
      };
    });
}
async function allowed(d: WholeDaemon): Promise<void> {
  await set(d, 'mac:licence_confirmed', { at: 1, text: SENTENCE });
  assert.match(await set(d, 'mac:work:enabled', true), /own Mac for Work is switched on/);
}
/** From the tap to a guest with a desktop. */
async function awake({ d, vm }: Lab): Promise<number> {
  const { attempt } = await d.mac.call('daemon.mac_start', { space: 'work' });
  if (vm.run !== null) vm.run.stage = 'ready';
  await until('it is awake', () => d.host.port('ownMac').state === 'awake');
  return attempt;
}
const row = async (d: WholeDaemon): Promise<JsonObject | undefined> => {
  const { components } = await d.phone.call('GET', '/health');
  return (components as JsonObject[]).find((c) => c['component'] === 'mac');
};
const answers = async (d: WholeDaemon): Promise<void> =>
  assert.equal(await d.ask(await d.thread(), 'Are you there?'), 'succeeded', d.lines.slice(-6).join(''));
const refused = (code: string) => (e: unknown) => (e as { code?: string }).code === code;

test('daemon.mac: from the tap at the Mac to a guest with a desktop, and a Pause on the phone takes its way out', async (t) => {
  const x = await lab(t);
  const { d, vm, proxy } = x;
  await assert.rejects(d.mac.call('daemon.mac_start', { space: 'work' }), refused('needs_approval'));
  await allowed(d);
  const attempt = await awake(x);
  const [asked] = vm.starts;
  assert.deepEqual(
    [asked?.attempt, asked?.space, asked?.proxy.password],
    [attempt, 'work', 'made for a test'],
  );
  assert.match(JSON.stringify((await row(d))?.['detail']), /It is on/);
  // It holds a place among the large parts, so a reading model has to wait.
  await assert.rejects(d.host.port('bigPieces').take('reader', { memoryBytes: 1 }), refused('host_busy'));
  await answers(d);

  await d.phone.change('POST', '/pause', {});
  await until('it is halted', () => vm.orders.includes('pause'));
  assert.deepEqual([...proxy.open], []);
  await until('it is off', () => d.host.port('ownMac').state === 'off');
  (await d.host.port('bigPieces').take('reader', { memoryBytes: 1 }))();
  await assert.rejects(d.mac.call('daemon.mac_start', { space: 'work' }), refused('paused'));
  assert.deepEqual(vm.orders, ['start', 'pause']);
  // The credential is in no log.
  assert.doesNotMatch(d.lines.join(''), /made for a test/);
});

test('daemon.mac: it starts from 12.5 GB free, as its limit is 4.5 GB and 8 stay beside it (R-560)', async (t) => {
  const x = await lab(t);
  await allowed(x.d);
  freeMemory(x.d, 12.5 * GIB - 1);
  await assert.rejects(x.d.mac.call('daemon.mac_start', { space: 'work' }), refused('host_busy'));
  const { ok, checks } = await x.d.mac.call('daemon.mac_look', { space: 'work', op: 'start' });
  assert.deepEqual(
    [ok, checks.filter((c) => !c.ok).map((c) => [c.name, c.code])],
    [false, [['room', 'host_busy']]],
  );
  assert.deepEqual(x.vm.orders, []);
  freeMemory(x.d, 12.5 * GIB);
  await awake(x);
  assert.equal(MOST_MEMORY_BYTES + 8 * GIB, 12.5 * GIB);
});

test('page.one_signature: what is chosen at the Mac is one card, and nothing of it holds before the phone has signed', async (t) => {
  const { d, vm } = await lab(t, MAKES);
  await answers(d);
  vm.about = { ...EMPTY, imageOs: '27.0' };
  const look = (memoryMb?: number, space = 'work') =>
    d.mac.call('daemon.mac_look', {
      ...{ space, op: 'create' },
      ...(memoryMb === undefined ? {} : { memoryMb }),
    });
  const failed = async (...of: Parameters<typeof look>) =>
    (await look(...of)).checks.filter((c) => !c.ok).map((c) => c.name);

  const before = await look();
  assert.match(
    before.terms,
    /^… to install, use and run up to two \(2\) additional copies .* non-commercial use\.$/,
  );
  assert.deepEqual(before.sizes, [
    { memoryMb: 8192, holdsMb: 8704 },
    { memoryMb: 4096, holdsMb: 4608 },
  ]);
  assert.deepEqual([before.asked, before.ready, await failed()], [false, undefined, ['licence', 'enabled']]);

  await assert.rejects(
    d.mac.call('daemon.mac_ask', { space: 'work', memoryMb: 6144 }),
    refused('invalid_argument'),
  );
  // A size that there is, on a Mac that is too small for it.
  vm.about = { ...vm.about, memoryMb: 24 * 1024 };
  await assert.rejects(
    d.mac.call('daemon.mac_ask', { space: 'work', memoryMb: 8192 }),
    refused('invalid_argument'),
  );
  vm.about = { ...vm.about, memoryMb: 48 * 1024 };
  await assert.rejects(d.mac.call('daemon.mac_ask', { space: 'elsewhere' }), refused('invalid_argument'));
  assert.deepEqual(waiting(d), []);

  assert.deepEqual(await d.mac.call('daemon.mac_ask', { space: 'work', memoryMb: 4096 }), { state: 'asked' });
  const [card, ...more] = waiting(d);
  assert.ok(card !== undefined && more.length === 0);
  for (const said of [before.terms.slice(0, 60), 'is switched on', 'always ready with 4 GB. It holds 4.5 GB'])
    assert.ok(card.diff.includes(said), said);
  // Pressed again it is the same card. Another choice takes its place.
  await d.mac.call('daemon.mac_ask', { space: 'work', memoryMb: 4096 });
  assert.deepEqual(waiting(d), [card]);
  await d.mac.call('daemon.mac_ask', { space: 'work' });
  const [spare] = waiting(d);
  assert.ok(
    spare !== undefined && spare.pendingId !== card.pendingId && !spare.diff.includes('always ready'),
  );
  await d.mac.call('daemon.mac_ask', { space: 'work', memoryMb: 4096 });
  assert.deepEqual([(await look()).asked, await failed(4096)], [true, ['licence', 'enabled']]);

  const [last, ...others] = waiting(d);
  assert.ok(last !== undefined && others.length === 0);
  await sign(d, last);
  const { asked, ready, ok } = await look(4096);
  assert.deepEqual([asked, ready, ok], [false, 4096, true]);
  // It is good for this space with this size, and for nothing else.
  for (const other of [[8192], [undefined], [4096, 'personal']] as const) {
    const [memoryMb, space = 'work'] = other;
    assert.deepEqual(await failed(memoryMb, space), ['enabled'], other.join());
    const choice = { space, ...(memoryMb === undefined ? {} : { memoryMb }) };
    await assert.rejects(d.mac.call('daemon.mac_make', choice), refused('needs_approval'));
  }
  assert.ok((await d.mac.call('daemon.mac_make', { space: 'work', memoryMb: 4096 })).attempt > 0);
  await d.mac.call('daemon.mac_stop', { force: true });
  assert.deepEqual(await d.mac.call('daemon.mac_ask', { space: 'work', memoryMb: 4096 }), {
    state: 'nothing',
  });
  assert.deepEqual(waiting(d), []);

  // Only the size changes, so only that is asked for, and a no is a no.
  await d.mac.call('daemon.mac_ask', { space: 'work', memoryMb: 8192 });
  const [larger] = waiting(d);
  assert.ok(larger?.diff.includes('always ready with 8 GB') === true && !larger.diff.includes('switched on'));
  await d.phone.change('POST', `/proposals/${larger.pendingId}/resolve`, { decision: 'reject' });
  assert.deepEqual(await d.mac.call('daemon.mac_ask', { space: 'work', memoryMb: 8192 }), {
    state: 'declined',
  });
  assert.equal((await look()).ready, 4096);
});

test('page.closed: this version makes no guest, whatever was signed before', async (t) => {
  const { d, vm } = await lab(t);
  await allowed(d);
  vm.about = EMPTY;
  const { ok, checks } = await d.mac.call('daemon.mac_look', { space: 'work', op: 'create' });
  assert.deepEqual([ok, checks.filter((c) => !c.ok).map((c) => c.name)], [false, ['version']]);
  await assert.rejects(d.mac.call('daemon.mac_make', { space: 'work' }), refused('unsupported'));
  assert.equal(d.host.port('ownMac').state, 'not_configured');
  // Nothing was taken for it.
  (await d.host.port('bigPieces').take('reader', { memoryBytes: 1 }))();
  assert.deepEqual(vm.orders, []);
});

test('daemon.mac: the owner switches it off on the phone, and it goes', async (t) => {
  const x = await lab(t);
  await allowed(x.d);
  await awake(x);
  await set(x.d, 'mac:work:enabled', false);
  await until('it was told', () => x.vm.orders.includes('stop'));
  await until('it is off', () => x.d.host.port('ownMac').state === 'off');
  await assert.rejects(x.d.mac.call('daemon.mac_start', { space: 'work' }), refused('policy_blocked'));
  for (const [key, value] of [
    ['mac:work:enabled', 'yes'],
    ['mac:elsewhere:enabled', true],
    ['mac:licence_confirmed', { at: 1, text: ' ' }],
  ] as const)
    await assert.rejects(set(x.d, key, value), /invalid_argument/, key);
});

test('daemon.mac: when the daemon ends it ends the guest, and one that a crash has left is ended by the next', async (t) => {
  const x = await lab(t);
  await allowed(x.d);
  await awake(x);
  await x.d.stop();
  assert.deepEqual(x.vm.orders, ['start', 'stop']);

  const vm = new VmHost();
  vm.run = { attempt: 7, stage: 'ready' };
  const next = await wholeDaemon(t, [], { root: x.d.root, fixtures: vm.fixtures });
  await next.host.need('mac');
  await until('the old one was told', () => vm.orders.includes('stop'));
});

/** What the guest asks of the proxy, as `xinu-vm` hands it on: the status, and the connection that is left. */
async function asks(t: TestContext, { d, vm }: Lab, to: string): Promise<{ status: number; s: Socket }> {
  const { username, password } = vm.starts.at(-1)?.proxy ?? assert.fail('it was given no way out');
  const s = connect({ path: join(d.root, 'run', 'web.sock') });
  onEnd(t, () => void s.destroy());
  s.on('error', () => undefined);
  const login = Buffer.from(`${username}:${password}`).toString('base64');
  s.write(`CONNECT ${to}:443 HTTP/1.1\r\nHost: ${to}\r\nProxy-Authorization: Basic ${login}\r\n\r\n`);
  // One that is cut gets no answer.
  const first = await Promise.race([
    once(s, 'data').then(([b]) => String(b)),
    once(s, 'close').then(() => ''),
  ]);
  return { status: Number(first.split(' ')[1] ?? 0), s };
}

test('daemon.mac: as it ships, the guest gets out by the socket of the proxy alone, and a Pause ends that', async (t) => {
  const x = await lab(t, { hasWay: false });
  await allowed(x.d);
  await awake(x);
  const { status, s } = await asks(t, x, 'example.com');
  assert.equal(status, 200);
  assert.equal((await asks(t, x, 'localhost')).status, 403);
  const cut = once(s, 'close');
  await x.d.phone.change('POST', '/pause', {});
  await cut;
  await until('the door is shut', () => !existsSync(join(x.d.root, 'run', 'web.sock')));
  assert.doesNotMatch(x.d.lines.join(''), new RegExp(x.vm.starts[0]?.proxy.password ?? '-'));
});

test('machine.kept_places: no bank and no mail for the guest, from each of the four sources, and one line says so', async (t) => {
  const x = await lab(t, { hasWay: false });
  const { d } = x;
  await allowed(d);
  await d.thread();
  await awake(x);
  const own = ['www.example.com', 'shop.example.org', 'news.example.net'];
  for (const host of own) assert.equal((await asks(t, x, host)).status, 200, host);
  // The shipped list, with all names below one.
  assert.equal((await asks(t, x, 'accounts.google.com')).status, 403);
  const lines = (): number =>
    d.rows("SELECT 1 FROM cards WHERE json_extract(body, '$.code') = 'mac_kept_place'").length;
  assert.equal(lines(), 1);

  d.store.tx((tx) => {
    // A bank item of the vault, in another space than the guest's.
    tx.prepare(
      `INSERT INTO vault_items (id, space, kind, title, places, bots, hint, plain, version, choice, state, origin,
         created_at, updated_at)
       VALUES ('itm_bank', 'personal', 'bank', 'Bank', ?, '[]', '{}', '{}', 1, 'ask', 'in_force', 'owner', 1, 1)`,
    ).run([JSON.stringify([{ kind: 'site', origin: 'https://www.example.com' }])]);
    // A mail account that is connected.
    tx.prepare(
      `INSERT INTO accounts (id, space, kind, label, origin_url, state, paused, binding, generation, rev, config, created_at)
       VALUES (?, 'personal', 'mail', 'Mail', 'https://shop.example.org/mail', 'ok', 0, 1, 1, 1, '{}', 1)`,
    ).run([`acc_${'7'.repeat(26)}`]);
  });
  // And what the owner adds.
  assert.match(await set(d, 'mac:kept_places', ['news.example.net']), /never opens “?"?news\.example\.net/);
  for (const host of own) assert.equal((await asks(t, x, host)).status, 403, host);
  assert.equal((await asks(t, x, 'example.com')).status, 403, 'www is no other place');
  assert.equal((await asks(t, x, 'example.org')).status, 200, 'the name above one is another place');
  assert.equal(lines(), 1, 'it is said once');
  for (const value of ['news.example.net', ['no name'], ['com'], Array(201).fill('a.example')] as Json[])
    await assert.rejects(set(d, 'mac:kept_places', value), /invalid_argument/);

  // The browser on this host gets each of them.
  const chrome = await d.host.port('egressProxy').issue({ client: 'chrome' });
  const s = connect({ host: chrome.host, port: chrome.port });
  onEnd(t, () => void s.destroy());
  const login = Buffer.from(`${chrome.username}:${chrome.password}`).toString('base64');
  s.write(`CONNECT www.example.com:443 HTTP/1.1\r\nHost: x\r\nProxy-Authorization: Basic ${login}\r\n\r\n`);
  assert.match(String((await once(s, 'data'))[0]), /^HTTP\/1\.1 200/);
});

test('pace.held: a guest that does too much loses its way out, and one tap or a start at the Mac opens it again', async (t) => {
  const x = await lab(t, { hasWay: false });
  const { d } = x;
  await allowed(d);
  await d.thread();
  await awake(x);
  const held = (): Record<string, unknown>[] =>
    d.rows(
      "SELECT id, state, body FROM cards WHERE json_extract(body, '$.code') = 'own_mac_pace' ORDER BY id",
    );
  const tooMuch = async (): Promise<void> => {
    const open = await asks(t, x, 'www.example.com');
    assert.equal(open.status, 200);
    const cut = once(open.s, 'close');
    // Names that lead nowhere are tries too, and nobody outside is called for them.
    for (let i = 0; i <= MOST_HOSTS; i += 50)
      await Promise.all(Array.from({ length: 50 }, (_, n) => asks(t, x, `n${i + n}.nowhere.test`)));
    await cut;
  };
  await tooMuch();
  assert.equal((await asks(t, x, 'www.example.com')).status, 403);
  assert.equal(held().length, 1, 'it is said once');
  const kept = (): unknown => d.rows("SELECT value FROM meta WHERE key = 'own_mac_way_held'")[0]?.['value'];
  assert.equal(kept(), '1', 'a restart lets nothing go on');
  assert.match(String(held()[0]?.['body']), /called more than 600 different sites in one minute/);
  assert.match(JSON.stringify(await row(d)), /"degraded".*its way out is closed until you let it go on/);

  await d.phone.change('POST', `/cards/${String(held()[0]?.['id'])}/answer`, { answer: { action: 'go_on' } });
  assert.equal((await asks(t, x, 'www.example.com')).status, 200);
  assert.equal(held()[0]?.['state'], 'resolved');
  assert.equal(kept(), '0');
  assert.equal((await row(d))?.['state'], 'ok');

  await tooMuch();
  assert.deepEqual(
    held().map((c) => c['state']),
    ['resolved', 'open'],
  );
  await d.mac.call('daemon.mac_start', { space: 'work' });
  assert.equal((await asks(t, x, 'www.example.com')).status, 200);
  assert.ok(held().every((c) => c['state'] === 'resolved'));
});

test('home.discovery: polling alone starts, cancels and restarts one timer', async (t) => {
  const { mock } = t.mock.method(FakeProxy.prototype, 'knowsHome');
  const { d, vm } = await lab(t, { hasWay: true, about: EMPTY });
  await until('no guest at startup', () => d.host.port('ownMac').facts?.guestSpace === null);
  const guest = { guestSpace: 'work', guestOs: '27.0' } as const;
  const poll = async (about: VmHost['about']): Promise<void> => {
    vm.about = about;
    // A create check never asks about the way out itself.
    await d.mac.call('daemon.mac_look', { space: 'work', op: 'create' });
  };
  await poll(guest);
  assert.equal(mock.callCount(), 1);
  await d.waited(LOOKED_EVERY_MS / 2);
  await poll(guest);
  await d.waited(LOOKED_EVERY_MS / 2);
  assert.equal(mock.callCount(), 2, 'a poll does not postpone the next check');
  await poll(EMPTY);
  await d.waited(LOOKED_EVERY_MS);
  assert.equal(mock.callCount(), 2);
  await poll(guest);
  await d.waited(LOOKED_EVERY_MS);
  assert.equal(mock.callCount(), 4);
  await poll({ ...EMPTY, place: 'closed' });
  await d.waited(LOOKED_EVERY_MS);
  assert.equal(mock.callCount(), 4);
  assert.deepEqual(vm.orders, []);
});

test('home.discovery: closed and empty volumes stay quiet, and only an existing guest renews discovery', async (t) => {
  const { mock } = t.mock.method(FakeProxy.prototype, 'knowsHome');
  const { d, vm } = await lab(t, { hasWay: true, about: { ...EMPTY, place: 'closed' } });
  await until('the volume is closed', () => d.host.port('ownMac').facts?.place === 'closed');
  const changed = async (about: VmHost['about']): Promise<void> => {
    vm.about = about;
    await d.mac.call('daemon.mac_changed', {});
  };
  const throughTwoChecks = async (before: number, recurring: boolean): Promise<void> => {
    assert.equal(mock.callCount(), before);
    for (const n of [1, 2]) {
      await d.waited(LOOKED_EVERY_MS);
      assert.equal(mock.callCount(), before + (recurring ? n : 0));
    }
  };
  await allowed(d);
  await throughTwoChecks(0, false);
  await changed(EMPTY);
  await throughTwoChecks(0, false);
  const guest = { guestSpace: 'work', guestOs: '27.0' } as const;
  await changed(guest);
  await changed(guest);
  await throughTwoChecks(1, true);
  await changed(EMPTY);
  await throughTwoChecks(3, false);
  await assert.rejects(d.mac.call('daemon.mac_make', { space: 'work' }), refused('unsupported'));
  await changed(guest);
  await throughTwoChecks(4, true);
  await changed({ ...EMPTY, place: 'closed' });
  await changed(EMPTY);
  await throughTwoChecks(6, false);
  assert.deepEqual(vm.orders, []);
});

for (const by of ['notification', 'poll']) {
  test(`home.discovery: a late startup reply cannot undo deletion seen by ${by}`, async (t) => {
    const entered = Promise.withResolvers<void>();
    const late = Promise.withResolvers<ReturnType<typeof readyFacts>>();
    t.mock.method(
      HostMac.prototype,
      'facts',
      () => {
        entered.resolve();
        return late.promise;
      },
      { times: 1 },
    );
    const { mock } = t.mock.method(FakeProxy.prototype, 'knowsHome');
    const { d } = await lab(t, { hasWay: true, about: EMPTY });
    await entered.promise;
    if (by === 'notification') await d.mac.call('daemon.mac_changed', {});
    else await d.mac.call('daemon.mac_look', { space: 'work', op: 'start' });
    late.resolve(readyFacts({ isMakingOpen: false }));
    for (const n of [1, 2]) {
      await d.waited(LOOKED_EVERY_MS);
      assert.equal(mock.callCount(), 0, String(n));
      assert.equal(d.host.port('ownMac').state, 'not_configured');
    }
  });
}

test('home.discovery: a successful poll cancels the startup retry', async (t) => {
  const first = Promise.withResolvers<void>();
  t.mock.method(
    HostMac.prototype,
    'facts',
    () => {
      first.resolve();
      return Promise.reject(new Error('startup failed'));
    },
    { times: 1 },
  );
  const { d, vm } = await lab(t, { hasWay: true, about: EMPTY });
  await first.promise;
  const life = d.host.port('ownMac');
  await life.look('work');
  vm.about = { guestSpace: 'work' };
  const { mock } = t.mock.method(life, 'look');
  await d.waited(60_000);
  assert.equal(mock.callCount(), 0);
  assert.equal(life.facts?.guestSpace, null);
});

test('home.discovery: a poll carries a pending guest change once and deletion cancels readiness', async (t) => {
  const { d, vm } = await lab(t);
  await until('the guest is known', () => d.host.port('ownMac').facts?.guestSpace === 'work');
  await allowed(d);
  await set(d, 'mac:work:always_ready', { memoryMb: 4096, quietHour: 4 });
  await until('the guest starts', () => vm.run !== null);
  await d.mac.call('daemon.mac_stop', { force: true });
  await until('the guest stops', () => d.host.port('ownMac').state === 'off');

  const entered = Promise.withResolvers<void>();
  const late = Promise.withResolvers<ReturnType<typeof readyFacts>>();
  t.mock.method(
    HostMac.prototype,
    'facts',
    () => {
      entered.resolve();
      return late.promise;
    },
    { times: 1 },
  );
  const { mock } = t.mock.method(MacReady.prototype, 'goOn');
  const changed = d.mac.call('daemon.mac_changed', {});
  await entered.promise;
  const poll = () => d.host.port('ownMac').look('work');
  await poll();
  assert.equal(mock.callCount(), 1);
  await until('the poll resumes the guest', () => vm.starts.length === 2);
  late.resolve(readyFacts({ guestSpace: null }));
  await changed;
  assert.equal(mock.callCount(), 1);
  assert.equal(d.host.port('ownMac').facts?.guestSpace, 'work');

  vm.about = EMPTY;
  await poll();
  vm.run = null;
  await until('the guest is gone', () => d.host.port('ownMac').attempt === null);
  const starts = t.mock.method(d.host.port('ownMac'), 'start');
  await d.waited(2 * 60_000);
  assert.equal(starts.mock.callCount(), 0, 'no minute timer tries to start a deleted guest');
  assert.equal(mock.callCount(), 1);
});

test('home.unknown: Health says it in one line, and after a day no guest starts', async (t) => {
  const x = await lab(t);
  const { d, vm, proxy } = x;
  await allowed(d);
  proxy.isHomeKnown = false;
  await awake(x);
  assert.match(JSON.stringify(await row(d)), /"degraded".*which address your home has on the internet/);
  await d.mac.call('daemon.mac_stop', { force: false });
  await until('it is off', () => d.host.port('ownMac').state === 'off');
  d.later(25 * 60 * 60_000);
  freeMemory(d, 30 * GIB);
  await assert.rejects(d.mac.call('daemon.mac_start', { space: 'work' }), refused('tool_failed'));
  const { checks } = await d.mac.call('daemon.mac_look', { space: 'work', op: 'start' });
  assert.deepEqual(
    checks.filter((c) => !c.ok).map((c) => c.name),
    ['home'],
  );
  assert.equal(vm.starts.length, 1);
  proxy.isHomeKnown = true;
  await d.mac.call('daemon.mac_start', { space: 'work' });
  assert.equal(vm.starts.length, 2);
});

test('daemon.mac: while there is no way to the web, no guest starts and none is made', async (t) => {
  const { d, vm, proxy } = await lab(t, MAKES);
  proxy.isUp = false;
  await allowed(d);
  await assert.rejects(d.mac.call('daemon.mac_start', { space: 'work' }), refused('tool_failed'));
  vm.about = EMPTY;
  await assert.rejects(d.mac.call('daemon.mac_make', { space: 'work' }), refused('tool_failed'));
  assert.deepEqual(vm.orders, []);
});

test('daemon.mac: one signature keeps it ready: it starts, rests, wakes, takes the other size and comes back with the bot', async (t) => {
  const x = await lab(t);
  const { d, vm } = x;
  await allowed(d);
  await assert.rejects(set(d, 'mac:work:always_ready', { memoryMb: 6144, quietHour: 4 }), /invalid_argument/);
  await assert.rejects(
    set(d, 'mac:work:always_ready', { memoryMb: 4096, quietHour: 24 }),
    /invalid_argument/,
  );
  assert.match(
    await set(d, 'mac:work:always_ready', { memoryMb: 4096, quietHour: 4 }),
    /always ready with 4 GB\. It holds 4\.5 GB of this Mac's memory all the time/,
  );
  const state = (): string => d.host.port('ownMac').state;
  /** The guest that starts now gets to its desktop. */
  const comes = async (n: number): Promise<void> => {
    await until('it starts by itself', () => vm.starts.length === n && vm.run !== null);
    if (vm.run !== null) vm.run.stage = 'ready';
    await until('it is awake', () => state() === 'awake');
  };
  await comes(1);
  assert.deepEqual(vm.starts[0]?.size, { memoryMb: 4096, cpus: 2, diskBytes: 50 * GIB });
  // It is not the one heavy job of this host.
  (await d.host.port('bigPieces').take('reader', { memoryBytes: 1 }))();

  await d.waited(REST_MS);
  await until('it rests', () => state() === 'resting');
  assert.deepEqual([...x.proxy.open], []);
  assert.match(JSON.stringify((await row(d))?.['detail']), /It rests/);
  await d.mac.call('daemon.mac_start', { space: 'work' });
  await until('it is awake again', () => state() === 'awake');
  assert.equal(vm.wakes[0]?.proxy?.password, 'made for a test');

  await d.phone.change('POST', '/pause', {});
  await until('it stands still', () => vm.orders.at(-1) === 'rest');
  assert.deepEqual([...x.proxy.open], []);
  await d.phone.change('POST', '/resume', {
    authority: d.phone.own({ kind: 'resume' }) as unknown as JsonObject,
  });

  await set(d, 'mac:work:always_ready', { memoryMb: 8192, quietHour: 4 });
  await comes(2);
  assert.deepEqual(vm.starts[1]?.size, { memoryMb: 8192, cpus: 4, diskBytes: 50 * GIB });
  assert.deepEqual(vm.orders, ['start', 'rest', 'wake', 'rest', 'stop', 'start']);
  assert.deepEqual((await row(d))?.['state'], 'ok');
  await answers(d);

  await d.stop();
  const next = await lab(t, { hasWay: true, root: d.root });
  await until('it comes back with the bot', () => next.vm.starts.length === 1);
  assert.equal(next.vm.starts[0]?.size.memoryMb, 8192);
});

test('ready.short_inside: Health says it, and on the third short day of a week the owner gets one sentence', async (t) => {
  const { d, vm } = await lab(t);
  await d.thread();
  await allowed(d);
  await set(d, 'mac:work:always_ready', { memoryMb: 4096, quietHour: 4 });
  const short = { level: 'critical' as const, swapBytes: 3 * GIB, diskFreeBytes: 20e9 };
  const notices = (): Record<string, unknown>[] =>
    d.rows("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'own_mac_small'");
  await until('it starts', () => vm.run !== null);
  for (let day = 0; day < 3; day++) {
    assert.equal(notices().length, 0, `day ${day}`);
    if (vm.run !== null) vm.run = { attempt: vm.run.attempt, stage: 'ready', inside: short };
    const known = (): number => {
      const kept = d.rows("SELECT value FROM meta WHERE key = 'own_mac_short_days'")[0]?.['value'];
      return typeof kept === 'string' ? (JSON.parse(kept) as number[]).length : 0;
    };
    await until('it is short', () => known() === day + 1);
    if (day === 0) assert.match(JSON.stringify(await row(d)), /short of memory/);
    if (vm.run !== null) vm.run.inside = { ...short, level: 'normal', swapBytes: 0 };
    await d.waited(11_000);
    assert.equal((await row(d))?.['state'], 'ok', 'it is over');
    d.later(24 * 60 * 60_000);
  }
  assert.match(String(notices()[0]?.['body']), /needs more memory .*Choose 8 GB for it in Xinu Host/);
});

test('daemon.mac: without the module, and with a Xinu Host that runs no guest, everything else works', async (t) => {
  const without = await wholeDaemon(t, () => says('Here I am.'), { without: ['mac'] });
  await assert.rejects(without.mac.call('daemon.mac_start', { space: 'work' }), refused('unsupported'));
  await answers(without);
  const older = await wholeDaemon(t, () => says('Here I am.'));
  assert.equal(await older.host.need('mac'), 'ready');
  await assert.rejects(older.mac.call('daemon.mac_start', { space: 'work' }), refused('unsupported'));
  assert.deepEqual(await row(older), { component: 'mac', state: 'ready' });
  await answers(older);
});

test('own_mac.volume: while its volume is closed nothing is started or made, and everything else works', async (t) => {
  const { d, vm } = await lab(t, MAKES);
  vm.about = { ...EMPTY, place: 'closed' };
  await d.mac.call('daemon.mac_changed', {});
  // The setup made it, and nobody wants a Mac for the bot.
  assert.deepEqual(await row(d), { component: 'mac', state: 'ready' });
  await allowed(d);
  for (const place of ['closed', 'not_made'] as const) {
    vm.about = { ...EMPTY, place };
    for (const method of ['daemon.mac_make', 'daemon.mac_start'] as const)
      await assert.rejects(d.mac.call(method, { space: 'work' }), (e: unknown) => {
        const { code } = e as { code: string };
        // Nobody can see a guest there, so a start says that there is none.
        return code === (method === 'daemon.mac_make' ? 'unsupported' : 'not_found');
      });
    const { checks } = await d.mac.call('daemon.mac_look', { space: 'work', op: 'create' });
    assert.deepEqual(
      checks.filter((c) => !c.ok).map((c) => c.name),
      ['volume'],
    );
  }
  assert.deepEqual(vm.orders, []);
  (await d.host.port('bigPieces').take('reader', { memoryBytes: 1 }))();
  vm.about = { ...EMPTY, place: 'closed' };
  await d.mac.call('daemon.mac_changed', {});
  assert.deepEqual([(await row(d))?.['state']], ['degraded']);
  await answers(d);
});

test('health.mac: its size, what it holds, its copies, its macOS, and why it was not there', async (t) => {
  const x = await lab(t);
  const { d, vm } = x;
  vm.about = {
    ...{ guestSpace: 'work', guestOs: '26.4', copies: ['setup', 'before_run'] },
    ...{ liveHeld: 31.24e9, volume: { used: 33e9, free: 31e9 } },
  };
  await allowed(d);
  await d.mac.call('daemon.mac_changed', {});
  await awake(x);
  const line = async (): Promise<string> => {
    const seen = await row(d);
    return `${seen?.['state'] as string}: ${seen?.['detail'] as string}`;
  };
  assert.equal(
    await line(),
    'ok: It is on. It has 4 GB of memory. Its volume uses 33.0 GB, including 31.2 GB of live files, with a copy of how it was after the setup and ' +
      'from before the last run. Its macOS is 26.4, older than the 27.0 of this Mac.',
  );
  /** So many days ago it was seen first that the macOS inside is older. */
  const seen = (days: number): void =>
    d.store.tx(
      (tx) =>
        void tx
          .prepare("UPDATE meta SET value = json_set(value, '$.since', ?) WHERE key = 'own_mac_os_behind'")
          .run([d.host.clock.now() - days * 24 * 60 * 60_000 - 1000]),
    );
  seen(59);
  assert.match(await line(), /^ok: .* of this Mac for 59 days\.$/);
  seen(60);
  await d.mac.call('daemon.mac_changed', {});
  assert.match(await line(), /^degraded: Its macOS is 60 days behind .* Nothing updates it, so make it anew/);

  // It crashes.
  vm.run = null;
  await d.waited(11_000);
  await until('it has ended', () => d.host.port('ownMac').state === 'off');
  vm.about = { ...vm.about, guestOs: '27.0', copies: [] };
  await d.mac.call('daemon.mac_changed', {});
  assert.equal(
    await line(),
    'degraded: Why it was not there last time: it ended by itself. Its volume uses 33.0 GB, including 31.2 GB of live files, without a copy to go ' +
      'back to. Its macOS is 27.0.',
  );
  await awake(x);
  assert.match(await line(), /^ok: It is on\. /);
});

test('purge.names_the_mac: the card says that the guest was not searched, and the purge ends with its volume closed', async (t) => {
  const { d, vm } = await lab(t);
  await answers(d);
  const [message] = d.rows("SELECT id FROM messages WHERE role = 'owner' LIMIT 1");
  const refs = [String(message?.['id'])];
  const card = async (): Promise<Json[]> => {
    const said = await d.phone.call('GET', `/memory/search?places=1&refs=${refs[0] ?? ''}`);
    assert.ok(!(said['clearOnly'] as Json[]).includes('vm/'), 'no purge clears it');
    return said['notSearched'] as Json[];
  };
  await until('it was looked at', () => d.host.port('ownMac').facts !== null);
  assert.ok((await card()).includes('own_mac'));
  // The owner has deleted it at the Mac.
  vm.about = EMPTY;
  await d.mac.call('daemon.mac_changed', {});
  assert.ok(!(await card()).includes('own_mac'));
  // A volume that is closed may hide one.
  vm.about = { ...EMPTY, place: 'closed' };
  await d.mac.call('daemon.mac_changed', {});
  assert.ok((await card()).includes('own_mac'));

  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length === 1);
  assert.deepEqual(vm.orders, []);
});

test('own_mac.failures: three starts in a row that failed are one notice, also with a restart between them', async (t) => {
  const first = await lab(t);
  await allowed(first.d);
  /** It ends before there was a desktop. */
  const fails = async ({ d, vm }: Lab): Promise<void> => {
    await d.mac.call('daemon.mac_start', { space: 'work' });
    vm.run = null;
    await until('it has ended', () => ['off', 'failed'].includes(d.host.port('ownMac').state));
  };
  await fails(first);
  await fails(first);
  await first.d.stop();
  const second = await lab(t, { hasWay: true, root: first.d.root });
  const { d: next } = second;
  await next.thread();
  await fails(second);
  assert.equal(next.host.port('ownMac').state, 'failed');
  const notices = (): number =>
    next.rows("SELECT 1 FROM cards WHERE json_extract(body, '$.code') = 'own_mac_broken'").length;
  assert.equal(notices(), 1);
  const health = await row(next);
  const detail = health?.['detail'];
  assert.ok(typeof detail === 'string');
  assert.match(detail, /Choose Set Back/);
  assert.equal(health?.['state'], 'degraded');
  await assert.rejects(next.mac.call('daemon.mac_start', { space: 'work' }), refused('tool_failed'));
  assert.equal(notices(), 1);
  // The owner has set it back at the Mac.
  await next.mac.call('daemon.mac_changed', {});
  await next.mac.call('daemon.mac_start', { space: 'work' });
});
