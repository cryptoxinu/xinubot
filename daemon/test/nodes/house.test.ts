import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { HouseCard, HousePairAnswer, JsonObject, PartId } from '@xinu/proto';
import { type SimulatedHouse, simulatedHouse } from '../../../fakes/house/index.ts';
import { codeIs } from '../support/temp-store.ts';
import { until, untilTold } from '../support/model-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { now, pair, withHouse } from '../house/support/with-daemon.ts';
import { type FakeNode, houseKey, nodeOf, pairs, signs, signsHouse } from './fake-node.ts';

// The daemon as it ships with a house at the server, and a Mac in a second house: both simulated, both with the program
// that ships. What the owner says goes in by the phone.

interface Two {
  d: WholeDaemon;
  home: SimulatedHouse;
  lake: SimulatedHouse;
  laptop: FakeNode;
}
async function twoHouses(t: TestContext, lent = false): Promise<Two> {
  const { d, home } = await withHouse(t, [], undefined, {
    helpers: true,
    ...(lent ? { lent: true as const } : {}),
  });
  const lake = await simulatedHouse();
  t.after(() => lake.close());
  const laptop = await pairs(t, d, { network: 'the lake' });
  laptop.hub = lake.hub.port;
  await laptop.comes();
  await until('it says where it is', () => {
    const { seen } = d.host.port('nodes').hostOf(laptop.device.id);
    return seen !== null && seen !== 'unknown';
  });
  await signsHouse(d, laptop, 'Lake house');
  await until('the lake house is there', () => placeOf(d) === 'here');
  return { d, home, lake, laptop };
}
const placeOf = (d: WholeDaemon): string | undefined => now(d).homes?.[0]?.place;
async function pairThere(d: WholeDaemon, n: FakeNode, code: string): Promise<void> {
  const body = { clientOpId: randomUUID(), proof: { code }, home: n.device.id };
  const ask = async (): Promise<HousePairAnswer> =>
    (await d.phone.call('POST', '/house/pair', body)) as unknown as HousePairAnswer;
  let said = await ask();
  while (said.state === 'pairing') {
    await setTimeout(200);
    said = await ask();
  }
  assert.equal(said.state, 'added', `${said.words}\n${d.lines.slice(-12).join('')}`);
}
const partIn = (d: WholeDaemon, home: string | undefined, name: string): PartId => {
  const found = now(d).parts.find((p) => p.home === home && p.name === name);
  assert.ok(found !== undefined, `${name} is not in ${home ?? 'the house of the server'}`);
  return found.id;
};
const cards = (d: WholeDaemon): { id: string; body: HouseCard }[] =>
  d
    .rows("SELECT id, body FROM cards WHERE kind = 'house' ORDER BY id")
    .map((c) => ({ id: String(c['id']), body: JSON.parse(String(c['body'])) as HouseCard }));
const last = (d: WholeDaemon): { id: string; body: HouseCard } => cards(d).at(-1) ?? assert.fail('no card');
async function says(d: WholeDaemon, thread: string, words: string): Promise<void> {
  const before = cards(d).length;
  const { runId } = await d.phone.send(thread, words);
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-12).join(''));
  await until(`a card for: ${words}`, () => cards(d).length > before);
}

test('daemon.house_node: a lamp in another house is added, shown there and switched by a plain sentence', async (t) => {
  const { d, home, lake, laptop } = await twoHouses(t);
  const { id } = laptop.device;
  const [here, there] = [await home.lamp('Lamp'), await lake.lamp('Lamp')];
  assert.equal((await pair(d, here.code)).state, 'added');
  await pairThere(d, laptop, there.code);
  partIn(d, undefined, 'Lamp');
  const far = partIn(d, id, 'Lamp');
  const [house] = now(d).homes ?? [];
  assert.deepEqual([house?.name, house?.place], ['Lake house', 'here']);
  assert.equal((await nodeOf(d, laptop)).house?.devices, 1);

  const isOn = (lamp: typeof here): unknown => lamp.is('onOff')['onOff'];
  await here.set('onOff', { onOff: true });
  await there.set('onOff', { onOff: true });
  await until('both are on', () => now(d).parts.every((p) => p.state[0]?.value === 'on'));

  // The house is named: only the lamp there goes off, and the card says where.
  const thread = await d.thread();
  await says(d, thread, 'Turn off the lamp at the lake house');
  await until('the card says it', () => last(d).body.line === '"Lake house": “Lamp”: off.');
  assert.deepEqual([isOn(here), isOn(there)], [true, false]);
  assert.equal(d.server.calls().length, 0, 'a model was asked');

  // In another talk nobody can tell which: one short question, and the answer is the order.
  const other = await d.thread();
  await says(d, other, 'Turn on the lamp');
  const { id: asked, body } = last(d);
  assert.equal(body.line, 'In which house?');
  assert.deepEqual(body.ask?.homes, [{ name: 'Home' }, { home: id, name: 'Lake house' }]);
  await assert.rejects(
    d.phone.answer(asked, { action: 'house', home: d.phone.id }),
    codeIs('invalid_argument'),
  );
  await d.phone.answer(asked, { action: 'house', home: id });
  await until(
    'the same card says it',
    () => cards(d).find((c) => c.id === asked)?.body.line === '"Lake house": “Lamp”: on.',
  );
  assert.equal(isOn(there), true);

  await d.phone.change('POST', '/house/presence', { state: 'home', at: Date.now() - 100, home: id });
  await d.phone.change('POST', '/house/presence', { state: 'unknown', at: Date.now(), home: id });
  await says(d, await d.thread(), 'Turn off the lamp');
  assert.equal(last(d).body.ask?.kind, 'house');

  // Where the owner is comes before what was spoken of.
  await d.phone.change('POST', '/house/presence', { state: 'home', at: Date.now(), home: id });
  d.store.tx((x) => x.prepare('UPDATE house_whereabouts SET at=0 WHERE home=?').run([id]));
  await says(d, await d.thread(), 'Turn off the lamp');
  assert.equal(last(d).body.ask?.kind, 'house');
  const at = Date.now();
  await d.phone.change('POST', '/house/presence', { state: 'home', at, home: id });
  await says(d, await d.thread(), 'Turn off the lamp');
  await until('the lamp there is off', () => isOn(there) === false);
  assert.equal(isOn(here), true);
  await d.phone.change('POST', '/house/presence', { state: 'away', at: at + 1, home: id });
  await d.phone.change('POST', '/house/presence', { state: 'home', at: at + 1 });
  await says(d, thread, 'Turn off the lamp');
  await until('the lamp here is off', () => isOn(here) === false);
  assert.equal(d.server.calls().length, 0);

  const members = [partIn(d, undefined, 'Lamp'), far].map((part) => ({
    part,
    set: [{ ability: 'power', value: 'on' }],
  }));
  d.store.tx((t) =>
    t
      .prepare("INSERT INTO house_groups VALUES (?, ?, 'scene', ?, 1)")
      .run(['grp_00000000000000000000000009', 'Dinner', JSON.stringify(members)]),
  );
  await says(d, thread, 'Dinner at the lake house');
  await until('only the remote scene runs', () => isOn(there) === true);
  assert.equal(isOn(here), false);
  assert.deepEqual(
    last(d).body.parts.map((p) => p.id),
    [far],
  );

  // The app touches the tile.
  const tap = await d.phone.change('POST', '/house/act', { part: far, ability: 'power', value: 'on' });
  assert.equal((tap['outcomes'] as JsonObject[])[0]?.['result'], 'confirmed');
  assert.equal(isOn(there), true);
});

test('offline_is_not_host, daemon.house_node: an order waits for a Mac that is away, and is done when it still makes sense', async (t) => {
  const { d, home, lake, laptop } = await twoHouses(t);
  const [here, there] = [await home.lamp('Lamp'), await lake.lamp('Lamp')];
  await pair(d, here.code);
  await pairThere(d, laptop, there.code);
  await here.set('onOff', { onOff: true });
  await there.set('onOff', { onOff: true });
  await until('both are on', () => now(d).parts.every((p) => p.state[0]?.value === 'on'));
  const isOn = (lamp: typeof here): unknown => lamp.is('onOff')['onOff'];

  await laptop.goes();
  await until('it is away', () => placeOf(d) === 'away');
  assert.match(
    now(d).homes?.[0]?.line ?? '',
    /cannot reach "Lake house" now, because your Mac there is away/,
  );
  const thread = await d.thread();
  await says(d, thread, 'Turn off the lamp at the lake house');
  assert.match(last(d).body.line, /cannot reach "Lake house" now, and I will do it if .* within 12 hours/);
  assert.deepEqual([isOn(here), isOn(there)], [true, true], 'nothing went to the lamp at home');

  await laptop.comes();
  await until('it is done', () => isOn(there) === false, 40_000);
  await until('the owner is told', () => /is back\. .*“Lamp”: off/.test(last(d).body.line));
  assert.equal(isOn(here), true);

  // Of two orders the newest counts, and what is too late is not done.
  await laptop.goes();
  await until('it is away', () => placeOf(d) === 'away');
  await says(d, thread, 'Turn on the lamp at the lake house');
  assert.match(last(d).body.line, /within 10 minutes/);
  await says(d, thread, 'Turn off the lamp at the lake house');
  assert.deepEqual(
    d.rows('SELECT value FROM house_waiting').map((r) => r['value']),
    ['"off"'],
  );
  await says(d, thread, 'Turn on the lamp at the lake house');
  assert.deepEqual(
    d.rows('SELECT value FROM house_waiting').map((r) => r['value']),
    ['"on"'],
  );
  d.later(11 * 60_000);
  await laptop.comes();
  await until('it is back', () => placeOf(d) === 'here');
  // Its program says what it holds a moment later, and from then on the order has its time.
  await untilTold('the late order was looked at', async () => {
    await d.waited(25_000);
    return d.rows('SELECT part_id FROM house_waiting').length === 0;
  });
  await setTimeout(500);
  assert.equal(isOn(there), false, 'an order of eleven minutes ago was carried out');
});

test('daemon.house_node: a sent order without an answer is reported once and never repeated', async (t) => {
  const { d, lake, laptop } = await twoHouses(t);
  const lamp = await lake.lamp('Reading lamp');
  await pairThere(d, laptop, lamp.code);
  await laptop.goes();
  await until('away', () => placeOf(d) === 'away');
  await says(d, await d.thread(), 'Turn on the reading lamp at the lake house');
  const { homes } = d.host.port('house');
  await homes.end();
  d.store.tx((t) => t.prepare("UPDATE house_waiting SET state='sent', dispatch=99999").run([]));
  await homes.begin();
  assert.match(last(d).body.line, /did not send it again/);
  assert.deepEqual(d.rows('SELECT id FROM house_waiting'), []);
  const before = cards(d).length;
  await laptop.comes();
  await until('back', () => placeOf(d) === 'here');
  assert.equal(lamp.is('onOff')['onOff'], false);
  assert.equal(cards(d).length, before);
});

test('daemon.house_node: a door waits for a new signature when its Mac comes back', async (t) => {
  const { d, lake, laptop } = await twoHouses(t);
  const door = await lake.lock('Front door');
  await pairThere(d, laptop, door.code);
  const part = partIn(d, laptop.device.id, 'Front door');
  await d.phone.change('PATCH', '/house/parts/' + part, { name: 'Front door' });
  await d.phone.change('POST', '/house/act', { part, ability: 'lock', value: 'locked' });
  const bolt = (): unknown => door.is('doorLock')['lockState'];
  await until('locked', () => bolt() === 1);
  await laptop.goes();
  await until('away', () => placeOf(d) === 'away');
  await says(d, await d.thread(), 'Unlock the front door at the lake house');
  assert.match(last(d).body.line, /ask for your signature.*12 hours/);
  assert.equal(last(d).body.ask, undefined);
  await laptop.comes();
  await until('the notice asks for a signature', () => last(d).body.ask?.kind === 'sign', 40000);
  assert.equal(bolt(), 1);
  assert.deepEqual(d.rows('SELECT id FROM house_waiting'), []);
  const authority = d.phone.own({
    kind: 'house_act',
    name: 'Front door',
    part,
    ability: 'lock',
    value: 'unlocked',
    at: d.host.clock.now(),
  }) as unknown as JsonObject;
  await d.phone.change('POST', '/house/act/signed', { authority, card: last(d).id });
  await until('the tap opened it', () => bolt() === 2);
});

test('revocation, daemon.house_node: a Mac in another network does nothing there, and a removed one takes its house along', async (t) => {
  const { d, home, lake, laptop } = await twoHouses(t, true);
  const [here, there] = [await home.lamp('Lamp'), await lake.lamp('Reading lamp')];
  await pair(d, here.code);
  await pairThere(d, laptop, there.code);
  await d.phone.change('POST', '/house/presence', { state: 'home', at: Date.now(), home: laptop.device.id });

  await laptop.moves('a hotel');
  await until('it is elsewhere', () => placeOf(d) === 'away');
  assert.match(now(d).homes?.[0]?.line ?? '', /because your Mac is in another network/);
  assert.equal(laptop.run, null);
  await laptop.moves('the lake');
  await until('it is there again', () => placeOf(d) === 'here');

  await laptop.moves('a hotel');
  await until('away with an order', () => placeOf(d) === 'away');
  await d.thread();
  const order = { part: partIn(d, laptop.device.id, 'Reading lamp'), ability: 'power', value: 'on' };
  await d.phone.change('POST', '/house/act', order);
  assert.equal(d.rows('SELECT id FROM house_waiting').length, 1);
  // Lending a screen is a different permission on the very same Mac.
  const desk = 'node:' + laptop.device.id + ':ns:desk';
  await signs(d, desk, { v: 1 });
  await signs(d, desk, null);
  assert.equal(d.rows('SELECT id FROM house_waiting').length, 1);
  // The permission is taken back: nothing there is used, and the things are still the owner's.
  await signs(d, houseKey(laptop), null);
  await until('the program has ended', () => laptop.run === null);
  assert.match(now(d).homes?.[0]?.line ?? '', /may not help with "Lake house" now/);
  assert.equal(now(d).parts.length, 2);
  assert.deepEqual(d.rows('SELECT id FROM house_waiting'), []);
  assert.match(last(d).body.line, /permission/i);
  await d.phone.change('POST', '/house/act', order);
  assert.deepEqual(d.rows('SELECT id FROM house_waiting'), []);
  await laptop.moves('the lake');
  await signsHouse(d, laptop, 'Lake house');
  await until('it is there again', () => placeOf(d) === 'here');

  // Its things never become those of another house. The same house may have another name, or another network.
  await laptop.moves('a cabin');
  await until('it is elsewhere', () => placeOf(d) === 'away');
  await assert.rejects(signsHouse(d, laptop, 'Cabin'), codeIs('conflict'));
  await signsHouse(d, laptop, 'Lake house');
  await until('its network is another one now', () => placeOf(d) === 'here');
  await signsHouse(d, laptop, 'The lake');
  await until('it has another name', () => now(d).homes?.[0]?.name === 'The lake');

  await d.phone.change('POST', `/devices/${laptop.device.id}/revoke`);
  await until('its house is gone', () => now(d).homes === undefined);
  assert.deepEqual(
    now(d).parts.map((p) => [p.name, p.home]),
    [['Lamp', undefined]],
  );
  for (const table of ['house_homes', 'house_whereabouts', 'house_waiting'])
    assert.deepEqual(d.rows(`SELECT * FROM ${table}`), [], table);
  assert.deepEqual(d.rows('SELECT id FROM house_links WHERE home IS NOT NULL'), []);
});

test('daemon.house_node: what that Mac says of a thing of another house changes nothing there', async (t) => {
  const { d, home, lake, laptop } = await twoHouses(t);
  const [here, there] = [await home.lamp('Lamp'), await lake.lamp('Reading lamp')];
  await pair(d, here.code);
  await pairThere(d, laptop, there.code);
  await until('both say how they are', () => now(d).parts.every((p) => p.state[0]?.value === 'off'));
  const { run } = laptop;
  const lies = (part: PartId): Promise<JsonObject> => {
    const state = { part, ability: 'power', value: 'on', at: Date.now(), source: 'told' };
    return laptop.says('node.house_said', { run: run ?? 0, line: JSON.stringify({ event: 'state', state }) });
  };
  const valueOf = (name: string): unknown => now(d).parts.find((p) => p.name === name)?.state[0]?.value;
  await lies(partIn(d, undefined, 'Lamp'));
  // Of its own things it is heard, so the first one was not lost on the way.
  await lies(partIn(d, laptop.device.id, 'Reading lamp'));
  await until('its own lamp is on', () => valueOf('Reading lamp') === 'on');
  assert.equal(valueOf('Lamp'), 'off');
});
