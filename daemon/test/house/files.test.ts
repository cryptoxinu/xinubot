import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Paired } from '@xinu/proto/house';
import { systemClock } from '../../src/clock.ts';
import { KeptFile } from '../../src/house/local/kept.ts';
import { KEYS_MOST, MatterStorage } from '../../src/house/local/matter/storage.ts';
import { tempRoot } from '../support/temp-store.ts';
import { fakeHouse, prt } from './support/fake-house.ts';
import { FABRIC_SECRET } from '../../src/house/ports.ts';
import { runningHouse, secrets } from './support/program.ts';

const partOf = (p: Paired | undefined) => p?.devices[0]?.parts[0]?.id ?? prt(0);

test('house.files: a file that is cut off is taken from the copy before it, and is whole again after', (t) => {
  const dir = tempRoot(t);
  const file = (): KeptFile => new KeptFile(dir, 'x.json');
  const read = () => file().read((text) => JSON.parse(text) as number);
  assert.deepEqual(read(), { value: null, found: 'whole' }, 'never there');
  const one = file();
  one.write('1');
  one.write('2');
  assert.deepEqual(read(), { value: 2, found: 'whole' });
  truncateSync(join(dir, 'x.json'));
  assert.deepEqual(read(), { value: 1, found: 'copy' });
  // What is written next does not put the damaged one where the good copy is.
  const two = file();
  two.read((text) => JSON.parse(text) as number);
  two.write('3');
  truncateSync(join(dir, 'x.json'));
  assert.deepEqual(read(), { value: 1, found: 'copy' });
  truncateSync(join(dir, 'x.json.last'));
  assert.deepEqual(read(), { value: null, found: 'gone' });
  two.remove();
  assert.deepEqual([read(), readdirSync(dir)], [{ value: null, found: 'whole' }, []]);
});

test('house.files: emptied files stop neither the program nor its devices while there is a copy', async (t) => {
  const r = await runningHouse(t);
  const [a, b] = [await r.house.lamp('One'), await r.house.lamp('Two')];
  const one = partOf(await r.ask('pair', { proof: { code: a.code } }));
  await r.ask('pair', { proof: { code: b.code } });
  await r.restart(() => {
    for (const name of ['things.json', 'matter.json']) truncateSync(join(r.dir, name));
  });
  const { paired, damaged } = await r.ask('describe', {});
  assert.equal(damaged, 'copy');
  assert.ok(paired.some((p) => p.devices.some((d) => d.parts.some((x) => x.id === one))));
  const act = { part: one, ability: 'power', value: 'on', deadlineMs: 5_000 } as const;
  assert.equal((await r.ask('act', act)).result, 'confirmed');
  await r.restart();
  assert.equal((await r.ask('describe', {})).damaged, undefined, 'it is said once');
});

test('house.files: with nothing left it starts all the same, says so, and a device can be added again', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  const before = partOf(await r.ask('pair', { proof: { code: lamp.code } }));
  await r.restart(() => {
    for (const name of readdirSync(r.dir)) writeFileSync(join(r.dir, name), '{"cut');
  });
  const { paired, damaged } = await r.ask('describe', {});
  assert.deepEqual([paired, damaged], [[], 'gone']);
  assert.doesNotMatch(r.log.said.join('\n'), /house\.driver_failed/);
  // What cannot be read is not nothing. Neither the start nor an adding that comes to nothing takes the key.
  const key = r.secrets.held.get(FABRIC_SECRET);
  assert.ok(key !== undefined && key.byteLength > 0);
  const other = await r.house.lamp('Other');
  await assert.rejects(r.ask('pair', { proof: { code: other.codeWith(lamp) } }));
  await r.restart();
  assert.deepEqual(r.secrets.held.get(FABRIC_SECRET), key);
  assert.equal(existsSync(join(r.dir, 'matter.json.lost')), true);
  assert.equal((await r.ask('describe', {})).damaged, undefined, 'it is said once');
  const added = await r.ask('pair', { proof: { code: other.code } });
  assert.notEqual(partOf(added), before);
  assert.match(readFileSync(join(r.dir, 'things.json'), 'utf8'), /prt_/);
  // The new key has its place, and the old one is kept beside it until the owner removes the last device.
  assert.notDeepEqual(r.secrets.held.get(FABRIC_SECRET), key);
  assert.deepEqual(r.secrets.held.get('house.link.lost'), key);
  await r.ask('unpair', { ref: added.devices[0]?.id ?? '', last: true });
  await r.restart();
  assert.deepEqual(
    [...r.secrets.held.values()].map((v) => v.byteLength),
    [0, 0],
  );
  assert.deepEqual(readdirSync(r.dir), []);
});

test('house.files: a start of Matter that fails, and an adding that fails after it, take nothing of what is there', async (t) => {
  let isBroken = false;
  const r = await runningHouse(t, {
    dialer: (d) => ({
      ...d,
      udp: (to, o) => (isBroken && to === 'home' ? Promise.reject(new Error('no socket')) : d.udp(to, o)),
    }),
  });
  const lamp = await r.house.lamp('Lamp');
  const one = await r.ask('pair', { proof: { code: lamp.code } });
  const other = await r.house.lamp('Other');
  let before: unknown[] = [];
  const kept = (): unknown[] => [
    r.secrets.held.get(FABRIC_SECRET),
    ...['matter.json', 'things.json'].map((name) => readFileSync(join(r.dir, name), 'utf8')),
  ];
  await r.restart(() => {
    before = kept();
    isBroken = true;
  });
  assert.match(r.log.said.join('\n'), /house\.driver_failed/);
  assert.deepEqual((await r.ask('describe', {})).paired, []);
  await assert.rejects(r.ask('pair', { proof: { code: other.code } }));
  assert.deepEqual(kept(), before);
  // A removal that cannot be done says so, and the device stays his.
  await assert.rejects(r.ask('unpair', { ref: one.devices[0]?.id ?? '' }));
  assert.deepEqual(kept(), before);
  // The next start of it brings all back, also the one that an adding needs, whatever becomes of that.
  isBroken = false;
  await assert.rejects(r.ask('pair', { proof: { code: other.codeWith(lamp) } }));
  const act = { part: partOf(one), ability: 'power', value: 'on', deadlineMs: 5_000 } as const;
  await r.event('reach', (e) => e.reach.state === 'ok');
  assert.equal((await r.ask('act', act)).result, 'confirmed');
  assert.equal(lamp.controllers, 1);
});

test('house.files: with the last device that the owner removes the key goes too, also when it could not be read', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  const paired = await r.ask('pair', { proof: { code: lamp.code } });
  await r.restart(() => {
    for (const name of readdirSync(r.dir)) writeFileSync(join(r.dir, name), '{"cut');
  });
  const ref = paired.devices[0]?.id ?? '';
  // Of one that is not the last nothing is known here, and nothing goes with it.
  await assert.rejects(r.ask('unpair', { ref }), (e) => (e as { why?: string }).why === 'not_known');
  assert.notEqual(r.secrets.held.get(FABRIC_SECRET)?.byteLength, 0);
  assert.deepEqual(await r.ask('unpair', { ref, last: true }), { answered: false });
  assert.equal(r.secrets.held.get(FABRIC_SECRET)?.byteLength, 0);
  assert.deepEqual(readdirSync(r.dir), []);
});

test('house.files: the owner is told of a damaged file in words, once, and not of an empty house', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Lamp', kind: 'light', told: { power: 'on' } }),
  });
  h.store.tx((x) =>
    x
      .prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
         VALUES (?, 'main', 'personal', 'A thread', 1, '{"private":false,"untrusted":false,"spaces":[]}', '[]', 1)`,
      )
      .run([`thr_${'0'.repeat(25)}1`]),
  );
  const lines = () =>
    h.store
      .readTx((r) => r.prepare('SELECT body FROM cards').all([]))
      .map((c) => (JSON.parse(String(c['body'])) as { line: string }).line);
  h.driver.damaged = 'gone';
  h.host.dies();
  await h.clock.advance(2_000);
  assert.deepEqual(lines(), [
    'A file of the house was damaged. What you added before can no longer be reached from here: remove it and add it again.',
  ]);
  h.driver.damaged = undefined;
  h.host.dies();
  await h.clock.advance(2_000);
  assert.equal(lines().length, 1);
});

test('house.lifecycle.damaged: the same damage is reported once per program start', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) => d.has(1, { name: 'Lamp', kind: 'light', told: { power: 'on' } }),
  });
  h.hasThread();
  h.driver.damaged = 'copy';
  await h.house.keeper.again();
  const first = h.said();
  assert.equal(first.length, 1);
  await h.house.keeper.again();
  assert.deepEqual(h.said(), first);
  h.host.dies();
  await h.clock.advance(2_000);
  assert.deepEqual(h.said(), [...first, ...first]);
});

/** What the helper holds of our keys, by its places: `<namespace> <context>`. */
function keysIn(held: Uint8Array | undefined): Map<string, number> {
  const all = JSON.parse(Buffer.from(held ?? []).toString()) as Record<string, Record<string, object>>;
  return new Map(
    Object.entries(all).flatMap(([space, contexts]) =>
      Object.entries(contexts).map(([context, x]) => [`${space} ${context}`, JSON.stringify(x).length]),
    ),
  );
}

test('house.files: the keys of 80 and of 200 devices fit into one item of the Keychain', async (t) => {
  const r = await runningHouse(t);
  const sizes: number[] = [];
  for (const name of ['One', 'Two', 'Three']) {
    const lamp = await r.house.lamp(name);
    await r.ask('pair', { proof: { code: lamp.code } });
    await r.restart();
    // It has spoken again after the start, so all that a conversation leaves behind is there.
    await r.event('reach', (e) => e.reach.state === 'ok');
    await r.restart();
    sizes.push(r.secrets.held.get(FABRIC_SECRET)?.byteLength ?? 0);
  }
  const [one = 0, , three = 0] = sizes;
  const each = Math.max(0, (three - one) / 2);
  const [eighty, many] = [one + 79 * each, one + 199 * each];
  t.diagnostic(`the secret with 1, 2 and 3 devices: ${sizes.join(', ')} bytes, so ${each} for each`);
  t.diagnostic(`with 80 devices: ${eighty} bytes, with 200: ${many} of ${KEYS_MOST}`);
  const places = keysIn(r.secrets.held.get(FABRIC_SECRET));
  for (const [place, size] of places) t.diagnostic(`${place}: ${size}`);
  assert.ok(one > 0 && many < KEYS_MOST / 2, `${many} bytes for 200`);
  assert.deepEqual(
    [...places.keys()].filter((p) => p.includes('resumption')),
    [],
  );
});

test('house.files: what an older build kept of each conversation goes at the first start, and trips nothing', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  const part = partOf(await r.ask('pair', { proof: { code: lamp.code } }));
  let before: Map<string, number> = new Map();
  await r.restart(() => {
    const held = r.secrets.held.get(FABRIC_SECRET);
    before = keysIn(held);
    const all = JSON.parse(Buffer.from(held ?? []).toString()) as Record<string, Record<string, object>>;
    const name = Object.keys(all).find((space) => 'sessions' in (all[space] ?? {})) ?? 'controller';
    const old = all[name] ?? {};
    // One place for each device, as it was last, and the one list of the builds before that. Neither can be read.
    old['sessions.resumption'] = { '1:1': { version: 1, sharedSecret: 'cut' }, '1:2': 'nothing' };
    old['sessions'] = { ...old['sessions'], resumptionRecords: ['nothing'] };
    all[name] = old;
    r.secrets.held.set(FABRIC_SECRET, Buffer.from(JSON.stringify(all)));
  });
  assert.doesNotMatch(r.log.said.join('\n'), /house\.driver_failed/);
  const after = keysIn(r.secrets.held.get(FABRIC_SECRET));
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), 'gone when it has started');
  assert.doesNotMatch(Buffer.from(r.secrets.held.get(FABRIC_SECRET) ?? []).toString(), /resumption/);
  await r.event('reach', (e) => e.reach.state === 'ok');
  const act = { part, ability: 'power', value: 'on', deadlineMs: 5_000 } as const;
  assert.equal((await r.ask('act', act)).result, 'confirmed');
});

test('house.files: with no room left for more keys an adding is refused before the device hears of it', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  const part = partOf(await r.ask('pair', { proof: { code: lamp.code } }));
  await r.restart(() => {
    const all = JSON.parse(Buffer.from(r.secrets.held.get(FABRIC_SECRET) ?? []).toString()) as Record<
      string,
      object
    >;
    all['later'] = { 'a.context': { of: 'x'.repeat(KEYS_MOST - 8_000) } };
    r.secrets.held.set(FABRIC_SECRET, Buffer.from(JSON.stringify(all)));
  });
  const kept = r.secrets.held.get(FABRIC_SECRET);
  const other = await r.house.lamp('Other');
  await assert.rejects(
    r.ask('pair', { proof: { code: other.code } }),
    (e) => (e as { why?: string }).why === 'full',
  );
  assert.equal(other.controllers, 0);
  assert.deepEqual(r.secrets.held.get(FABRIC_SECRET), kept);
  await r.event('reach', (e) => e.reach.state === 'ok');
  const act = { part, ability: 'power', value: 'on', deadlineMs: 5_000 } as const;
  assert.equal((await r.ask('act', act)).result, 'confirmed');
});

test('house.files: a value too large for the Keychain is not sent there, and what lies there stays', async (t) => {
  const held = secrets();
  const o = { dir: tempRoot(t), secrets: held, clock: systemClock };
  const storage = await MatterStorage.open(o);
  storage.space('controller').set(['fabrics'], 'one', 'a key');
  await storage.keep();
  const kept = held.held.get(FABRIC_SECRET);
  storage.space('controller').set(['fabrics'], 'two', 'x'.repeat(KEYS_MOST));
  await assert.rejects(storage.flush(), (e) => (e as { fault?: { why?: string } }).fault?.why === 'full');
  assert.deepEqual(held.held.get(FABRIC_SECRET), kept);
  await storage.drop();
});

test('house.files: what an older build kept of each conversation goes also when nobody knows the devices any more', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  await r.ask('pair', { proof: { code: lamp.code } });
  const spoiled = (): string =>
    ['house.fabric', 'house.link.lost']
      .map((n) => Buffer.from(r.secrets.held.get(n) ?? []).toString())
      .join();
  await r.restart(() => {
    const all = JSON.parse(Buffer.from(r.secrets.held.get(FABRIC_SECRET) ?? []).toString()) as Record<
      string,
      Record<string, object>
    >;
    const name = Object.keys(all).find((space) => 'sessions' in (all[space] ?? {})) ?? 'controller';
    all[name] = { ...all[name], 'sessions.resumption': { '1:1': { sharedSecret: 'of a conversation' } } };
    r.secrets.held.set(FABRIC_SECRET, Buffer.from(JSON.stringify(all)));
    for (const file of readdirSync(r.dir)) writeFileSync(join(r.dir, file), '{"cut');
  });
  assert.doesNotMatch(spoiled(), /of a conversation/);
  const other = await r.house.lamp('Other');
  await r.ask('pair', { proof: { code: other.code } });
  assert.ok((r.secrets.held.get('house.link.lost')?.byteLength ?? 0) > 0, 'the keys themselves are kept');
  assert.doesNotMatch(spoiled(), /of a conversation/);
});

test('house.files: of two that are added at once each one is either wholly ours or not at all, also with little room', async (t) => {
  const r = await runningHouse(t);
  const lamp = await r.house.lamp('Lamp');
  await r.ask('pair', { proof: { code: lamp.code } });
  await r.restart(() => {
    const all = JSON.parse(Buffer.from(r.secrets.held.get(FABRIC_SECRET) ?? []).toString()) as Record<
      string,
      object
    >;
    const size = JSON.stringify(all).length;
    // For one more, and not for two.
    all['later'] = { 'a.context': { of: 'x'.repeat(KEYS_MOST - size - 6_000) } };
    r.secrets.held.set(FABRIC_SECRET, Buffer.from(JSON.stringify(all)));
  });
  const two = [await r.house.lamp('One'), await r.house.lamp('Two')];
  const ends = await Promise.allSettled(two.map((x) => r.ask('pair', { proof: { code: x.code } })));
  assert.ok(
    ends.some((e) => e.status === 'rejected'),
    'there is no room for both',
  );
  assert.deepEqual(
    two.map((x) => x.controllers),
    ends.map((e) => (e.status === 'fulfilled' ? 1 : 0)),
  );
  const ours = 1 + ends.filter((e) => e.status === 'fulfilled').length;
  await r.restart();
  assert.equal((await r.ask('describe', {})).paired.length, ours);
});
