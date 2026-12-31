import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type {
  HouseActAnswer,
  HouseFindAnswer,
  HousePairAnswer,
  HouseSceneAnswer,
  HouseView,
  JsonObject,
} from '@xinu/proto';
import { simulatedHouse } from '../../../fakes/house/index.ts';
import { systemClock } from '../../src/clock.ts';
import type { House } from '../../src/house/house.ts';
import { mountHouse } from '../../src/house/routes.ts';
import { PLACE } from '../../src/house/simulated-host.ts';
import { type DaemonProcess, startDaemon } from '../support/daemon-process.ts';
import { until } from '../support/model-lab.ts';
import { paired } from '../support/paired.ts';
import { ScriptedClients } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { tempRoot } from '../support/temp-store.ts';
import { FULL } from '../../src/house/words.ts';
import { act, now, pair, view, withHouse } from './support/with-daemon.ts';

test('house.routes: an app that gives a request 20 seconds hears in time that a slow device is still being added', async (t) => {
  let asked = 0;
  let end: (answer: HousePairAnswer) => void = () => undefined;
  const pairing = (): Promise<HousePairAnswer> => {
    asked += 1;
    return new Promise((resolve) => (end = resolve));
  };
  const { g, phone } = await paired(t, {
    wire: (h) =>
      mountHouse({
        house: () => ({ pair: pairing }) as unknown as House,
        talk: () => ({ signed: () => assert.fail('nothing is signed here') }),
        ...{ store: () => h.store, clock: h.clock, log: () => h.log },
      }),
  });
  const body = { clientOpId: randomUUID(), proof: { code: '34970112332' } };
  const first = phone.call('POST', '/house/pair', body);
  await until('the house is asked', () => asked === 1);
  // Two seconds are left for the way.
  await g.clock.advance(18_000);
  assert.deepEqual(await first, { state: 'pairing', words: 'Adding it.' });
  end({ state: 'added', words: 'Added: Desk lamp.' });
  await until('its end is kept', () => g.rows("SELECT 1 FROM client_ops WHERE status = 'added'").length > 0);
  assert.deepEqual(await phone.call('POST', '/house/pair', body), { state: 'added', words: 'Added.' });
  assert.equal(asked, 1);
});

test('house.routes: whoever asks again why nothing was added reads the same reason', async (t) => {
  const end = { state: 'failed', words: FULL, why: 'full' };
  const { phone, g } = await paired(t, {
    wire: (h) =>
      mountHouse({
        house: () => ({ pair: () => Promise.resolve(end) }) as unknown as House,
        talk: () => ({ signed: () => assert.fail('nothing is signed here') }),
        ...{ store: () => h.store, clock: h.clock, log: () => h.log },
      }),
  });
  const body = { clientOpId: randomUUID(), proof: { code: '34970112332' } };
  const answer = { state: 'failed', words: FULL };
  assert.deepEqual(await phone.call('POST', '/house/pair', body), answer);
  assert.deepEqual(await phone.call('POST', '/house/pair', body), answer);
  assert.deepEqual(
    g.rows('SELECT status FROM client_ops').map((r) => r['status']),
    ['failed_full'],
  );
});

test('house.routes: every route of the house, asked by a phone', async (t) => {
  const { d, home } = await withHouse(t);
  const lamps = [await home.lamp('Desk lamp'), await home.lamp('Floor lamp')] as const;
  const other = await home.lamp('Not ours');
  const change = (method: string, path: string, body: JsonObject = {}) => d.phone.change(method, path, body);

  // Found, and taken off the list.
  const { until: end } = (await change('POST', '/house/find')) as unknown as HouseFindAnswer;
  assert.ok(end > Date.now());
  await until('all are heard', () => now(d).candidates.length === 3);
  const key = now(d).candidates.find((c) => c.key.includes(other.host))?.key ?? '';
  await change('PATCH', `/house/candidates/${encodeURIComponent(key)}`, { notMine: true });
  assert.equal((await view(d)).candidates.length, 2);

  // Added. The same request again is told how it stands and adds nothing.
  const clientOpId = randomUUID();
  const body = { clientOpId, proof: { code: lamps[0].code } };
  assert.equal((await pair(d, lamps[0].code, clientOpId)).state, 'added');
  assert.deepEqual(await d.phone.call('POST', '/house/pair', body), { state: 'added', words: 'Added.' });
  assert.equal((await pair(d, lamps[1].code)).state, 'added');
  const { parts } = await view(d);
  assert.deepEqual(parts.map((p) => p.name).sort(), ['Desk lamp', 'Floor lamp']);
  assert.ok(
    parts.every((p) => p.ofAccount === undefined),
    'they came with no account',
  );
  assert.equal(lamps[0].controllers, 1);

  // Named, put into rooms and in order.
  const [one, two] = parts;
  assert.ok(one !== undefined && two !== undefined);
  await change('PATCH', `/house/parts/${one.id}`, { name: 'Big lamp', newRoom: 'Study', leaveAlone: true });
  const [room] = (await view(d)).rooms;
  await change('PATCH', `/house/parts/${two.id}`, { room: room?.id ?? '', order: 1 });
  await change('PATCH', `/house/rooms/${room?.id ?? ''}`, { name: 'Office', order: 2 });
  const named = await view(d);
  assert.deepEqual(named.rooms, [{ ...room, name: 'Office', order: 2 }]);
  assert.deepEqual(
    named.parts.map((p) => [p.name, p.room, p.leaveAlone]).sort(),
    [
      ['Big lamp', room?.id, true],
      [two.name, room?.id, false],
    ].sort(),
  );

  // A group, which a chat makes and a phone changes and switches.
  const { id: group } = d.store.tx((x) => d.host.port('house').edits.group(x, 'Evening', [one.id]));
  const members = [{ part: one.id }, { part: two.id }];
  await change('PATCH', `/house/groups/${group}`, { name: 'Night', members });
  assert.deepEqual(
    (await view(d)).groups.map((g) => [g.name, g.members.length]),
    [['Night', 2]],
  );
  const both = await act<HouseActAnswer>(d, { group, ability: 'power', value: 'on' });
  assert.deepEqual(
    both.outcomes.map((o) => o.result),
    ['confirmed', 'confirmed'],
  );
  assert.deepEqual(
    lamps.map((l) => l.is('onOff')['onOff']),
    [true, true],
  );

  // One that was held up on its way is not done minutes later. One that was done is told again, whenever it is asked.
  const off = { group, ability: 'power', value: 'off' };
  await assert.rejects(act(d, { ...off, until: Date.now() - 1 }), /house_too_late/);
  assert.deepEqual(
    lamps.map((l) => l.is('onOff')['onOff']),
    [true, true],
  );
  const inTime = { ...off, value: 'on', clientOpId: randomUUID(), until: Date.now() + 5_000 };
  const done = await d.phone.call('POST', '/house/act', inTime);
  await until('its time is over', () => Date.now() > inTime.until);
  assert.deepEqual(await d.phone.call('POST', '/house/act', inTime), done);

  // What it looks like now, kept under a name. What he said to leave alone is not in it.
  const { group: kept, words } = (await change('POST', '/house/scenes', {
    name: 'Reading',
  })) as unknown as HouseSceneAnswer;
  assert.deepEqual(
    [kept.name, kept.kind, words],
    ['Reading', 'scene', 'Saved: Reading, with “Floor lamp” as it is now.'],
  );
  await assert.rejects(change('POST', '/house/scenes', { name: 'Office' }), /conflict/, 'a room has it');
  // What it learnt of his words stands in "What it knows about you", and each line takes itself back.
  d.store.tx((x) => d.host.port('house').edits.alias(x, 'the reader', two.id));
  const known = async () => {
    const { lines = [] } = (await d.phone.call('GET', '/memory/search?space=personal')) as unknown as {
      lines?: { from: string; text: string; undo: { route: string; body: JsonObject } }[];
    };
    return lines.filter((l) => l.from === 'house');
  };
  const [learnt] = await known();
  assert.equal(learnt?.text, 'By "reader" you mean Floor lamp.');
  const [method = '', path = ''] = learnt.undo.route.split(' ');
  await change(method, path, learnt.undo.body);
  assert.deepEqual(await known(), []);

  // A name that is given means nothing else any more, and the answer says so.
  d.store.tx((x) => d.host.port('house').edits.alias(x, 'the tall one', one.id));
  assert.deepEqual(await change('PATCH', `/house/parts/${two.id}`, { name: 'Tall one' }), {
    ...{ ok: true, words: 'Tall one no longer means Big lamp.' },
  });

  const { part } = (await change('POST', '/house/read', { part: one.id })) as unknown as {
    part: HouseView['parts'][number];
  };
  assert.deepEqual([part.id, part.state.find((s) => s.ability === 'power')?.value], [one.id, 'on']);

  // What he says a plug runs can guard it. Only his signature takes that back, for this part and under its name.
  await change('PATCH', `/house/parts/${two.id}`, { runs: 'Heater' });
  const heats = async () => (await view(d)).parts.find((p) => p.id === two.id)?.limits.heats;
  assert.equal(await heats(), true);
  await change('PATCH', `/house/parts/${two.id}`, { runs: 'Lamp' });
  assert.equal(await heats(), true, 'another word for it takes nothing back');
  const cold = (part: string, name: string) =>
    change('POST', `/house/parts/${two.id}/no-heat`, {
      authority: d.phone.own({ kind: 'house_no_heat', part, name }) as unknown as JsonObject,
    });
  await assert.rejects(
    change('POST', `/house/parts/${two.id}/no-heat`),
    /invalid_argument|approval|signature/,
  );
  await assert.rejects(cold(one.id, 'Tall one'), /approval_mismatch/);
  await assert.rejects(cold(two.id, 'Another'), /conflict/);
  assert.equal(await heats(), true);
  await cold(two.id, 'Tall one');
  assert.equal(await heats(), undefined);

  // A scene that is removed is gone with the names that meant it. What was in it stays, as it is.
  d.store.tx((x) => {
    x.prepare('INSERT INTO house_names (alias, group_id, uses, created_at) VALUES (?, ?, 1, 0)').run([
      ...['book time', kept.id],
    ]);
  });
  assert.ok((await view(d)).names.some((n) => n.group === kept.id));
  assert.deepEqual(await change('DELETE', `/house/groups/${kept.id}`), { ok: true });
  const without = await view(d);
  assert.deepEqual(
    without.groups.map((g) => g.id),
    [group],
  );
  assert.equal(
    without.names.some((n) => n.group === kept.id),
    false,
  );
  assert.equal(without.parts.length, 2);

  // What cannot be is refused by its code, and nothing happens.
  const nobody = `prt_${'0'.repeat(26)}`;
  const wrong: [string, string, JsonObject, RegExp][] = [
    ['POST', '/house/act', { ability: 'power', value: 'on' }, /invalid_argument/],
    ['POST', '/house/act', { part: one.id, group, ability: 'power', value: 'on' }, /invalid_argument/],
    ['POST', '/house/act', { part: one.id, ability: 'power', value: 'toggle' }, /invalid_argument/],
    ['POST', '/house/act', { part: nobody, ability: 'power', value: 'on' }, /not_found|invalid_argument/],
    ['POST', '/house/read', { part: nobody }, /not_found/],
    ['PATCH', `/house/parts/${nobody}`, { name: 'x' }, /not_found/],
    ['PATCH', `/house/rooms/rm_${'0'.repeat(26)}`, { name: 'x' }, /not_found|invalid_argument/],
    ['DELETE', `/house/devices/dev_${'0'.repeat(26)}`, {}, /not_found/],
    ['DELETE', `/house/groups/${kept.id}`, {}, /not_found/],
  ];
  for (const [method, path, form, code] of wrong)
    await assert.rejects(change(method, path, form), code, `${method} ${path} ${JSON.stringify(form)}`);

  // Removed: it is off the device too.
  assert.deepEqual(await change('DELETE', `/house/devices/${two.device}`), {
    removed: [two.device],
    answered: true,
  });
  assert.deepEqual(
    (await view(d)).parts.map((p) => p.id),
    [one.id],
  );
  assert.deepEqual(lamps.map((l) => l.controllers).sort(), [0, 1]);
});

const calls = (args: JsonObject): Turn => ({
  events: [{ tool_call: { name: 'tool_call', args } }, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

test('house.daemon: "it is dark in here" turns a lamp on, and one that he wants left alone is shown first with "Do it"', async (t) => {
  const turns: Turn[] = [];
  const { d, home } = await withHouse(t, turns);
  const lamp = await home.lamp('Desk lamp');
  await pair(d, lamp.code);
  const [part] = now(d).parts;
  assert.ok(part !== undefined);
  const wishes = async (words: string, value: 'on' | 'off'): Promise<void> => {
    const args = { parts: [part.id], ability: 'power', value };
    d.script.add(calls({ op: 'call', name: 'house', operation: 'act', args }), says('There.'));
    assert.equal(await d.ask(await d.thread(), words), 'succeeded', d.lines.slice(-5).join(''));
  };
  await wishes('It is dark in here.', 'on');
  assert.equal(lamp.is('onOff')['onOff'], true, 'one tap sets it back, so nothing asks first');
  assert.deepEqual(d.rows("SELECT 1 FROM cards WHERE kind = 'approval'"), []);

  await d.phone.change('PATCH', `/house/parts/${part.id}`, { leaveAlone: true });
  await wishes('I am going to bed.', 'off');
  assert.equal(lamp.is('onOff')['onOff'], true);
  const [card] = d.rows(
    "SELECT id, body FROM cards WHERE kind = 'house' AND state = 'open' ORDER BY id DESC",
  );
  assert.match(String(card?.['body']), /"kind":"do"/);
  const path = `/cards/${String(card?.['id'])}/answer`;
  const late = d.phone.change('POST', path, { answer: { action: 'do' }, until: Date.now() - 1 });
  await assert.rejects(late, /house_too_late/);
  assert.equal(lamp.is('onOff')['onOff'], true);
  await d.phone.change('POST', path, { answer: { action: 'do' }, until: Date.now() + 60_000 });
  await until('the lamp is off', () => lamp.is('onOff')['onOff'] === false);
  await until('it is written', () => now(d).parts[0]?.state[0]?.source !== 'assumed');
  const [row] = d.rows('SELECT result FROM house_log WHERE value_to = \'"off"\' ORDER BY id DESC');
  assert.equal(row?.['result'], 'confirmed');
});

test('house.crash: a daemon killed in the middle of a tap comes back, does not tap again and says what is', async (t) => {
  const home = await simulatedHouse();
  const daemons: DaemonProcess[] = [];
  // The devices go last: a program that still speaks to one of them is ended before.
  t.after(async () => {
    for (const { child } of daemons) child.kill('SIGKILL');
    await Promise.all(daemons.map((d) => d.ended));
    await home.close();
  });
  const data = join(tempRoot(t), 'data');
  mkdirSync(join(data, 'house'), { recursive: true, mode: 0o700 });
  writeFileSync(join(data, 'house', PLACE), JSON.stringify({ hub: home.hub.port }));
  // The second is the same daemon to the phone: the same port, and the secrets that the Mac keeps for it.
  const begin = async (before?: DaemonProcess): Promise<DaemonProcess> => {
    const same = before && {
      port: before.port,
      helper: { fixtures: {}, secrets: Object.fromEntries(before.helper.secrets) },
    };
    const d = await startDaemon(t, same === undefined ? { data } : { data, ...same });
    daemons.push(d);
    // Beside other suites a start takes longer than alone. One that never begins to work is ended, and that says how far it came.
    const late = setTimeout(() => d.child.kill('SIGKILL'), 60_000);
    await d.logged('start.step', { step: 'work' }).finally(() => clearTimeout(late));
    return d;
  };
  const first = await begin();
  const phone = new ScriptedClients(t, { port: first.port, clock: systemClock }).device('phone');
  await phone.pair((await first.helper.call('daemon.pairing_begin', {})).qr);
  const look = async (): Promise<HouseView> => (await phone.call('GET', '/house')) as unknown as HouseView;
  const when = async (what: (v: HouseView) => boolean): Promise<HouseView> => {
    const end = performance.now() + 30_000;
    for (let v = await look(); ; v = await look()) {
      if (what(v)) return v;
      if (performance.now() > end) throw new Error(`the house did not come: ${v.line}`);
    }
  };
  await when((v) => v.place === 'here');
  const lamp = await home.lamp('Desk lamp');
  assert.equal((await phone.change('POST', '/house/pair', { proof: { code: lamp.code } }))['state'], 'added');
  const [part] = (await look()).parts;

  lamp.manners.delayMs = 1_000;
  const { received } = lamp.manners;
  const tap = { clientOpId: randomUUID(), part: part?.id ?? '', ability: 'power', value: 'on' };
  const lost = phone.call('POST', '/house/act', tap).catch(() => 'lost');
  await until('the lamp is asked', () => lamp.manners.received > received);
  first.child.kill('SIGKILL');
  assert.equal(await lost, 'lost');
  await first.ended;
  await until('the lamp has done it', () => lamp.is('onOff')['onOff'] === true);
  // By hand, while nobody listens.
  await lamp.set('onOff', { onOff: false });
  await lamp.set('levelControl', { currentLevel: 127 });
  lamp.manners.delayMs = 0;

  await begin(first);
  // What the lamp was made by hand is what is shown, and not what the tap had wanted.
  const back = await when((v) => v.parts[0]?.state.some((s) => s.ability === 'level') === true);
  const is = (ability: string) => back.parts[0]?.state.find((s) => s.ability === ability)?.value;
  assert.deepEqual([back.parts[0]?.id, is('level'), is('power')], [part?.id, 50, 'off']);
  // The app sends the tap again, as it does with what it has no answer to. It is the same tap.
  const again = (await phone.call('POST', '/house/act', tap)) as unknown as HouseActAnswer;
  assert.deepEqual([again.code, again.outcomes[0]?.result], ['house_no_answer', 'no_answer']);
  assert.equal(lamp.is('onOff')['onOff'], false);
  // And a new one works.
  const next = await phone.change('POST', '/house/act', { ...tap, clientOpId: randomUUID() });
  assert.equal((next as unknown as HouseActAnswer).outcomes[0]?.result, 'confirmed');
  assert.equal(lamp.is('onOff')['onOff'], true);
});
