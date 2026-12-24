import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, HouseCard, HousePairAnswer, HouseView, JsonObject } from '@xinu/proto';
import { type SimulatedHouse, simulatedHouse } from '../../../fakes/house/index.ts';
import { PLACE } from '../../src/house/simulated-host.ts';
import { until } from '../support/model-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const view = async (d: WholeDaemon): Promise<HouseView> =>
  (await d.phone.call('GET', '/house')) as unknown as HouseView;
/** The same without a request, for waiting. */
const now = (d: WholeDaemon): HouseView => d.store.readTx((r) => d.host.port('house').view(r));
const pair = async (d: WholeDaemon, code: string): Promise<HousePairAnswer> =>
  (await d.phone.change('POST', '/house/pair', { proof: { code } })) as unknown as HousePairAnswer;
const act = async (d: WholeDaemon, body: JsonObject): Promise<HouseActAnswer> =>
  (await d.phone.change('POST', '/house/act', body)) as unknown as HouseActAnswer;

/** The daemon as it ships, and a simulated house beside it as `house simulate` starts one. */
async function withHouse(
  t: TestContext,
): Promise<{ d: WholeDaemon; home: SimulatedHouse; leaves: () => void }> {
  const home = await simulatedHouse();
  let end = (): Promise<void> => Promise.resolve();
  // Before the data folder goes, into which the program writes last what it knows.
  t.after(async () => {
    await end();
    await home.close();
  });
  const d = await wholeDaemon(t, []);
  end = () => d.host.port('house').end();
  // A look at Rooms does not wait for the module's turn.
  assert.equal((await view(d)).place, 'unknown');
  const place = join(d.root, 'house', PLACE);
  writeFileSync(place, JSON.stringify({ hub: home.hub.port }));
  await until('the server is at home', () => now(d).place === 'here');
  return { d, home, leaves: () => writeFileSync(place, '{}') };
}
/** Every byte of the data folder and of the log. */
const everything = (d: WholeDaemon): string =>
  readdirSync(d.root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'))
    .concat(d.lines)
    .join('\n');

test('house.daemon: the started daemon adds a lamp by its code, switches it from the phone and in a chat, and hears its switch', async (t) => {
  const { d, home } = await withHouse(t);
  const lamp = await home.lamp('Desk lamp');
  const thread = await d.thread();
  const { code } = lamp;
  assert.deepEqual(await pair(d, code), { state: 'added', words: 'Added: Desk lamp. No room yet.' });
  const [part] = (await view(d)).parts;
  assert.ok(part !== undefined);

  const tap = await act(d, { part: part.id, ability: 'power', value: 'on', tTap: Date.now() });
  assert.deepEqual([tap.code, tap.outcomes[0]?.result], [undefined, 'confirmed']);
  assert.equal(lamp.is('onOff')['onOff'], true);
  const [row] = d.rows("SELECT * FROM house_log WHERE cause LIKE 'you:%'");
  assert.ok(['t_tap', 't_in', 't_out', 't_ack'].every((c) => Number(row?.[c]) > 0));

  // The plain sentence costs no request to a model.
  const { runId } = await d.phone.send(thread, 'turn off the desk lamp');
  assert.equal(await d.settled(runId as string), 'succeeded');
  await until('the lamp is off', () => lamp.is('onOff')['onOff'] === false);
  const lines = (): (string | undefined)[] =>
    d
      .rows("SELECT body FROM cards WHERE kind = 'house' ORDER BY id")
      .map((c) => (JSON.parse(String(c['body'])) as HouseCard).line);
  await until('the card says it', () => lines().at(-1) === 'Desk lamp: off.');
  assert.equal(lines()[0], 'Added: Desk lamp. No room yet.');
  assert.equal(d.server.calls().length, 0);

  await lamp.set('onOff', { onOff: true });
  await until('the tile is on', () => now(d).parts[0]?.state[0]?.value === 'on');
  const [told] = d.rows("SELECT * FROM house_log WHERE cause = 'switch' ORDER BY id DESC");
  assert.equal(told?.['value_to'], '"on"');

  // The code is nowhere: not in the database, not in the log, not in a file (ST-305).
  const all = everything(d);
  for (const secret of [code, lamp.square]) assert.equal(all.includes(secret), false);
});

test('house.daemon: a new room is in home/, and "Remove the house" leaves no key, no row, no file and no process', async (t) => {
  const { d, home, leaves } = await withHouse(t);
  const lamp = await home.lamp('Desk lamp');
  await pair(d, lamp.code);
  const [part] = (await view(d)).parts;
  await d.phone.change('PATCH', `/house/parts/${part?.id ?? ''}`, { newRoom: 'Study' });
  const file = join(d.root, 'home/house/rooms.json');
  await d.host.need('bots');
  await until('the file is there', () => readFileSync(file, 'utf8').includes('Study'));

  const house = d.host.port('house');
  const secrets = (): string => readFileSync(join(d.root, 'house/simulated-secrets.json'), 'utf8');
  assert.match(secrets(), /"house\.fabric":".{100}/);
  assert.deepEqual(await house.removeAll(), { unanswered: 0 });
  assert.equal(lamp.controllers, 0);
  assert.equal(secrets(), '{"house.fabric":""}');
  for (const table of ['house', 'house_links', 'house_devices', 'house_parts', 'house_rooms', 'house_log'])
    assert.equal(d.rows(`SELECT count(*) AS n FROM ${table}`)[0]?.['n'], 0, table);
  assert.equal(readdirSync(join(d.root, 'house')).includes('matter.json'), false);
  assert.throws(() => readFileSync(file), /ENOENT/);
  assert.throws(() => house.keeper.client, /home|running/);
  leaves();
});
