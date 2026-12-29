import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { HouseActAnswer, HouseCard, HousePart, Json, JsonObject } from '@xinu/proto';
import { type Journey, app, journey } from '../support/connections-journey.ts';
import { until } from '../support/model-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { FakeLifx } from './support/fake-lifx.ts';
import { act, now, view } from './support/with-daemon.ts';

/** Stands in every place where the key of the owner could be found, if it were there. */
const TOKEN = 'canary-token-0f3a9c';
const DESK = 'd073d5000001';
const SHELF = 'd073d5000002';

const named = (d: WholeDaemon, name: string): HousePart => {
  const part = now(d).parts.find((p) => p.name === name);
  return part ?? assert.fail(`${name} is not in the house`);
};
const states = (p: HousePart): Record<string, Json> =>
  Object.fromEntries(p.state.map((s): [string, Json] => [s.ability, s.value]));
const cards = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT body FROM cards WHERE kind = 'house' ORDER BY rowid")
    .map((c) => (JSON.parse(String(c['body'])) as HouseCard).line);

/** The daemon as it ships, and an account of the maker with two lamps, which the owner connects as he does any other. */
async function connected(t: TestContext): Promise<Journey & { lifx: FakeLifx; id: string }> {
  const j = await journey(t);
  const lifx = new FakeLifx(j.web);
  lifx.tokens.add(TOKEN);
  lifx.has(DESK, 'Desk lamp', { power: 'on' });
  lifx.has(SHELF, 'Shelf lamp', { connected: false });
  await j.d.thread();
  const a = app(j.d.phone);
  const { id } = await a.add('house_maker.lifx', 'personal');
  await a.enter(id, 'key', TOKEN);
  const said = (await a.check(id)) as unknown as { status: string; proof?: unknown };
  assert.deepEqual(said, { status: 'connected', proof: { account: 'LIFX', item: 'Desk lamp and 1 more' } });
  await until('its lamps are in the house', () => now(j.d).parts.length === 2);
  return { ...j, lifx, id };
}
const tap = (d: WholeDaemon, part: string, ability: string, value: Json): Promise<HouseActAnswer> =>
  act<HouseActAnswer>(d, { part, ability, value, tTap: Date.now() });

test('daemon.house_maker: with his key typed on the form his lamps are tiles, move from the phone and by a sentence, and say what they are by their own word', async (t) => {
  const { d, lifx, id } = await connected(t);
  // No network was ever called home here, and what goes through a maker needs none.
  const first = await view(d);
  assert.deepEqual([first.place, first.line], ['unknown', '1 thing is on. “Shelf lamp” does not answer.']);
  assert.deepEqual(
    first.rooms.map((r) => r.name),
    ['Study'],
  );
  assert.deepEqual(cards(d), ['LIFX handed over 2 things. What it does not pass on stays in its own app.']);
  const [desk, shelf] = [named(d, 'Desk lamp'), named(d, 'Shelf lamp')];
  assert.deepEqual([desk.reach, states(desk)], ['ok', { power: 'on', level: 50, white: 3500 }]);
  // What the maker has kept of a lamp that it does not reach is no word of the lamp.
  assert.deepEqual([shelf.reach, states(shelf)], ['no_answer', {}]);
  assert.equal(JSON.stringify(first).includes(DESK), false, 'what the maker calls it is of no use to an app');

  const bright = await tap(d, desk.id, 'level', 80);
  assert.deepEqual([bright.code, bright.outcomes[0]?.result], [undefined, 'confirmed']);
  assert.equal(
    (await tap(d, desk.id, 'colour', { hue: 120, saturation: 60 })).outcomes[0]?.result,
    'confirmed',
  );
  assert.deepEqual(lifx.lamps.get(DESK)?.color, { hue: 120, saturation: 0.6, kelvin: 3500 });
  assert.deepEqual(states(named(d, 'Desk lamp')), {
    ...{ power: 'on', level: 80, colour: { hue: 120, saturation: 60 } },
  });
  // The room of the lamps came before the first files of the home, and his bot was made all the same.
  // The plain sentence costs no request to a model.
  const { runId } = await d.phone.send(await d.thread(), 'turn off the desk lamp');
  assert.equal(await d.settled(runId as string), 'succeeded');
  await until('the lamp is off', () => lifx.lamps.get(DESK)?.power === 'off');
  await until('the card says it', () => cards(d).at(-1) === '“Desk lamp”: off.');
  assert.equal(d.server.calls().length, 0);

  const silent = await tap(d, shelf.id, 'power', 'on');
  assert.deepEqual(
    [silent.code, silent.outcomes[0]?.words],
    ['house_no_answer', '“Shelf lamp” did not answer.'],
  );

  // Somebody uses the app of the maker. Nobody asks until a screen opens, and then once for all of its things.
  Object.assign(lifx.lamps.get(DESK) ?? {}, { power: 'on', brightness: 0.2 });
  Object.assign(lifx.lamps.get(SHELF) ?? {}, { connected: true });
  const { lists } = lifx;
  await view(d);
  assert.equal(lifx.lists, lists, 'its last word is not a minute old');
  d.later(61_000);
  await Promise.all([view(d), view(d), view(d)]);
  await until('the tiles have it', () => states(named(d, 'Desk lamp'))['level'] === 20);
  assert.equal(lifx.lists, lists + 1);
  assert.equal(named(d, 'Shelf lamp').reach, 'ok');
  const turned = `cause = 'maker' AND value_from = '"off"' AND value_to = '"on"'`;
  assert.equal(d.rows(`SELECT 1 FROM house_log WHERE ${turned}`).length, 1);

  // It is his account that has them, so one alone cannot be taken out here, and the app knows it beforehand.
  assert.deepEqual(
    now(d).parts.map((p) => p.ofAccount),
    [true, true],
  );
  await assert.rejects(d.phone.change('DELETE', `/house/devices/${desk.device}`), /conflict/);
  const work = app(d.phone).add('house_maker.lifx', 'work');
  await assert.rejects(work, /conflict|not_supported/, 'a home is no matter of work');

  await d.phone.change('DELETE', `/accounts/${id}`);
  await until('the row is gone', () => d.rows('SELECT id FROM accounts WHERE id = ?', id).length === 0);
  for (const table of ['house_devices', 'house_parts', 'house_state', 'house_log'])
    assert.deepEqual(d.rows(`SELECT * FROM ${table}`), [], table);
  assert.equal(d.mac.secrets.has(`connector.${id}`), false);

  // The key went to the maker and to the store of secrets, and is written nowhere else (ST-305).
  const files = readdirSync(d.root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'));
  assert.equal([...files, ...d.lines].join('\n').includes(TOKEN), false);
});

test('daemon.house_maker: a pause and a key that counts no more stop every tap before it goes out, and are said; the tiles stay his', async (t) => {
  const { d, lifx, id } = await connected(t);
  const a = app(d.phone);
  const { id: part } = named(d, 'Desk lamp');
  await d.phone.change('PATCH', `/house/parts/${part}`, { name: 'Reading light' });
  await d.phone.change('POST', `/accounts/${id}/pause`);
  const paused = await view(d);
  assert.equal(paused.line, 'LIFX is paused.');
  assert.deepEqual(
    paused.parts.map((p) => p.reach),
    ['lost', 'lost'],
  );
  const no = await tap(d, part, 'power', 'off');
  assert.deepEqual([no.code, no.outcomes[0]?.words], ['house_refused', 'LIFX is paused.']);
  await assert.rejects(d.phone.change('POST', '/house/read', { part }), /house_refused/);
  assert.deepEqual(lifx.sets, []);

  const items = [{ kind: 'thing_setting', key: `connection.${id}.paused`, value: false }];
  const asked = await d.phone.change('POST', '/policy/pending', { items });
  const { pendingId = '', diffDigest = '', policyVersion = 0 } = asked;
  const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await d.phone.change('POST', '/policy/confirm', { authority: authority as unknown as JsonObject });
  await until('it goes on', () => named(d, 'Reading light').reach === 'ok');

  // He deletes the key at the maker. The first tap finds it out.
  lifx.tokens.clear();
  const late = await tap(d, part, 'power', 'off');
  assert.equal(late.code, 'house_refused');
  await until('Connections has heard it', () => now(d).line === 'Sign in to LIFX again, in Connections.');
  assert.equal(lifx.lamps.get(DESK)?.power, 'on');
  assert.equal(d.rows('SELECT state FROM accounts WHERE id = ?', id)[0]?.['state'], 'needs_sign_in');
  lifx.tokens.add('another-canary');
  await a.enter(id, 'key', 'another-canary');
  assert.equal((await a.check(id))['status'], 'connected');
  await until('its things are back', () => named(d, 'Reading light').reach === 'ok');
  assert.equal(named(d, 'Reading light').id, part);
  assert.equal((await tap(d, part, 'power', 'off')).outcomes[0]?.result, 'confirmed');

  // A list that is short by mistake takes nothing of his away at once.
  const shelf = lifx.lamps.get(SHELF);
  lifx.lamps.delete(DESK);
  d.later(61_000);
  await view(d);
  await until('it is silent', () => named(d, 'Reading light').reach === 'no_answer');
  lifx.has(DESK, 'Desk lamp');
  d.later(61_000);
  await view(d);
  await until('it is there again', () => named(d, 'Reading light').reach === 'ok');
  assert.equal(shelf?.connected, false);
});

test('daemon.house_maker: of a maker that has not answered for long nobody says that the key is wrong', async (t) => {
  const { d, id } = await connected(t);
  const lost = (reason: string): void => {
    d.store.tx((x) =>
      x
        .prepare(
          "UPDATE accounts SET state = 'needs_sign_in', config = json_set(config, '$.connection.reason', ?) WHERE id = ?",
        )
        .run([reason, id]),
    );
  };
  lost('server_unreachable');
  const line = 'LIFX does not answer. I ask it again by myself.';
  assert.equal(now(d).line, line);
  const no = await tap(d, named(d, 'Desk lamp').id, 'power', 'off');
  assert.deepEqual([no.code, no.outcomes[0]?.words], ['house_refused', line]);
  assert.equal(await d.ask(await d.thread(), 'I have a LIFX lamp'), 'succeeded');
  const [said] = d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY n DESC");
  assert.match(String(said?.['blocks']), /LIFX does not answer\. I ask it again by myself\./);
  lost('expired');
  assert.equal(now(d).line, 'Sign in to LIFX again, in Connections.');
});

test('daemon.house_maker: a daemon that dies while the maker has a tap says the lamp is as it was, and asks for it anew', async (t) => {
  const { d, lifx, asProcess } = await connected(t);
  const { id: part } = named(d, 'Desk lamp');
  let isAsked = false;
  lifx.before = () => {
    isAsked = true;
    return new Promise(() => undefined);
  };
  const first = await asProcess();
  const lost = tap(d, part, 'power', 'off').catch(() => undefined);
  await until('the maker has it', () => isAsked);
  first.child.kill('SIGKILL');
  await Promise.all([first.ended, lost]);
  const [row] = d.rows("SELECT * FROM house_log WHERE cause LIKE 'you:%'");
  assert.equal(row?.['result'], 'sent');

  lifx.before = () => Promise.resolve();
  const second = await asProcess();
  const desk = async () => (await view(d)).parts.find((p) => p.id === part);
  while ((await desk())?.reach !== 'ok') await setTimeout(50);
  assert.equal(states((await desk()) as HousePart)['power'], 'on');
  assert.equal(lifx.sets.length, 0, 'nothing is sent again by itself');
  assert.equal((await tap(d, part, 'power', 'off')).outcomes[0]?.result, 'confirmed');
  assert.equal(lifx.lamps.get(DESK)?.power, 'off');
  second.child.kill('SIGTERM');
  await second.ended;
  const [ended] = d.rows("SELECT * FROM house_log WHERE cause LIKE 'you:%' ORDER BY id");
  assert.equal(ended?.['result'], 'no_answer');
});

test('daemon.house_helped: "I have a lamp of that maker" is answered by code, the key is typed on its form, and the tile says "Try it" until his first act', async (t) => {
  const j = await journey(t);
  const { d } = j;
  const lifx = new FakeLifx(j.web);
  lifx.tokens.add(TOKEN);
  lifx.has(DESK, 'Desk lamp', { power: 'on' });
  lifx.has(SHELF, 'Shelf lamp');
  const thread = await d.thread();
  const bot = (): string[] =>
    d
      .rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY n")
      .map((m) => (JSON.parse(String(m['blocks'])) as { text: string }[]).map((b) => b.text).join());
  const offers = () =>
    d
      .rows("SELECT state, body FROM cards WHERE kind = 'notice' AND body ->> '$.code' = 'connect_offer'")
      .map((c) => ({
        state: c['state'],
        ...(JSON.parse(String(c['body'])) as { text: string; opens: Json }),
      }));
  assert.equal(await d.ask(thread, 'I have a LIFX lamp'), 'succeeded');
  assert.match(bot().at(-1) ?? '', /^LIFX lets other apps in with a key from your LIFX account\./);
  const [offer] = offers();
  assert.deepEqual(
    [offers().length, offer?.state, offer?.text, offer?.opens],
    [
      ...[1, 'open', 'LIFX can be connected to Personal.'],
      { place: 'connection_sheet', values: { service: 'house_maker.lifx', space: 'personal' } },
    ],
  );
  assert.deepEqual(now(d).parts, [], 'nothing is there before he has connected it');

  const a = app(d.phone);
  const { id } = await a.add('house_maker.lifx', 'personal');
  await a.enter(id, 'key', TOKEN);
  assert.equal((await a.check(id))['status'], 'connected');
  await until('its lamps are in the house', () => now(d).parts.length === 2);
  assert.deepEqual(
    now(d).parts.map((p) => p.untried),
    [true, true],
  );
  // A bot does nothing through a way that nobody has tried.
  const { acts } = d.host.port('house');
  const { id: part } = named(d, 'Desk lamp');
  const target = { part, ability: 'power' as const, value: 'off' };
  const byBot = d.store.tx((x) => acts.start(x, [target], { cause: 'bot:run_1', reach: 'lost' }));
  const [no] = byBot.outcomes;
  assert.deepEqual([no?.result, lifx.sets.length], ['refused', 0]);
  assert.match(no?.words ?? '', /^Nobody has tried Desk lamp yet\./);
  assert.equal((await tap(d, part, 'power', 'off')).outcomes[0]?.result, 'confirmed');
  assert.deepEqual(
    now(d).parts.map((p) => p.untried),
    [undefined, undefined],
  );
  const again = d.store.tx((x) =>
    acts.start(x, [{ ...target, value: 'on' }], { cause: 'bot:run_1', reach: 'lost' }),
  );
  assert.equal((await acts.ended(again.rows[0]?.id ?? 0))?.result, 'confirmed');

  assert.equal(await d.ask(thread, 'Can you reach my LIFX lamps?'), 'succeeded');
  assert.equal(bot().at(-1), 'LIFX is connected, and 2 of its things are in Rooms.');
  assert.equal(d.server.calls().length, 0, 'no model was asked');
  const said = [...d.rows('SELECT body FROM cards'), ...d.rows('SELECT blocks FROM messages')];
  assert.equal(JSON.stringify([said, d.rows('SELECT payload FROM events'), d.lines]).includes(TOKEN), false);
});
