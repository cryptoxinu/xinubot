import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { HouseActAnswer, HouseCard, HousePairAnswer, HousePart, Json } from '@xinu/proto';
import {
  type Announced,
  FakeHass,
  FakeHue,
  FakeShelly,
  type Request,
  type Told,
} from '../../../fakes/house/index.ts';
import { app, journey } from '../support/connections-journey.ts';
import type { Behaviour } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { FakeSmartThings, idOf } from './support/fake-smartthings.ts';
import { nearHere } from './support/near-here.ts';
import { act, now, withHouse } from './support/with-daemon.ts';

const TOKEN = 'canary-token-77be1d';

async function atHome(t: TestContext) {
  const { d, home } = await withHouse(t, [], nearHere());
  // What the house says by itself needs a talk to stand in.
  await d.thread();
  const hears = async (sign: Announced, key: string): Promise<void> => {
    home.others.add(sign);
    await d.host.port('house').find();
    await until('it is heard', () => now(d).candidates.some((c) => c.key === key));
  };
  /** The owner taps it in the list of what is heard, and the app asks until it is known how that ended. */
  const adds = async (candidate: string): Promise<HousePairAnswer> => {
    const body = { clientOpId: randomUUID(), proof: {}, candidate };
    for (;;) {
      const said = (await d.phone.call('POST', '/house/pair', body)) as unknown as HousePairAnswer;
      if (said.state !== 'pairing') return said;
      await setTimeout(100);
    }
  };
  return { d, home, hears, adds };
}
const named = (d: WholeDaemon, name: string): HousePart =>
  now(d).parts.find((p) => p.name === name) ?? assert.fail(`${name} is not in the house`);
const states = (p: HousePart): Record<string, Json> =>
  Object.fromEntries(p.state.map((s): [string, Json] => [s.ability, s.value]));
const tap = (d: WholeDaemon, part: HousePart, ability: string, value: Json): Promise<HouseActAnswer> =>
  act<HouseActAnswer>(d, { part: part.id, ability, value, tTap: Date.now() });
const lines = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT body FROM cards WHERE kind = 'house' ORDER BY rowid")
    .map((c) => (JSON.parse(String(c['body'])) as HouseCard).line);
/** Whatever this daemon has written, in its folder and in its log. */
const written = (d: WholeDaemon): string =>
  [
    ...readdirSync(d.root, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1')),
    ...d.lines,
  ].join('\n');

test('daemon.house_makers: a Hue bridge is added with its button, and its key goes to no other bridge that has its name', async (t) => {
  const { d, home, hears, adds } = await atHome(t);
  const bridge = new FakeHue();
  t.after(bridge.off);
  const desk = bridge.lamp('Desk lamp', { on: true });
  bridge.lamp('Hall lamp', { room: 'Hall' });
  const [key, sign] = [`hue:${bridge.id}`, await bridge.on()];
  await hears(sign, key);
  const heard = now(d).candidates.find((c) => c.key === key);
  assert.equal(heard?.way, 'nothing');
  assert.match(
    heard?.says ?? '',
    /^A Hue bridge, .*Tap Add, and then press the round button on the bridge\.$/,
  );
  assert.deepEqual(bridge.asked, [], 'nothing is asked of it before somebody wants it');

  const added = adds(key);
  await until('it was asked and says no', () => bridge.asked.length === 1);
  bridge.isPressed = true;
  assert.deepEqual(await added, {
    state: 'added',
    words: 'Philips Hue handed over 2 things. What it does not pass on stays in its own app.',
  });
  assert.equal(
    now(d).candidates.some((c) => c.key === key),
    false,
  );
  assert.deepEqual(
    now(d)
      .rooms.map((r) => r.name)
      .toSorted(),
    ['Hall', 'Study'],
  );
  assert.equal((await tap(d, named(d, 'Desk lamp'), 'level', 30)).outcomes[0]?.result, 'confirmed');
  assert.deepEqual([desk.on, desk.brightness], [true, 30]);
  assert.equal(states(named(d, 'Desk lamp'))['level'], 30);
  const [secret = ''] = bridge.keys;
  assert.ok(secret.length > 20);
  assert.equal(written(d).includes(secret), false, 'the key stands in the store of secrets and nowhere else');

  // Another one says that it is this bridge, at another place and with a certificate of its own.
  await bridge.off();
  home.others.vanish(sign);
  home.others.add(await bridge.on());
  const count = bridge.asked.length;
  // The first act still goes to where it was a moment ago, and is not sent twice.
  await tap(d, named(d, 'Desk lamp'), 'power', 'off');
  const no = await tap(d, named(d, 'Desk lamp'), 'power', 'off');
  assert.equal(no.code, 'house_refused');
  assert.equal(bridge.asked.length, count, 'it was told nothing, and so not the key');
  assert.match(lines(d).at(-1) ?? '', /shows another certificate\. I do not send it anything/);

  const [account] = (await app(d.phone).list()).accounts;
  assert.equal(account?.service, 'house_maker.hue');
  await d.phone.change('DELETE', `/accounts/${account.id}`);
  await until('nothing of it is left', () => now(d).parts.length === 0);
  assert.deepEqual(d.rows("SELECT key FROM meta WHERE key GLOB 'house_near:*'"), []);
});

test('daemon.house_makers: a Shelly needs no code, a relay in the wall waits for the word of the owner, and one with a password says so', async (t) => {
  const { d, hears, adds } = await atHome(t);
  const box = new FakeShelly('shellypro2-a1', 'Pro2', [
    { sort: 'light', name: 'Hall light', status: { output: false, brightness: 30 } },
    { sort: 'switch', name: 'Gate', status: { output: false } },
  ]);
  const shut = new FakeShelly('shellyplus1-b2', 'Plus1', []);
  shut.isShut = true;
  t.after(() => Promise.all([box.off(), shut.off()]));
  await hears(await shut.on(), 'shelly:shellyplus1-b2');
  const no = await adds('shelly:shellyplus1-b2');
  assert.equal(no.state, 'failed');
  assert.match(no.words, /^This Shelly asks for a password/);
  assert.deepEqual((await app(d.phone).list()).accounts, [], 'nothing of it stays');

  await hears(await box.on(), 'shelly:shellypro2-a1');
  assert.equal((await adds('shelly:shellypro2-a1')).state, 'added');
  assert.match(lines(d).at(-1) ?? '', /I move it before you have said what it moves/);
  assert.equal((await tap(d, named(d, 'Hall light'), 'power', 'on')).outcomes[0]?.result, 'confirmed');
  const gate = named(d, 'Gate');
  assert.deepEqual([gate.class, gate.limits.unsaid], ['guarded', true]);
  assert.notEqual((await tap(d, gate, 'power', 'on')).outcomes[0]?.result, 'confirmed');
  assert.deepEqual(box.acts, ['Light.Set {"id":0,"on":true}']);
  // It is a second device of the same maker, and an account of its own.
  shut.isShut = false;
  shut.outputs.push({ sort: 'light', name: 'Lamp', status: { output: true, brightness: 80 } });
  assert.equal((await adds('shelly:shellyplus1-b2')).words, 'Added: “Lamp”. No room yet.');
  assert.equal((await app(d.phone).list()).accounts.length, 2);
  assert.equal(now(d).parts.length, 3);
});

test('daemon.house_makers: a Home Assistant at home waits for the token that the owner makes there', async (t) => {
  const { d, hears, adds } = await atHome(t);
  const ha = new FakeHass();
  t.after(ha.off);
  ha.tokens.add(TOKEN);
  ha.has('light.desk', 'off', { friendly_name: 'Desk', supported_color_modes: ['brightness'] }, 'Study');
  ha.has('lock.front', 'locked', { friendly_name: 'Front door' });
  ha.has('media_player.den', 'playing', { friendly_name: 'Den', volume_level: 0.2 });
  await hears(await ha.on(), 'home_assistant:Home');
  const said = await adds('home_assistant:Home');
  assert.equal(said.state, 'failed');
  assert.match(said.words, /^It wants a token first\. In Home Assistant, open your profile/);
  const a = app(d.phone);
  const [account] = (await a.list()).accounts;
  assert.equal(account?.service, 'house_maker.hass');
  await a.enter(account.id, 'key', TOKEN);
  assert.equal((await a.check(account.id))['status'], 'connected');
  await until('its lamp and its player are in the house', () => now(d).parts.length === 2);
  assert.equal((await tap(d, named(d, 'Desk'), 'level', 40)).outcomes[0]?.result, 'confirmed');
  assert.deepEqual(ha.acts, ['light.turn_on {"entity_id":"light.desk","brightness_pct":40}']);
  // A number that the owner sets counts as it is, above what others may ask for too.
  await tap(d, named(d, 'Den'), 'media', { volume: 80 });
  assert.equal(ha.entities.get('media_player.den')?.attributes['volume_level'], 0.8);
  assert.equal(
    now(d).candidates.some((c) => c.sign === 'home_assistant'),
    false,
  );
  assert.equal(written(d).includes(TOKEN), false);
});

/** What a cloud answers over the fixture web, as its fake at home does. */
const answers =
  (of: { answer: (q: Request) => Told }): Behaviour =>
  (_, q) => {
    const { status, body, bytes } = of.answer({ ...q, text: q.body });
    if (bytes !== undefined) return { status, type: 'image/jpeg', body: bytes };
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return { status, type: 'application/json', body: text };
  };

test('daemon.house_makers: SmartThings and a Home Assistant with an address of its own are connected with a token, wherever the server is', async (t) => {
  const { d, web } = await journey(t);
  await d.thread();
  const a = app(d.phone);
  const cloud = new FakeSmartThings();
  cloud.tokens.add(TOKEN);
  cloud.things.push({
    ...{ deviceId: idOf(1), label: 'Porch lamp', category: 'Light', roomId: '' },
    status: { switch: { switch: { value: 'off' } }, switchLevel: { level: { value: 10 } } },
  });
  web.set('api.smartthings.com/*', answers(cloud));
  const first = await a.add('house_maker.smartthings', 'personal');
  await a.enter(first.id, 'key', TOKEN);
  assert.equal((await a.check(first.id))['status'], 'connected');
  await until('its lamp is in the house', () => now(d).parts.length === 1);
  // It only hands a command on, and the look that follows says what became of it while the tap still waits.
  assert.equal((await tap(d, named(d, 'Porch lamp'), 'level', 60)).outcomes[0]?.result, 'confirmed');
  assert.equal(states(named(d, 'Porch lamp'))['level'], 60);

  const ha = new FakeHass();
  ha.tokens.add(TOKEN);
  ha.has('light.attic', 'off', { friendly_name: 'Attic', supported_color_modes: ['onoff'] });
  web.set('a.example.org/*', answers(ha));
  const second = await a.add('house_maker.hass_away', 'personal');
  await a.enter(second.id, 'key', TOKEN);
  // Its token is not sent where anybody on the way could read it.
  await a.enter(second.id, 'address', 'http://a.example.org');
  await assert.rejects(a.check(second.id), /no_server/);
  assert.equal(web.hits('a.example.org/api/config'), 0);
  await a.enter(second.id, 'address', 'a.example.org/lovelace/0');
  assert.equal((await a.check(second.id))['status'], 'connected');
  await until('its lamp is there too', () => now(d).parts.length === 2);
  assert.equal((await tap(d, named(d, 'Attic'), 'power', 'on')).outcomes[0]?.result, 'confirmed');
  assert.equal(ha.entities.get('light.attic')?.state, 'on');
  // Where nothing speaks to things at home, their makers are not in the list.
  const services = (await a.list()).services.map((s) => s.id).filter((id) => id.startsWith('house_maker.'));
  for (const id of ['house_maker.hue', 'house_maker.shelly', 'house_maker.hass'])
    assert.equal(services.includes(id), isNearOpen(d), id);
  assert.equal(written(d).includes(TOKEN), false);
});
const isNearOpen = (d: WholeDaemon): boolean => d.host.port('house').isNearOpen;
