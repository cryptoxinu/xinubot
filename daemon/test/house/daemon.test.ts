import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ContactSensorDevice } from '@matter/node/devices/contact-sensor';
import type { HouseActAnswer, HouseCard, JsonObject } from '@xinu/proto';
import { PLACE } from '../../src/house/simulated-host.ts';
import { until } from '../support/model-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { act, now, pair, view, withHouse } from './support/with-daemon.ts';

/** Every byte of the data folder and of the log. */
const everything = (d: WholeDaemon): string =>
  readdirSync(d.root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'))
    .concat(d.lines)
    .join('\n');

test('house.daemon, house.code.no_trace: the started daemon adds a lamp by its code, switches it from the phone and in a chat, and hears its switch', async (t) => {
  const { d, home } = await withHouse(t);
  const lamp = await home.lamp('Desk lamp');
  const thread = await d.thread();
  const { code } = lamp;
  const line = 'Added: “Desk lamp”. No room yet. I could not check who made it.';
  const added = await pair(d, code);
  assert.equal(added.state, 'added');
  // A slow one is asked for again, and then only told how it stands. The whole sentence is on the card, see below.
  assert.ok([line, 'Added.'].includes(added.words), added.words);
  const [part] = (await view(d)).parts;
  assert.ok(part !== undefined);

  const tap = await act<HouseActAnswer>(d, {
    part: part.id,
    ability: 'power',
    value: 'on',
    tTap: Date.now(),
  });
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
  await until('the card says it', () => lines().at(-1) === '“Desk lamp”: off.');
  assert.equal(lines()[0], line);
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
  // Only his signature does it, and one that is for something else is none.
  const remove = (authority?: JsonObject) =>
    d.phone.change('POST', '/house/remove', authority === undefined ? {} : { authority });
  await assert.rejects(remove(), /invalid_argument|approval|signature/);
  await assert.rejects(remove(d.phone.own({ kind: 'resume' }) as unknown as JsonObject), /approval_mismatch/);
  assert.equal(lamp.controllers, 1);
  assert.deepEqual(await remove(d.phone.own({ kind: 'house_remove' }) as unknown as JsonObject), {
    unanswered: 0,
  });
  assert.equal(lamp.controllers, 0);
  assert.equal(secrets(), '{"house.fabric":"","house.link.lost":""}');
  for (const table of ['house', 'house_links', 'house_devices', 'house_parts', 'house_rooms', 'house_log'])
    assert.equal(d.rows(`SELECT count(*) AS n FROM ${table}`)[0]?.['n'], 0, table);
  // What the simulated house itself wrote: the place it is at, and its store of keys, empty by now.
  const left = readdirSync(join(d.root, 'house')).filter(
    (f) => f !== PLACE && f !== 'simulated-secrets.json',
  );
  assert.deepEqual(left, [], 'no file of the house');
  assert.throws(() => readFileSync(file), /ENOENT/);
  assert.throws(() => house.keeper.client, /home|running/);
  leaves();
});

test('house.daemon: neither an act in a chat nor "Check again" makes a lock "locked" that its bridge does not reach, and a valve that does not know is not "off"', async (t) => {
  const { d, home } = await withHouse(t);
  const bridge = await home.bridge('Bridge', 1);
  await home.addLock(bridge, 'Front door');
  const valve = await home.valve('Water');
  for (const { code } of [bridge, valve]) assert.equal((await pair(d, code)).state, 'added');
  const the = (kind: string) => {
    const part = now(d).parts.find((p) => p.kind === kind);
    assert.ok(part !== undefined);
    return part;
  };
  await until('all is known', () => the('lock').state[0]?.value === 'locked' && the('valve').reach === 'ok');
  assert.match(now(d).line, /is locked\./);

  await valve.set('valveConfigurationAndControl', { currentState: null });
  await until('the valve is not known', () => the('valve').reach === 'unconfirmed');
  assert.deepEqual(the('valve').state, []);
  assert.match(now(d).line, /“Water” does not say how it is\./);

  await bridge.set('bridgedDeviceBasicInformation', { reachable: false }, 'doorChild');
  await until('the lock is silent', () => the('lock').reach === 'no_answer');
  const isNotLocked = async (when: string) => {
    const { line, parts } = await view(d);
    assert.doesNotMatch(line, /is locked/, `${when}: ${line}`);
    assert.match(line, /[Ff]ront door|The lock did not confirm/, when);
    assert.notEqual(parts.find((p) => p.kind === 'lock')?.reach, 'ok', when);
  };
  const read = d.phone.change('POST', '/house/read', { part: the('lock').id });
  await assert.rejects(read, (e: { code?: string }) => e.code === 'house_no_answer');
  await isNotLocked('after "Check again"');

  const thread = await d.thread();
  const { runId } = await d.phone.send(thread, 'lock the front door');
  assert.equal(await d.settled(runId as string), 'succeeded');
  await until(
    'the act is over',
    () => d.rows("SELECT 1 FROM house_log WHERE result = 'no_answer'").length === 1,
  );
  assert.equal(d.server.calls().length, 0, 'the plain sentence, without a model');
  await isNotLocked('after "lock the front door"');
});

test('house.daemon: a device with two contacts is two things, and opening one of them ends "locked"', async (t) => {
  const { d, home } = await withHouse(t);
  const lock = await home.lock('Front door');
  await lock.set('doorLock', { lockState: 1 });
  const windows = await home.device('Windows');
  for (const side of ['left', 'right'])
    await windows.add(ContactSensorDevice, side, { booleanState: { stateValue: true } });
  await windows.node.start();
  for (const { code } of [lock, windows]) assert.equal((await pair(d, code)).state, 'added');
  await until('all is shut', () => now(d).line === '“Front door” is locked.');
  assert.deepEqual(
    now(d)
      .parts.filter((p) => p.kind === 'sensor')
      .map((p) => p.name),
    ['Windows 1', 'Windows 2'],
  );
  // The other one stays closed and says so.
  await windows.set('booleanState', { stateValue: false }, 'left');
  await until('it is open', () => now(d).line === '“Windows 1” is open.');
  assert.equal((await view(d)).line, '“Windows 1” is open.');
});

test('daemon.house_helped: a step waits for the thing itself, and goes when it is added', async (t) => {
  const { d, home } = await withHouse(t);
  const thread = await d.thread();
  const steps = (): [unknown, unknown][] =>
    d
      .rows(
        "SELECT state, body ->> '$.text' AS text FROM cards WHERE body ->> '$.code' = 'house_step' ORDER BY rowid",
      )
      .map((c) => [c['state'], String(c['text']).slice(0, 11)]);
  assert.equal(await d.ask(thread, 'I have a Hue lamp'), 'succeeded');
  assert.deepEqual(steps(), [['open', 'Step 1 of 2']]);
  const lamp = await home.lamp('Desk lamp');
  // As the sheet "Add a device" does it when he opens it.
  await d.phone.change('POST', '/house/find', {});
  await until('it is heard', () => steps().length === 2);
  assert.deepEqual(steps(), [
    ['resolved', 'Step 1 of 2'],
    ['open', 'Step 2 of 2'],
  ]);
  assert.equal((await pair(d, lamp.code)).state, 'added');
  assert.deepEqual(steps()[1], ['resolved', 'Step 2 of 2']);

  // "OK" on a card is the other way to the next one.
  assert.equal(await d.ask(thread, 'I have a Dreame vacuum'), 'succeeded');
  const [card] = d.rows("SELECT id FROM cards WHERE state = 'open' AND body ->> '$.code' = 'house_step'");
  await d.phone.answer(String(card?.['id']), { action: 'ack' });
  assert.deepEqual(steps().slice(2), [
    ['resolved', 'Step 1 of 2'],
    ['open', 'Step 2 of 2'],
  ]);
  assert.equal(d.server.calls().length, 0, 'no model was asked');
});

test('daemon.house_old_row: a maker that was read about too long ago is looked up again, and the model is told what was known', async (t) => {
  const answer = 'Their page says the same today.';
  const later = Date.parse('2028-02-01') - Date.now();
  const d = await wholeDaemon(t, [{ events: [{ text: answer }, { stop: 'end' }] }], { clockOff: later });
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'I have a Dreame vacuum'), 'succeeded', d.lines.slice(-8).join(''));
  const said = d
    .rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY n")
    .map((m) => String(m['blocks']));
  assert.match(said[0] ?? '', /What I know of Dreame I read on 2026-12-24\./);
  assert.match(said.at(-1) ?? '', new RegExp(answer));
  assert.match(
    JSON.stringify(d.server.calls().at(-1)),
    /What this program knows of Dreame was read on 2026-12-24/,
  );
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE body ->> '$.code' = 'house_step'"), []);
});
