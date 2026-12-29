import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HouseCard } from '@xinu/proto';
import { enrol, newSigner } from '../support/signer.ts';
import { codeIs } from '../support/temp-store.ts';
import { type FakeDriver, HUB, FABRIC, dev, fakeHouse, prt } from './support/fake-house.ts';
import { HouseError } from '../../src/house/local/fault.ts';

const lamp = (d: FakeDriver): unknown =>
  d.has(1, { name: 'Big lamp', kind: 'light', told: { power: 'off' } });
const adds = (d: FakeDriver, n: number, name: string, room?: string) => () => {
  d.has(n, { name, kind: 'light', told: { power: 'on' }, ...(room === undefined ? {} : { room }) });
  const all = d.of(FABRIC);
  if (all === undefined) throw new Error('no such link');
  return { ...all, devices: all.devices.filter((x) => x.id === dev(n)) };
};
const thread = (h: Awaited<ReturnType<typeof fakeHouse>>, space = 'personal'): void =>
  h.store.tx((t) => {
    t.prepare(
      `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
       VALUES (?1, 'main', ?2, 'A thread', 1, '{"spaces":[],"private":false,"untrusted":false,"privateSources":[]}', '[]', 1)`,
    ).run([`thr_${'0'.repeat(26)}`, space]);
  });

test('house.pair: a code adds a thing with what it is now, and one card says it with its room (rules 10, 13)', async (t) => {
  const h = await fakeHouse(t);
  thread(h);
  h.driver.codes.set('111', adds(h.driver, 1, 'Lamp', 'Hall'));
  h.driver.codes.set('222', adds(h.driver, 2, 'Hall strip'));
  assert.deepEqual(await h.house.pair({ code: '111' }), {
    state: 'added',
    words: 'Added: “Lamp”, in “Hall”.',
  });
  assert.deepEqual(await h.house.pair({ code: '222' }), {
    state: 'added',
    words: 'Added: “Hall strip”, in “Hall”.',
  });
  assert.equal(h.part(1)?.state[0]?.value, 'on');
  assert.deepEqual(
    h.view().links.map((l) => [l.kind, l.devices]),
    [['fabric', 2]],
  );
  const cards = h.store.readTx((r) =>
    r.prepare("SELECT * FROM cards WHERE kind = 'house' ORDER BY id").all([]),
  );
  assert.equal(cards.length, 2);
  const body = JSON.parse(String(cards[0]?.['body'])) as HouseCard;
  assert.deepEqual(
    [body.line, body.parts.map((p) => [p.name, p.room])],
    ['Added: “Lamp”, in “Hall”.', [['Lamp', 'Hall']]],
  );
  assert.match(String(cards[0]?.['labels']), /"untrusted":true/);
});

test('house.pair: the adding that makes 80 devices says so once, and a bridge is one of them (R-624)', async (t) => {
  const h = await fakeHouse(t, {
    has(d) {
      for (let n = 1; n <= 77; n++) d.has(n, { name: `Lamp ${n}`, kind: 'light', told: { power: 'off' } });
      for (let n = 101; n <= 105; n++)
        d.has(n, { name: `Hall ${n}`, kind: 'light', told: { power: 'off' } }, HUB);
    },
  });
  thread(h);
  for (const n of [78, 79, 80]) h.driver.codes.set(String(n), adds(h.driver, n, `Lamp ${n}`));
  const said: string[] = [];
  for (const code of ['78', '79', '80']) said.push((await h.house.pair({ code })).words);
  assert.deepEqual(said, [
    'Added: “Lamp 78”. No room yet.',
    'Added: “Lamp 79”. No room yet. Your home has 80 devices now. I am made for 40, so after a restart they can take longer to answer.',
    'Added: “Lamp 80”. No room yet.',
  ]);
});

test('house.pair: each way in which it does not work has its own words, and nothing is added', async (t) => {
  const h = await fakeHouse(t);
  h.driver.codes.set('full', () => {
    throw new HouseError('no_room');
  });
  h.driver.codes.set('many', () => {
    throw new HouseError('full');
  });
  h.driver.codes.set('quiet', () => {
    throw new HouseError('no_answer');
  });
  h.driver.codes.set('away', () => {
    throw new HouseError('outside');
  });
  const of = async (code: string): Promise<string[]> => {
    const { state, words } = await h.house.pair({ code });
    return [state, words];
  };
  assert.deepEqual(await of('old'), [
    'wrong_code',
    'That code did not work. Open pairing mode again; a code lasts 15 minutes.',
  ]);
  assert.deepEqual(await of('full'), [
    'no_room',
    'This device has no room for one more controller. Remove one in its own settings.',
  ]);
  assert.equal((await of('quiet'))[0], 'no_answer');
  assert.deepEqual(await of('many'), [
    'failed',
    'I have no room left for the keys of one more device. Nothing was added. Remove a device first that you no longer use.',
  ]);
  const [state, words] = await of('away');
  assert.equal(state, 'outside');
  assert.match(words ?? '', /outside your home network.*same network as the server/);
  assert.deepEqual([h.view().parts, h.view().links], [[], []]);
});

test('house.pair: a removal takes our controller off and every row with it, also of a device that is silent (rule 14)', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.store.tx((x) => {
    h.house.edits.alias(x, 'the big one', prt(1));
    h.house.edits.group(x, 'Evening', [prt(1)]);
  });
  h.driver.leaves = false;
  assert.deepEqual(await h.house.leave(dev(1)), { answered: false });
  assert.deepEqual(
    h.store.tx((x) => h.house.forget(x, dev(1))),
    [dev(1)],
  );
  await h.clock.advance(10);
  for (const table of ['links', 'devices', 'parts', 'state', 'log', 'names', 'groups'])
    assert.equal(h.store.readTx((r) => r.prepare(`SELECT 1 FROM house_${table}`).all([])).length, 0, table);
  assert.equal(h.host.stops, 1, 'and the program ends');
  await assert.rejects(h.house.leave(dev(1)), codeIs('not_found'));
});

test('house.pair: a thing behind a bridge goes with the bridge or in its app, and never alone', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) =>
      d
        .has(1, { name: 'One', kind: 'light', told: { power: 'on' } }, HUB)
        .has(2, { name: 'Two', kind: 'light', told: { power: 'on' } }, HUB),
  });
  await assert.rejects(h.house.leave(dev(1)), codeIs('conflict'));
  assert.deepEqual(
    h.driver.asked.filter((a) => a === 'unpair'),
    [],
  );
  assert.deepEqual(await h.house.leave(HUB.id), { answered: true });
  assert.equal(h.store.tx((x) => h.house.forget(x, HUB.id)).length, 2);
});

test('house.pair: the program is told which removal is the last one, for with it the key goes', async (t) => {
  const has = (d: FakeDriver): unknown =>
    d
      .has(1, { name: 'One', kind: 'light', told: { power: 'on' } })
      .has(2, { name: 'Two', kind: 'light', told: { power: 'on' } }, HUB);
  await t.test('one after the other', async (own) => {
    const h = await fakeHouse(own, { has });
    await h.house.leave(dev(1));
    h.store.tx((x) => h.house.forget(x, dev(1)));
    await h.house.leave(HUB.id);
    assert.deepEqual(h.driver.lasts, [false, true]);
  });
  await t.test('all at once', async (own) => {
    const h = await fakeHouse(own, { has });
    await h.house.removeAll();
    assert.deepEqual([h.driver.asked, h.driver.lasts], [['forget'], []]);
  });
});

test('house.pair: "Remove the house" leaves no row and no process (rule 34)', async (t) => {
  const h = await fakeHouse(t, {
    has: (d) =>
      d
        .has(1, { name: 'One', kind: 'light', told: { power: 'on' }, room: 'Hall' })
        .has(2, { name: 'Two', kind: 'light', told: { power: 'on' } }, HUB),
  });
  h.hears({ host: 'other' });
  const phone = newSigner(dev(9));
  h.store.tx((x) => {
    enrol(x, phone, { at: h.clock.now() });
    x.prepare("INSERT INTO house_presence (device_id, state, at, created_at) VALUES (?, 'home', 1, 1)").run([
      phone.deviceId,
    ]);
  });
  await h.clock.advance(200);
  assert.deepEqual(await h.house.removeAll(), { unanswered: 0 });
  await h.clock.advance(10);
  const tables = h.store.readTx((r) =>
    r
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND (name = 'house' OR name GLOB 'house_*')",
      )
      .all([]),
  );
  assert.equal(tables.length, 18);
  for (const { name } of tables)
    assert.equal(
      h.store.readTx((r) => r.prepare(`SELECT 1 FROM ${String(name)}`).all([])).length,
      0,
      String(name),
    );
  assert.equal(h.host.stops, 1);
  assert.equal(h.driver.paired().length, 0);
});

test('house.find: a thing first heard an hour after the first adding is new, and "Not mine" is kept by key (rules 7, 9)', async (t) => {
  const h = await fakeHouse(t, { has: lamp });
  h.hears({ host: 'old' });
  await h.clock.advance(200);
  await h.clock.advance(3_600_000);
  h.hears({ host: 'late' });
  await h.clock.advance(200);
  const list = () => h.view().candidates.map((c) => [c.key, c.isNew]);
  assert.deepEqual(list(), [
    ['matter:late', true],
    ['matter:old', false],
  ]);
  h.store.tx((x) => h.house.patchCandidate(x, 'matter:old', { notMine: true }));
  assert.deepEqual(list(), [['matter:late', true]]);
  assert.equal(h.view().counts.candidates, 1);
  h.host.moves('cafe');
  await h.clock.advance(10);
  assert.deepEqual(list(), []);
  h.host.moves('home');
  await h.clock.advance(10);
  h.hears({ host: 'old' });
  await h.clock.advance(200);
  assert.deepEqual(list(), []);
});
