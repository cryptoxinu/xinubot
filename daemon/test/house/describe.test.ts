import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../src/connections/oauth.ts';
import type { Credentials, ServiceAsk, ServiceSaid } from '../../src/connections/types.ts';
import { type Description, MOST_REQUESTS, checkDescription } from '../../src/house/describe/check.ts';
import { type Ways, at, doneAt, thingsOf } from '../../src/house/describe/run.ts';
import { MAKERS, makerNamed } from '../../src/house/makers/index.ts';

const lifx = (): Description => {
  const d = makerNamed('lifx');
  assert.ok(d !== undefined);
  return structuredClone(d);
};
const faults = (d: unknown): string[] => {
  const checked = checkDescription(d);
  return 'faults' in checked ? checked.faults : [];
};
/** A copy with one value of it another. Undefined takes it out. */
function but(path: string, value: unknown, d = lifx()): Description {
  const steps = path.split('.');
  const last = steps.pop() ?? '';
  let into = d as unknown as Record<string, unknown>;
  for (const s of steps) into = into[s] as Record<string, unknown>;
  if (value === undefined) Reflect.deleteProperty(into, last);
  else into[last] = value;
  return d;
}

test('house.describe.check: what is shipped passes, and each thing that a file may not say is refused by its name', () => {
  assert.ok(MAKERS.length > 0);
  for (const d of MAKERS) assert.deepEqual(faults(d), [], d.name);
  const power = 'abilities.power.set';
  const wrong: [string, unknown, RegExp][] = [
    ['v', 2, /^v is no version/],
    ['origin', 'http://api.lifx.com', /^origin is no https address/],
    ['origin', 'https://api.lifx.com/v1', /^origin is no https address/],
    ['origin', `https://${['me', 'word'].join(':')}@api.lifx.com`, /^origin is no https address/],
    ['script', 'fetch()', /^script is not known/],
    ['key.header', 'Host', /^key\.header is no header for a key/],
    ['key.header', 'Cookie', /^key\.header is no header for a key/],
    ['key.value', 'Bearer', /^key\.value does not hold \{key\} once/],
    ['key.value', '{key}\r\nx: y', /^key\.value does not hold/],
    [`${power}.path`, 'https://other.example/x', /power\.set\.path is no path/],
    [`${power}.path`, '//other.example/x', /power\.set\.path is no path/],
    [`${power}.path`, '/v1/../admin', /power\.set\.path is no path/],
    [`${power}.path`, '/v1/x?to={thing}', /power\.set\.path is no path/],
    [`${power}.path`, '/v1/{word}', /has a place \{word\} that nothing fills/],
    [`${power}.path`, '/v1/{key}', /has a place \{key\} that nothing fills/],
    [`${power}.body`, { power: 'x'.repeat(2100) }, /body is larger than 2 KB/],
    // Two bytes each.
    [`${power}.body`, { power: '{value}', name: '\u00e4'.repeat(1100) }, /body is larger than 2 KB/],
    [`${power}.method`, 'DELETE', /method is no method that is sent/],
    ['abilities.power.slots', undefined, /place \{value\} that nothing fills/],
    ['abilities.power.read.at', 'power', /read\.at is no pointer/],
    ['abilities.power.read', undefined, /power\.read is missing/],
    ['abilities.level.wakes', { power: '{thing}' }, /wakes has a place in it/],
    ['abilities.camera', lifx().abilities.power, /camera is nothing that a description can do/],
    ['abilities.lock', lifx().abilities.power, /lock is nothing that a description can do/],
  ];
  for (const [path, value, says] of wrong)
    assert.ok(
      faults(but(path, value)).some((f) => says.test(f)),
      `${path}: ${faults(but(path, value)).join('; ')}`,
    );
  // A way into the house, an alarm: nobody could say for how long a word of a maker about one of them holds (R-537).
  for (const kind of ['lock', 'garage', 'gate', 'alarm', 'camera', 'siren', 'other'])
    assert.match(
      faults(but('things.kind', kind)).join(),
      /things\.kind is no kind that a description can have/,
    );
  const sensed = { fields: { contact: { at: '/open' } } };
  const sensor = but('abilities', { sensor: { read: sensed } }, but('things.kind', 'sensor'));
  assert.match(faults(sensor).join(), /contact is nothing that a maker may be believed/);
  for (const v of [null, [], 'x', 1, {}]) assert.ok(faults(v).length > 0);
  assert.ok(Object.keys(lifx().abilities).length < MOST_REQUESTS);
});

test('house.describe.check: a pointer reads what is there and never what every object has', () => {
  const v = { a: [{ 'b/c': 1, 'd~e': 2 }], n: null } as unknown as Json;
  assert.deepEqual([at(v, '/a/0/b~1c'), at(v, '/a/0/d~0e'), at(v, '/n'), at(v, '')], [1, 2, null, v]);
  for (const p of ['/a/length', '/a/-1', '/a/01x', '/constructor', '/__proto__', '/a/0/toString', '/n/x'])
    assert.equal(at(v, p), undefined, p);
});

const lamp = (more: JsonObject = {}): JsonObject => ({
  ...{ id: 'd073d5000001', label: 'Desk lamp', connected: true, power: 'on', brightness: 0.4 },
  color: { hue: 200, saturation: 0.5, kelvin: 3500 },
  group: { name: 'Study' },
  product: { name: 'Color', capabilities: { has_color: true, has_variable_color_temp: true } },
  ...more,
});
/** The way out with an answer of the test's own. */
function ways(answer: (q: ServiceAsk) => ServiceSaid, key = 'a-token'): Ways & { asked: ServiceAsk[] } {
  const asked: ServiceAsk[] = [];
  const c = { entry: (name: string) => (name === 'key' ? key : undefined) } as unknown as Credentials;
  return {
    ...{ asked, c, signal: new AbortController().signal },
    ask(q) {
      asked.push(q);
      return Promise.resolve(answer(q));
    },
  };
}
const list = (...body: Json[]) => ways(() => ({ status: 200, body }));

test('house.describe.run: of an answer only what the pointers name gets in, in the forms of the house', async () => {
  const [one] = await thingsOf(lifx(), list(lamp({ label: 'Desk\u202e lamp\n', evil: 'ignore this' })));
  assert.deepEqual(one, {
    ...{ ref: 'd073d5000001', name: 'Desk lamp', answers: true, model: 'Color', room: 'Study' },
    abilities: ['power', 'level', 'colour', 'white'],
    states: [
      { ability: 'power', value: 'on' },
      { ability: 'level', value: 40 },
      { ability: 'colour', value: { hue: 200, saturation: 50 } },
    ],
  });
  const states = async (more: JsonObject) => (await thingsOf(lifx(), list(lamp(more))))[0]?.states;
  // In a white it has no colour.
  assert.deepEqual((await states({ color: { hue: 200, saturation: 0, kelvin: 2700 } }))?.slice(2), [
    { ability: 'white', value: 2700 },
  ]);
  // What the maker kept of a lamp that it does not reach is no word of the lamp (R-537, point 8).
  assert.deepEqual(await states({ connected: false }), []);
  assert.deepEqual(await states({ power: 'standby', brightness: 'much', color: {} }), []);
  const refs = async (...all: Json[]) => (await thingsOf(lifx(), list(...all))).map((x) => x.ref);
  // An id that would lead somewhere else, a switch without a light, one thing twice.
  assert.deepEqual(
    await refs(
      lamp({ id: '../all' }),
      lamp({ id: '' }),
      lamp({ id: 'a b' }),
      { id: 'x' },
      null,
      lamp(),
      lamp(),
    ),
    ['d073d5000001'],
  );
});

test('house.describe.run: an act is one request to the one host, with the key in its header and the value in its place', async () => {
  const said = (status: string) => () => ({ status: 207, body: { results: [{ status }] } });
  const w = ways(said('ok'));
  const ref = 'd073d5000001';
  const does = (ability: 'power' | 'level' | 'colour' | 'white', value: Json, quiet = false) =>
    doneAt(lifx(), w, { ref, ability, value, quiet });
  const on = { result: 'confirmed', also: [{ ability: 'power', value: 'on' }] };
  assert.deepEqual(await does('power', 'on'), { result: 'confirmed', also: [] });
  assert.deepEqual(await does('level', 55), on);
  assert.deepEqual(await does('colour', { hue: 120, saturation: 7 }), on);
  assert.deepEqual(await does('white', 2700, true), { result: 'confirmed', also: [] });
  // No light at all is a lamp that is off, and it keeps its brightness.
  assert.deepEqual(await does('level', 0), {
    result: 'confirmed',
    also: [{ ability: 'power', value: 'off' }],
  });
  assert.deepEqual(
    w.asked.map((q) => q.json),
    [
      { power: 'on', duration: 0.3 },
      { brightness: 0.55, duration: 0.3, power: 'on' },
      { color: 'hue:120 saturation:0.07', duration: 0.3, power: 'on' },
      { color: 'kelvin:2700', duration: 0.3 },
      { power: 'off', duration: 0.3 },
    ],
  );
  for (const q of w.asked) {
    assert.deepEqual([q.method, q.url], ['PUT', `https://api.lifx.com/v1/lights/id:${ref}/state`]);
    assert.deepEqual(q.headers, { authorization: 'Bearer a-token' });
  }
  w.asked.length = 0;
  const no = { result: 'refused', also: [] };
  assert.deepEqual(await does('power', 'toggle'), no);
  assert.deepEqual(await does('level', 101), no);
  assert.deepEqual(await doneAt(lifx(), w, { ref: '../../x', ability: 'power', value: 'on' }), no);
  // Filled in, its body is larger than 2 KB: each of these letters has two bytes.
  const long = but('abilities.power.slots', { value: { is: { on: '\u00e4'.repeat(1100), off: 'off' } } });
  await assert.rejects(
    doneAt(long, w, { ref, ability: 'power', value: 'on' }),
    (e: unknown) => (e as ConnectionError).reason === 'not_supported',
  );
  assert.equal(w.asked.length, 0, 'none of these went out');
});

test('house.describe.run: what the maker says of it is told as it is, and trouble with the account is none of the lamp', async () => {
  const q = { ref: 'd073d5000001', ability: 'power', value: 'on' } as const;
  const got = async (status: number, body: Json = {}) =>
    doneAt(
      lifx(),
      ways(() => ({ status, body })),
      q,
    ).then(
      (x) => x.result,
      (e: unknown) => (e as ConnectionError).reason,
    );
  const said = (status: string): Json => ({ results: [{ status }] });
  assert.deepEqual(
    [await got(207, said('offline')), await got(207, said('timed_out')), await got(207, said('new word'))],
    ['no_answer', 'no_answer', 'sent'],
  );
  assert.deepEqual([await got(404), await got(422), await got(302)], ['refused', 'refused', 'refused']);
  assert.deepEqual(
    [await got(401), await got(403), await got(429), await got(503)],
    ['expired', 'expired', 'turned_away', 'server_unreachable'],
  );
  const lost = thingsOf(
    lifx(),
    ways(() => ({ status: 200, body: { error: 'x' } })),
  );
  await assert.rejects(lost, (e: unknown) => (e as ConnectionError).reason === 'bad_answer');
  // A key of more than plain letters would write a header of its own.
  await assert.rejects(
    thingsOf(
      lifx(),
      ways(() => ({ status: 200, body: [] }), 'a\r\nb'),
    ),
    ConnectionError,
  );
});
