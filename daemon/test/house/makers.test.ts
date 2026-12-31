import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { FakeHass, FakeHue, FakeShelly, type Request, type Told } from '../../../fakes/house/index.ts';
import type { AskMaker, Coded, Wish } from '../../src/house/makers/coded.ts';
import { HASS, TEMPLATE } from '../../src/house/makers/hass.ts';
import { HUE } from '../../src/house/makers/hue.ts';
import { SHELLY } from '../../src/house/makers/shelly.ts';
import { SMARTTHINGS } from '../../src/house/makers/smartthings.ts';
import { codeIs } from '../support/temp-store.ts';
import { FakeSmartThings, idOf } from './support/fake-smartthings.ts';

/** What each request would change is asked as an act, and nothing else is: only a question is sent a second time. */
function asks(maker: Coded, of: { answer: (q: Request) => Told }, key?: string): AskMaker {
  const { header = '', value = '' } = maker.d.key ?? {};
  const headers = key === undefined ? {} : { [header.toLowerCase()]: value.replace('{key}', key) };
  return ({ method, path, json }, what) => {
    const reads =
      method === 'GET' || path === '/api/template' || /"method":"[^"]*Get/.test(JSON.stringify(json));
    assert.equal(what, reads ? 'question' : 'act', `${method} ${path}`);
    const text = json === undefined ? '' : JSON.stringify(json);
    return Promise.try(() => of.answer({ method, path, headers, text }));
  };
}
const wish = (ref: string, ability: Wish['ability'], value: Json, more: Partial<Wish> = {}): Wish => ({
  ...{ ref, ability, value, quiet: false, most: 50 },
  ...more,
});
const shown = (states: readonly { ability: string; value: Json }[]): JsonObject =>
  Object.fromEntries(states.map((s) => [s.ability, s.value]));

test('house.makers.hue: a key comes with the button, and lamps come with their rooms, their look and whether they answer', async () => {
  const bridge = new FakeHue();
  const desk = bridge.lamp('Desk lamp', { on: true, brightness: 40.2 });
  bridge.lamp('Lost lamp', { isThere: false });
  bridge.lamp('Fan plug', { isPlug: true, room: 'Hall' });
  const open = asks(HUE, bridge);
  assert.equal(await HUE.pressed?.(open), null, 'nobody has pressed it');
  bridge.isPressed = true;
  const key = (await HUE.pressed?.(open)) ?? assert.fail('no key');
  assert.ok(bridge.keys.has(key));
  assert.deepEqual(bridge.given, [{ username: key }], 'a key that nobody uses is not asked for');
  const ask = asks(HUE, bridge, key);
  const things = await HUE.list(ask);
  assert.deepEqual(
    things.map((x) => [x.name, x.kind, x.room, x.answers]),
    [
      ['Desk lamp', 'light', 'Study', true],
      ['Lost lamp', 'light', 'Study', false],
      ['Fan plug', 'plug', 'Hall', true],
    ],
  );
  assert.deepEqual(shown(things[0]?.states ?? []), { power: 'on', level: 40, white: 2732 });
  assert.deepEqual(things[1]?.states, [], 'what the bridge has kept of it is no word of the lamp');
  assert.deepEqual(things[2]?.abilities, ['power']);

  const does = async (ability: Wish['ability'], value: Json, more = {}): Promise<string> =>
    (await HUE.act(ask, wish(desk.id, ability, value, more))).result;
  desk.on = false;
  assert.equal(await does('level', 70, { quiet: true }), 'confirmed');
  assert.deepEqual([desk.on, desk.brightness], [false, 70], 'a scene sets a lamp that stays off');
  assert.equal(await does('level', 20), 'confirmed');
  assert.deepEqual([desk.on, desk.brightness], [true, 20]);
  // Each hue comes back as what was asked for, over the numbers of the bridge.
  for (const hue of [0, 40, 120, 200, 240, 300, 359])
    for (const saturation of [30, 100])
      assert.equal(await does('colour', { hue, saturation }), 'confirmed', `${hue} ${saturation}`);
  assert.equal(await does('white', 4000), 'confirmed');
  assert.deepEqual(desk.look, { mirek: 250 });
  assert.equal(await does('level', 0), 'confirmed');
  assert.deepEqual([desk.on, desk.brightness], [false, 20], 'it keeps its own brightness');
  const count = bridge.asked.length;
  assert.equal((await HUE.act(ask, wish('../device', 'power', 'on'))).result, 'refused');
  assert.equal(bridge.asked.length, count, 'a name of another form is not asked for');
  assert.equal((await HUE.act(ask, wish(idOf(1), 'power', 'on'))).result, 'refused', 'no such lamp');
  await assert.rejects(HUE.list(asks(HUE, bridge, 'another')), /expired/);
});

test('house.makers.shelly: each output is a thing, and what hangs on a relay is asked for before anybody moves it', async () => {
  const plug = new FakeShelly(
    'shellyplusplugs-1',
    'PlusPlugS',
    [{ sort: 'switch', name: null, status: { output: true, apower: 12.4 } }],
    'Kettle',
  );
  const [one, ...none] = await SHELLY.list(asks(SHELLY, plug));
  assert.deepEqual([one?.name, one?.kind, one?.unsaid, none.length], ['Kettle', 'plug', undefined, 0]);
  assert.deepEqual(shown(one?.states ?? []), { power: 'on', energy: { watts: 12 } });

  const box = new FakeShelly('shellypro-2', 'Pro3', [
    { sort: 'switch', name: 'Gate', status: { output: false } },
    { sort: 'switch', name: null, status: { output: false } },
    { sort: 'light', name: 'Hall light', status: { output: false, brightness: 30 } },
    { sort: 'cover', name: 'Blind', status: { state: 'closed', current_pos: 0 } },
  ]);
  const ask = asks(SHELLY, box);
  const all = await SHELLY.list(ask);
  assert.deepEqual(
    all.map((x) => [x.ref, x.name, x.kind, x.unsaid]),
    [
      ['shellypro-2/switch:0', 'Gate', 'switch', true],
      ['shellypro-2/switch:1', 'Shelly Pro3 2', 'switch', true],
      ['shellypro-2/light:0', 'Hall light', 'light', undefined],
      ['shellypro-2/cover:0', 'Blind', 'blind', true],
    ],
  );
  const does = async (ref: string, ability: Wish['ability'], value: Json, more = {}): Promise<string> =>
    (await SHELLY.act(ask, wish(`shellypro-2/${ref}`, ability, value, more))).result;
  assert.equal(await does('switch:1', 'power', 'on'), 'confirmed');
  assert.equal(await does('light:0', 'level', 60, { quiet: true }), 'confirmed');
  assert.equal(await does('light:0', 'level', 0), 'confirmed');
  assert.equal(await does('cover:0', 'cover', 40), 'sent', 'it is on its way');
  assert.equal(await does('cover:0', 'cover', 'stop'), 'confirmed');
  assert.deepEqual(box.acts, [
    'Switch.Set {"id":1,"on":true}',
    'Light.Set {"id":0,"brightness":60}',
    'Light.Set {"id":0,"on":false}',
    'Cover.GoToPosition {"id":0,"pos":40}',
    'Cover.Stop {"id":0}',
  ]);
  for (const ref of ['switch:9', 'switch:1/../x', 'script:1'])
    assert.equal(await does(ref, 'power', 'on'), 'refused', ref);
  const count = box.acts.length;
  const other = await SHELLY.act(ask, wish('shellypro-7/switch:1', 'power', 'on'));
  assert.equal(other.result, 'refused', 'another device has that address now');
  assert.equal(box.acts.length, count);
  box.isShut = true;
  await assert.rejects(SHELLY.list(ask), /expired/);
});

test('house.makers.hass: it passes on what is harmless and its cameras, and a lock, a door, a contact or an alarm stays there', async () => {
  const ha = new FakeHass();
  ha.tokens.add('token');
  ha.has(
    'light.desk',
    'on',
    {
      ...{ friendly_name: 'Desk', supported_color_modes: ['hs', 'color_temp'], color_mode: 'color_temp' },
      ...{ brightness: 128, color_temp_kelvin: 3000 },
    },
    'Study',
  );
  ha.has('switch.pump', 'off', { friendly_name: 'Pump' });
  ha.has('switch.tv', 'off', { friendly_name: 'TV plug', device_class: 'outlet' });
  ha.has('cover.blind', 'closed', { friendly_name: 'Blind', device_class: 'blind', current_position: 0 });
  ha.has('climate.hall', 'heat', { friendly_name: 'Hall', temperature: 68, current_temperature: 70 });
  ha.has('media_player.kitchen', 'paused', { friendly_name: 'Kitchen', volume_level: 0.2 });
  ha.has('light.gone', 'unavailable', { friendly_name: 'Gone', supported_color_modes: ['onoff'] });
  const kept = ['lock.front', 'alarm_control_panel.home', 'binary_sensor.door', 'script.all'];
  ha.has('camera.yard', 'idle', { friendly_name: 'Yard' });
  for (const id of kept) ha.has(id, 'on', { friendly_name: id });
  for (const device_class of ['garage', 'gate', 'door', null])
    ha.has(`cover.${device_class}`, 'closed', { device_class });
  ha.unit = '°F';
  const ask = asks(HASS, ha, 'token');
  const things = await HASS.list(ask);
  assert.deepEqual(
    things.map((x) => [x.ref, x.kind, x.unsaid ?? false, x.answers]),
    [
      ['light.desk', 'light', false, true],
      ['switch.pump', 'switch', true, true],
      ['switch.tv', 'plug', false, true],
      ['cover.blind', 'blind', false, true],
      ['climate.hall', 'thermostat', false, true],
      ['media_player.kitchen', 'speaker', false, true],
      ['light.gone', 'light', false, false],
      ['camera.yard', 'camera', false, true],
    ],
  );
  assert.deepEqual(
    [things[0]?.room, shown(things[0]?.states ?? [])],
    ['Study', { power: 'on', level: 50, white: 3000 }],
  );
  assert.deepEqual(shown(things[4]?.states ?? []), { target: 200, sensor: { temperature: 211 } });

  const act = (ref: string, ability: Wish['ability'], value: Json, more = {}) =>
    HASS.act(ask, wish(ref, ability, value, more));
  assert.equal((await act('light.desk', 'colour', { hue: 200, saturation: 80 })).result, 'confirmed');
  assert.equal((await act('light.desk', 'level', 0)).result, 'confirmed');
  assert.equal((await act('climate.hall', 'target', 210)).result, 'confirmed');
  assert.equal(ha.entities.get('climate.hall')?.attributes['temperature'], 70);
  assert.equal((await act('media_player.kitchen', 'media', { volume: 90 })).result, 'sent');
  assert.equal(
    ha.entities.get('media_player.kitchen')?.attributes['volume_level'],
    0.5,
    'no louder than allowed',
  );
  assert.equal((await act('cover.blind', 'cover', 100)).result, 'sent', 'it is on its way');
  assert.equal((await act('light.gone', 'power', 'on')).result, 'no_answer');
  const count = ha.acts.length;
  for (const id of [...kept, 'camera.yard', 'light.desk/../x', 'homeassistant.restart'])
    assert.equal((await act(id, 'power', 'on')).result, 'refused', id);
  assert.equal((await act('light.desk', 'level', 40, { quiet: true })).result, 'refused');
  assert.equal(ha.acts.length, count, 'nothing of these was asked');
  await assert.rejects(HASS.list(asks(HASS, ha, 'old')), /expired/);
  // What is not asked for does not leave their server: the list of all states would.
  assert.doesNotMatch(TEMPLATE, /lock|alarm|binary_sensor|person|device_tracker/);
});

test('house.makers.hass: a camera hands out one still, and one that is off or gone says nothing of the account', async () => {
  const ha = new FakeHass();
  ha.tokens.add('token');
  ha.has('camera.yard', 'idle', {});
  ha.has('camera.off', 'off', {});
  ha.has('camera.blank', 'idle', {});
  ha.stills.set('camera.yard', Buffer.from('a still'));
  const still = (ref: string, token = 'token') => HASS.still?.(asks(HASS, ha, token), ref);
  assert.equal(Buffer.from((await still('camera.yard')) ?? []).toString(), 'a still');
  for (const ref of ['camera.off', 'camera.blank', 'camera.gone'])
    await assert.rejects(Promise.resolve(still(ref)), codeIs('house_no_answer'), ref);
  await assert.rejects(Promise.resolve(still('camera.yard', 'old')), /expired/);
  const count = ha.looks.length;
  for (const ref of ['light.desk', 'camera.yard/../x', 'camera.Yard?x=1'])
    await assert.rejects(Promise.resolve(still(ref)), codeIs('house_refused'), ref);
  assert.equal(ha.looks.length, count, 'nothing of these was asked');
});

test('house.makers.smartthings: devices come in pages, a thing that opens a way or watches stays there, and a command is only sent', async () => {
  const cloud = new FakeSmartThings();
  cloud.tokens.add('token');
  cloud.rooms.set(idOf(800), 'Study');
  const at = (value: Json, timestamp = '2026-12-28T10:00:00Z') => ({ value, timestamp });
  const thing = (n: number, label: string, category: string, status: object, more = {}): void =>
    void cloud.things.push({
      ...{ deviceId: idOf(n), label, category, roomId: idOf(800), status: status as never },
      ...more,
    });
  thing(1, 'Lamp', 'Light', {
    ...{ switch: { switch: at('on') }, switchLevel: { level: at(30) } },
    colorControl: { hue: at(50, '2026-12-28T11:00:00Z'), saturation: at(80) },
    colorTemperature: { colorTemperature: at(3000) },
  });
  thing(2, 'Relay', 'Switch', { switch: { switch: at('off') } });
  thing(3, 'Front door', 'SmartLock', { lock: { lock: at('locked') }, switch: { switch: at('on') } });
  thing(4, 'Garage', 'GarageDoor', { doorControl: { door: at('closed') }, switch: { switch: at('on') } });
  thing(5, 'Hall heat', 'Thermostat', {
    thermostatHeatingSetpoint: { heatingSetpoint: { value: 68, unit: 'F' } },
    temperatureMeasurement: { temperature: { value: 70, unit: 'F' } },
  });
  thing(6, 'Off lamp', 'Light', { switch: { switch: at('on') } }, { isOffline: true });
  for (let n = 10; n < 60; n++) thing(n, `Plug ${n}`, 'SmartPlug', { switch: { switch: at('off') } });
  const ask = asks(SMARTTHINGS, cloud, 'token');
  const things = await SMARTTHINGS.list(ask);
  assert.deepEqual(
    things.slice(0, 4).map((x) => [x.name, x.kind, x.unsaid ?? false, x.room, x.answers]),
    [
      ['Lamp', 'light', false, 'Study', true],
      ['Relay', 'switch', true, 'Study', true],
      ['Hall heat', 'thermostat', false, 'Study', true],
      ['Off lamp', 'light', false, 'Study', false],
    ],
  );
  assert.equal(things.length, 54, 'also the second page');
  assert.deepEqual(shown(things[0]?.states ?? []), {
    ...{ power: 'on', level: 30, colour: { hue: 180, saturation: 80 } },
  });
  const act = async (n: number, ability: Wish['ability'], value: Json, more = {}): Promise<string> =>
    (await SMARTTHINGS.act(ask, wish(idOf(n), ability, value, more))).result;
  assert.equal(await act(1, 'level', 60), 'sent');
  assert.equal(await act(5, 'target', 210), 'sent');
  assert.equal(await act(1, 'level', 60, { quiet: true }), 'refused');
  assert.deepEqual(
    cloud.commands.map((c) => [c['command'], c['arguments']]),
    [
      ['setLevel', [60]],
      ['setHeatingSetpoint', [70]],
    ],
  );
  await assert.rejects(SMARTTHINGS.list(asks(SMARTTHINGS, cloud, 'old')), /expired/);
});
