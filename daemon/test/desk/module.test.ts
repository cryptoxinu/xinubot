import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HelperParams, HelperResults, Json, JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { macModule } from '../../src/desk/module.ts';
import { MOST_MEMORY_BYTES } from '../../src/desk/size.ts';
import type { FixtureMap } from '../support/fake-helper.ts';
import { FakeProxy } from '../support/fake-mac.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const GIB = 1024 ** 3;
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const SENTENCE = 'You run one copy of macOS on a Mac that you own.';

/** Xinu Host with `xinu-vm`, as far as its answers go. */
class VmHost {
  readonly orders: string[] = [];
  starts: HelperParams['vm.start'][] = [];
  run: { attempt: number; stage: HelperResults['vm.status']['stage'] } | null = null;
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
    'vm.status': () => (this.run === null ? { stage: 'off' } : { ...this.run, volumeFree: 30e9 }),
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
/** The daemon with every module that ships. `proxy`: a way to the web for the guest, which waits for L17. */
async function lab(t: TestContext, o: { hasWay: boolean; root?: string } = { hasWay: true }): Promise<Lab> {
  const vm = new VmHost();
  const proxy = new FakeProxy();
  const d = await wholeDaemon(t, () => says('Here I am.'), {
    fixtures: vm.fixtures,
    ...(o.root === undefined ? {} : { root: o.root }),
    ...(o.hasWay ? { swap: (m) => (m.name === 'mac' ? macModule({ proxy }) : m) } : {}),
  });
  await d.host.need('mac');
  freeMemory(d, 30 * GIB);
  d.mac.freeOutside = 200e9;
  return { d, vm, proxy };
}

/** The owner changes a setting on the phone, reads it and signs. */
async function set(d: WholeDaemon, key: string, value: Json): Promise<string> {
  const asked = await d.phone.change('POST', '/policy/pending', {
    items: [{ kind: 'thing_setting', key, value }],
  });
  const { pendingId, diffDigest, policyVersion, diff } = asked;
  const by = d.phone.approve ?? assert.fail('this phone cannot approve');
  const body = canonicalJson({
    ...{ v: 1, kind: 'policy', pendingId, diffDigest, policyVersion },
    ...{ expiresAt: d.host.clock.now() + 60_000, deviceId: d.phone.id, nonce: d.phone.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
  } as JsonObject);
  await d.phone.change('POST', '/policy/confirm', {
    authority: { body, keyId: by.keyId, signature: by.sign(body) },
  });
  return diff as string;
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

test('daemon.mac: as it ships, no guest gets a way out before the proxy knows it, so none starts and none is made', async (t) => {
  const { d, vm } = await lab(t, { hasWay: false });
  await allowed(d);
  await assert.rejects(d.mac.call('daemon.mac_start', { space: 'work' }), refused('tool_failed'));
  vm.about = EMPTY;
  await assert.rejects(d.mac.call('daemon.mac_make', { space: 'work' }), refused('tool_failed'));
  assert.deepEqual(vm.orders, []);
  await answers(d);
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
  const { d, vm } = await lab(t);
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
  assert.equal((await row(next))?.['state'], 'degraded');
  await assert.rejects(next.mac.call('daemon.mac_start', { space: 'work' }), refused('tool_failed'));
  assert.equal(notices(), 1);
  // The owner has set it back at the Mac.
  await next.mac.call('daemon.mac_changed', {});
  await next.mac.call('daemon.mac_start', { space: 'work' });
});
