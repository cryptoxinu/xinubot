import assert from 'node:assert/strict';
import { type IncomingHttpHeaders, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, Json, JsonObject } from '@xinu/proto';
import type { Where } from '@xinu/proto/house';
import { sha256Hex } from '@xinu/proto/signing';
import { ConnectionError } from '../../src/connections/oauth.ts';
import { descriptorNow } from '../../src/connections/registry.ts';
import { Access } from '../../src/connections/renewal.ts';
import { findRow, insertRow } from '../../src/connections/rows.ts';
import type { Connections } from '../../src/connections/service.ts';
import type { ServiceAsk, ServiceSaid } from '../../src/connections/types.ts';
import { XinuError } from '../../src/errors.ts';
import { type NearAsk, driverOf } from '../../src/house/accounts.ts';
import { adoptFrom } from '../../src/house/adopting.ts';
import { houseCard } from '../../src/house/cards.ts';
import {
  digestOf,
  keepOwn,
  ownDescription,
  ownFrom,
  saidIn,
  textOfOwn,
} from '../../src/house/describe/own.ts';
import { type Ways, doneAt, thingsOf } from '../../src/house/describe/run.ts';
import { descriptionForm } from '../../src/house/describing.ts';
import { ByNear } from '../../src/house/near-way.ts';
import type { Why } from '../../src/house/near/wire.ts';
import { type Asked, type Home, Nears, givenUp } from '../../src/house/nears.ts';
import type { NearSide, Sign } from '../../src/house/ports.ts';
import { hasNearDevices, readPart } from '../../src/house/rows.ts';
import { simulatedNear } from '../../src/house/simulated-host.ts';
import { idMaker } from '../../src/ids.ts';
import { app } from '../support/connections-journey.ts';
import { until } from '../support/model-lab.ts';
import { tempStore } from '../support/temp-store.ts';
import { fakeHouse } from './support/fake-house.ts';
import { KEY, describe, keptIn, says, saysWhat, services, signs } from './support/own.ts';
import { act, now, withHouse } from './support/with-daemon.ts';

const MAC = 'aabbccddeeff';
const THING = `wled:${MAC}`;
const HOUR = 60 * 60_000;
/** As a bot writes it for one lamp that the house hears. */
const LAMP: JsonObject = {
  ...{ v: 1, slug: 'own_desk_lamp', name: 'Desk lamp', origin: `near:${THING}` },
  key: {
    ...{ label: 'Lamp key', removeBy: 'reset the lamp.' },
    ...{ header: 'X-Lamp-Key', value: '{key}' },
  },
  things: {
    request: { method: 'GET', path: '/json/info' },
    ...{ each: '', id: '/mac', name: '/name', kind: 'light' },
  },
  abilities: {
    power: {
      set: { method: 'PUT', path: '/json/state', body: { on: '{value}' } },
      slots: { value: { is: { on: true, off: false } } },
      answer: { at: '/success', is: { true: 'confirmed' } },
      read: { at: '/on', is: { true: 'on', false: 'off' } },
    },
  },
};
const but = (more: JsonObject): JsonObject => ({ ...LAMP, ...more });
const POWER = (LAMP['abilities'] as { power: JsonObject }).power;
const power = (more: JsonObject): JsonObject => but({ abilities: { power: { ...POWER, ...more } } });

test('house.near.text: the owner reads which thing it is and that its key goes unprotected, and signs just that', () => {
  const text = textOfOwn(ownDescription(LAMP));
  assert.match(text, /Desk lamp \(a thing in your home\)/);
  assert.match(text, /over your home network unprotected, and another program there can pretend/);
  assert.match(text, /never the password or a key of an account/);
  assert.equal(textOfOwn(ownFrom(text)), text);
  // A bot could give the name of one thing to another, so both stand there: what the thing says, and what the bot says.
  const boiler = textOfOwn(ownDescription(LAMP), 'Boiler "2"');
  assert.match(
    boiler,
    /announces itself as "Boiler '2'", of the type wled, with the name or number "aabbccddeeff"\.\n"Desk lamp" is what the bot calls it/,
  );
  assert.equal(saidIn(boiler), "Boiler '2'");
  assert.deepEqual(ownFrom(boiler), ownDescription(LAMP));
  assert.notEqual(digestOf(ownDescription(LAMP), 'Boiler'), digestOf(ownDescription(LAMP), 'Lamp'));
  // What stands over the field for the key is said by code.
  const label = 'Password of your account';
  const asks = ownDescription(but({ key: { ...(LAMP['key'] as JsonObject), label } }));
  assert.equal(asks.key?.label, 'Key of this one thing');

  const bare = Object.fromEntries(Object.entries(LAMP).filter(([k]) => k !== 'key'));
  const open = textOfOwn(ownDescription(bare));
  assert.match(open, /No key is asked for\. All of this goes over your home network unprotected/);
  assert.equal(textOfOwn(ownFrom(open)), open);
  // For a maker's host a key is needed, as before.
  assert.throws(() => ownDescription({ ...bare, origin: 'https://api.example.com' }), {
    message: /key is missing/,
  });
});

for (const older of [false, true])
  test(`house.near.text: saved names before quotation changes, kind shown: ${!older}`, () => {
    const d = ownDescription(but({ name: 'Desk: Lamp', origin: 'near:wled:Desk: Lamp' }));
    const current = textOfOwn(d, 'Desk: “Lamp”', older);
    const saved = current
      .replace('announces itself as "Desk \'Lamp\'"', 'announces itself as "Desk: “Lamp”"')
      .replace('name or number "Desk Lamp"', 'name or number "Desk: Lamp"')
      .replace('"Desk Lamp" is what', '"Desk: Lamp" is what');
    assert.match(saved, /announces itself as "Desk: “Lamp”"/);
    assert.deepEqual(ownFrom(saved), d);
    assert.deepEqual(ownFrom(current), d);
    for (const changed of [
      saved.replace('name or number "Desk: Lamp"', 'name or number "Desk Lamp"'),
      saved.replace('"Desk: Lamp" is what', '"Another" is what'),
      saved.replace('unprotected', 'protected'),
    ])
      assert.throws(() => ownFrom(changed), { code: 'approval_mismatch' });
  });

test('house.near.text: nothing in it names an address, a port or a host, in whatever form', () => {
  const set = (path: string, body: JsonObject = {}): JsonObject =>
    power({ set: { method: 'PUT', path, body: { on: '{value}', ...body } } });
  const four = [10, 0, 0, 1].join('.');
  for (const d of [
    ...[set(`/fetch/${four}`), set(`/fetch/${four}:80/x`), set('/a//b'), set('/to/167772161')],
    ...[set('/to/0x0a000001'), set('/to/fe80::1'), set('/to/hub.example/x'), set('/to/localhost')],
    ...[set('/to/hub:8080/x'), set('/x', { from: `http:${'/'}/${four}/` }), set('/x', { from: four })],
    ...[set('/x', { [four]: 1 }), set('/x', { from: ['hub', 'local'].join('.') })],
    power({ wakes: { from: four } }),
    power({ slots: { value: { is: { on: four, off: false } } } }),
    but({ things: { ...(LAMP['things'] as JsonObject), request: { method: 'GET', path: `/${four}` } } }),
    but({ key: { ...(LAMP['key'] as JsonObject), value: `${four} {key}` } }),
    ...[set('/to/2001:db8:0:0:0:0:0:1'), set('/to/hub.example.net'), set('/x', { from: 'hub.com' })],
    ...[
      set('/x', { from: 3_221_225_985 }),
      set('/x', { from: [10, 0, 0, 1] }),
      set('/x', { from: 'hub.net/a' }),
    ],
  ])
    assert.throws(() => ownDescription(d), XinuError, JSON.stringify(d));
  for (const origin of [
    ...['near:', 'near:wled', 'near:wled:', 'near:wled:a/b', 'near:wled:a\nb', 'near:WLED:a'],
    ...[`http:${'/'}/${four}`, `near:${'/'}/${four}`, `https:${'/'}/${four}`],
  ])
    assert.throws(() => ownDescription(but({ origin })), XinuError, origin);
  // Those that the program writes itself, or that would say how the rest is to be read.
  for (const header of ['Host', 'Content-Length', 'Expect', 'Trailer', 'TE'])
    assert.throws(
      () => ownDescription(but({ key: { ...(LAMP['key'] as JsonObject), header } })),
      XinuError,
      header,
    );
  // What a thing at home does have in its paths.
  for (const path of ['/rpc/Switch.Set', '/json/state', '/api/v1/light.json', '/relay/0'])
    assert.ok(ownDescription(set(path)), path);
  for (const body of [{ col: [255, 160, 0, 0] }, { col: 16_777_215 }, { ver: '1.2.3' }, { t: 0.5 }])
    assert.ok(ownDescription(set('/x', body)), JSON.stringify(body));
});

test('house.near.text: a place that is put together only out of its slots is not asked for', async () => {
  const d = ownDescription(
    power({
      set: { method: 'PUT', path: '/fetch', body: { on: '{value}', from: '{one}.{two}' } },
      slots: {
        ...{ value: { is: { on: true, off: false } } },
        ...{ one: { is: { on: '10.0', off: 'a' } }, two: { is: { on: '0.1', off: 'b' } } },
      },
    }),
  );
  const asked: string[] = [];
  const w = {
    ask: (q: ServiceAsk) => {
      asked.push(JSON.stringify(q.json));
      return Promise.resolve({ status: 200, body: { success: true } });
    },
    ...{ c: { entry: () => KEY } as unknown as Ways['c'], signal: new AbortController().signal },
  };
  const act = (value: string) => doneAt(d, w, { ref: MAC, ability: 'power', value });
  await assert.rejects(
    act('on'),
    (e: unknown) => e instanceof ConnectionError && e.reason === 'not_supported',
  );
  assert.deepEqual(asked, []);
  await act('off');
  assert.deepEqual(asked, ['{"on":false,"from":"a.b"}']);
});

test('house.near.text: a thing with more parts than a thing has is not taken in', async () => {
  const asks = (n: number) =>
    thingsOf(ownDescription(LAMP), {
      ask: () =>
        Promise.resolve({
          status: 200,
          body: Array.from({ length: n }, (_, i) => ({ mac: `part${i}`, name: 'Lamp', on: true })),
        }),
      ...{ c: { entry: () => KEY } as unknown as Ways['c'], signal: new AbortController().signal },
    });
  assert.equal((await asks(32)).length, 32);
  await assert.rejects(asks(33), (e: unknown) => e instanceof ConnectionError && e.reason === 'bad_answer');
});

test('house.near.text: a list with nothing in it is an answer, and one without a name in it is none', async () => {
  const asks = (body: Json) =>
    thingsOf(ownDescription(LAMP), {
      ask: () => Promise.resolve({ status: 200, body }),
      ...{ c: { entry: () => KEY } as unknown as Ways['c'], signal: new AbortController().signal },
    });
  assert.deepEqual(await asks([]), []);
  for (const body of [{}, [{}], [{ name: 'Lamp', on: true }], null, 'one moment'])
    await assert.rejects(
      asks(body),
      (e: unknown) => e instanceof ConnectionError && e.reason === 'bad_answer',
    );
});

test('house.near.text: one thing at home has one connector', (t) => {
  const { store } = tempStore(t);
  const keep = (d: JsonObject): void =>
    store.tx((x) => keepOwn(x, ownDescription(d), { action: 'act_1', now: 1, said: 'Lamp' }));
  keep(LAMP);
  keep(but({ name: 'Lamp on the desk' }));
  assert.throws(() => keep(but({ slug: 'own_other' })), { message: /take own_desk_lamp/ });
  keep(but({ slug: 'own_other', origin: 'near:wled:001122334455' }));
});

/** Things of Apple's home by the number of their kind: a door, a window, a sprinkler, a faucet and a shower among them. */
const MANY = {
  ...{ b: '2', g: '4', l: '6', a: '11', c: '17', p: '7' },
  ...{ d: '12', w: '13', s: '28', f: '29', h: '30' },
};
/** What nobody starts here. */
const NOBODY: NearSide = {
  start: () => assert.fail('nothing is asked before there is a connector'),
  stop: () => Promise.resolve(),
};

test('house.lifecycle.stands: moving directly between homes tells the connector pool to stop', async (t) => {
  const h = await fakeHouse(t, { near: NOBODY });
  h.store.tx((x) => h.house.confirm(x, 'other'));
  await h.house.find();
  const { mock } = t.mock.method(Nears.prototype, 'leaveAll');
  h.host.moves('home');
  assert.equal(mock.callCount(), 0);
  h.host.moves('other');
  await h.house.keeper.settle();
  assert.equal(h.house.keeper.reach, 'here');
  assert.equal(mock.callCount(), 1);
});

/** A lamp at home with an act on it that has gone out and is not answered yet. */
async function lampUnderWay(t: TestContext) {
  const h = await fakeHouse(t, {
    near: NOBODY,
    connections: () => assert.fail('the account is played here'),
  });
  const accounts = h.house.accounts ?? assert.fail('no maker accounts');
  t.mock.method(accounts, 'act', () =>
    Promise.resolve({ result: 'sent' as const, also: [], at: h.clock.now() }),
  );
  const looks = t.mock.method(accounts, 'lookAnew', () => undefined).mock;
  return { ...(await tappedLamp(h)), looks };
}
/** Puts the lamp into the house, with its connector and its account, and taps on it. */
async function tappedLamp(h: Awaited<ReturnType<typeof fakeHouse>>) {
  const newId = idMaker(h.clock);
  const account = newId('acc');
  const part = h.store.tx((x) => {
    const now = h.clock.now();
    const d = ownDescription(LAMP);
    keepOwn(x, d, { action: newId('act'), now, said: 'Lamp' });
    insertRow(x, h.clock, {
      ...{ id: account, space: 'personal', kind: 'house_maker', label: 'Lamp' },
      ...{ state: 'ok', config: {} },
      connection: { service: 'house_maker.own_desk_lamp', inForce: 1, since: now, deadlines: [] },
    });
    const { added } = adoptFrom(
      x,
      { account, driver: driverOf(d), maker: 'Lamp', limits: {}, kind: 'light', isNear: true },
      [{ ref: MAC, name: 'Lamp', abilities: ['power'], answers: true, states: [] }],
      { now, newId },
    );
    return added[0] ?? assert.fail('no lamp');
  });
  assert.equal(part.via?.isNear, true);
  await h.house.keeper.settle();
  const target = { part: part.id, ability: 'power', value: 'on' } as const;
  const tap = h.store.tx((x) => h.house.start(x, [target], 'you:dev_1'));
  await h.clock.advance(0);
  const isAsked = (): boolean => h.house.acts.isAsked(part.id, 'power');
  assert.equal(isAsked(), true);
  return { h, part, account, tap, isAsked };
}

test('house.lifecycle.away: a pending connector act survives program loss but ends on leaving home', async (t) => {
  const { h, tap, isAsked } = await lampUnderWay(t);
  h.host.dies();
  assert.equal(h.house.keeper.reach, 'lost');
  assert.equal(isAsked(), true);
  h.host.moves('cafe');
  assert.equal(isAsked(), false);
  assert.equal((await h.house.ended(tap))[0]?.result, 'no_answer');
});

test('house.lifecycle.unsure: home again after nobody knew the network, an act of before is over and its lamp is asked anew', async (t) => {
  const { h, part, account, looks, tap, isAsked } = await lampUnderWay(t);
  h.host.moves('unknown');
  assert.equal(isAsked(), true, 'nobody says that the server has left');
  assert.equal(looks.callCount(), 0);
  h.host.moves('home');
  assert.equal(isAsked(), false);
  assert.equal((await h.house.ended(tap))[0]?.result, 'no_answer');
  assert.equal(h.store.readTx((r) => readPart(r, part.id))?.reach, 'no_answer');
  assert.deepEqual(
    looks.calls.map((c) => c.arguments as unknown[]),
    [[[account]]],
  );
});

/** Connections as far as an act and a look need it. `key`: waited for before anybody has the key of the account. */
function played(key: { ready: Promise<void> }, synced: string[] = []) {
  const c = { entry: () => KEY };
  return {
    async use(_: string, __: string, fn: (c: unknown, s: AbortSignal) => Promise<unknown>) {
      await key.ready;
      return fn(c, new AbortController().signal);
    },
    noteSync: (id: string) => void synced.push(id),
    reportFailure: () => undefined,
  } as unknown as Connections;
}

test('house.lifecycle.key: an act whose key is still being fetched does not go out after leaving home and coming back', async (t) => {
  const sign: Sign = {
    type: 'wled',
    name: 'lamp',
    host: 'lamp',
    address: '192.0.2.20',
    port: 80,
    text: { mac: MAC },
  };
  let starts = 0;
  const near: NearSide = {
    start: () => {
      starts += 1;
      return Promise.reject(new Error('no program in this test'));
    },
    stop: () => Promise.resolve(),
  };
  const fetched = Promise.withResolvers<void>();
  const key = { ready: Promise.resolve() };
  const h = await fakeHouse(t, { near, connections: () => played(key) });
  h.isThere.push(sign);
  key.ready = fetched.promise;
  const { tap, isAsked } = await tappedLamp(h);
  // The look that comes with the return is of now, and would start a program too. Its key never comes.
  key.ready = new Promise(() => undefined);
  h.host.moves('unknown');
  h.host.moves('home');
  assert.equal(isAsked(), false);
  assert.equal((await h.house.ended(tap))[0]?.result, 'no_answer');
  fetched.resolve();
  for (let i = 0; i < 20; i++) await h.clock.advance(250);
  assert.equal(starts, 0, 'nobody waits for this act any more');
});

test('house.lifecycle.look: home again the lamp is really asked, also when a look of before has not ended', async (t) => {
  const looks: PromiseWithResolvers<ServiceSaid>[] = [];
  t.mock.method(ByNear.prototype, 'ask', (_: string, __: ServiceAsk, what: NearAsk) => {
    if (what === 'act') return new Promise(() => undefined);
    const look = Promise.withResolvers<ServiceSaid>();
    looks.push(look);
    return look.promise;
  });
  const h = await fakeHouse(t, { near: NOBODY, connections: () => played({ ready: Promise.resolve() }) });
  const { part, account } = await tappedLamp(h);
  const reach = () => h.store.readTx((r) => readPart(r, part.id))?.reach;
  // Right after a tap a thing may still tell its old value, and nothing that it says then is taken.
  await h.clock.advance(10_000);
  h.house.accounts?.refresh([account]);
  await until('the first look asks', () => looks.length === 1);
  h.host.moves('unknown');
  h.host.moves('home');
  await until('it is asked again', () => looks.length === 2);
  looks[1]?.resolve({ status: 200, body: { mac: MAC, name: 'Lamp', on: true } });
  await until('it is there again', () => reach() === 'ok');
  // The end of the look of before says nothing of now.
  looks[0]?.reject(givenUp());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reach(), 'ok');
});

test('house.lifecycle.sync: an answer that came after its account was paused is no sync of it', async (t) => {
  const looks: PromiseWithResolvers<ServiceSaid>[] = [];
  t.mock.method(ByNear.prototype, 'ask', (_: string, __: ServiceAsk, what: NearAsk) => {
    if (what === 'act') return new Promise(() => undefined);
    const look = Promise.withResolvers<ServiceSaid>();
    looks.push(look);
    return look.promise;
  });
  const synced: string[] = [];
  const h = await fakeHouse(t, {
    near: NOBODY,
    connections: () => played({ ready: Promise.resolve() }, synced),
  });
  const { account } = await tappedLamp(h);
  const accounts = h.house.accounts ?? assert.fail('no maker accounts');
  const answers = async (): Promise<void> => {
    const n = looks.length;
    const look = accounts.look(account);
    await until('it asks', () => looks.length === n + 1);
    if (n === 1) h.store.tx((x) => x.prepare('UPDATE accounts SET paused = 1 WHERE id = ?').run([account]));
    looks[n]?.resolve({ status: 200, body: { mac: MAC, name: 'Lamp', on: true } });
    await look;
  };
  await answers();
  assert.deepEqual(synced, [account]);
  await answers();
  assert.deepEqual(synced, [account], 'nobody has taken this answer');
});

test('house.near.may: no connector is for a hub, a lock, a thing of others or one that is not there alone', async (t) => {
  const h = await fakeHouse(t, { near: NOBODY });
  await h.house.find();
  const lamp: Sign = {
    ...{ type: 'wled', name: 'Boiler', host: 'boiler', address: '192.0.2.20', port: 80 },
    text: { mac: MAC },
  };
  const hap = (id: string, ci: string) => ({ type: 'apple_home', host: `h${id}`, text: { id, ci } });
  h.hears(lamp);
  h.hears({ type: 'wled', host: 'fan', name: 'fan' });
  for (const type of ['hue', 'home_assistant', 'lutron']) h.hears({ type, host: type, name: type });
  for (const [id, ci] of Object.entries(MANY)) h.hears(hap(id, ci));
  h.hears({ type: 'wled', host: 'long', name: 'x'.repeat(81) });
  await h.clock.advance(200);
  const why = (key: string): string => h.house.whyNoConnector(key) ?? 'it may';
  for (const good of [THING, 'wled:fan', 'apple_home:p']) assert.equal(why(good), 'it may', good);
  for (const hub of ['hue:hue', 'home_assistant:home_assistant', 'lutron:lutron', 'apple_home:b'])
    assert.match(why(hub), /this is a hub/, hub);
  for (const key of ['g', 'l', 'a', 'c', 'd', 'w', 's', 'f', 'h'])
    assert.match(why(`apple_home:${key}`), /of this kind/, key);
  assert.match(why(`wled:${'x'.repeat(81)}`), /longer than 80/);
  h.store.tx((x) => h.house.patchCandidate(x, 'wled:fan', { notMine: true }));
  assert.match(why('wled:fan'), /not theirs/);

  // It was heard, and that is not enough: it has to be there now, and alone.
  const asks = async (): Promise<unknown> => {
    const said = h.house.thingAtHome(THING);
    await h.clock.advance(3_000);
    return said;
  };
  assert.match(JSON.stringify(await asks()), /does not answer now/);
  h.isThere.push(lamp);
  assert.deepEqual(await asks(), { shown: 'Boiler' });
  h.isThere.push({ ...lamp, host: 'copy', address: '192.0.2.21' });
  assert.match(JSON.stringify(await asks()), /two things at home/);

  // From one home straight into another one, nothing that was heard counts any more.
  h.store.tx((x) => h.house.confirm(x, 'other home'));
  h.host.moves('other home');
  await h.clock.advance(1_000);
  assert.match(why(THING), /nothing at home/);
});

test('house.near.may: where such a connector cannot be signed, no bot is taught to write one', () => {
  assert.doesNotMatch(JSON.stringify(descriptionForm(false)), /near:/);
  assert.match(JSON.stringify(descriptionForm(true)), /near:wled/);
});

const here = (address: string): Where => ({ found: 'here', address, port: 80, interface: 'en0' });
/** The way to a thing whose process this test plays. */
function way(t: TestContext) {
  const temp = tempStore(t);
  const { store, clock } = temp;
  const threadId = temp.thread({ space: 'personal' });
  const told: string[] = [];
  const sent: { port: number; q: Asked }[] = [];
  const s = {
    /** Where the thing is at each look, in order; the last one stays. */
    places: [here('192.0.2.20')],
    /** What comes back, in order; the last one stays. */
    answers: ['{}'],
    /** The address that each look knew. */
    knew: [] as (string | null)[],
    ...{ mark: 'home', turn: 0 },
    canTell: true,
    /** Waited for before the program of the thing is there, and how often somebody did. */
    ...{ slot: Promise.resolve(), waits: 0 },
    /** Waited for before a look or an answer is over. */
    look: Promise.resolve(),
    answer: Promise.resolve(),
    left: 0,
  };
  const nextOf = <T>(all: T[]): T =>
    (all.length > 1 ? all.shift() : all[0]) ?? assert.fail('nothing is left');
  const nears: Pick<Nears, 'ask' | 'leave' | 'leaveAll'> = {
    async ask(_, { port, signal, last }, q) {
      s.waits += 1;
      await s.slot;
      // As the real one does: what is given up before it is written is not written, and the last word comes right before.
      if (signal?.aborted === true) throw givenUp();
      if (last() === 'again') return 'again';
      sent.push({ port, q });
      await s.answer;
      const next = nextOf(s.answers);
      return /^[a-z]+_[a-z_]+$|^router$/.test(next)
        ? { id: 1, failed: next as Why }
        : { id: 1, status: 200, type: '', body: Buffer.from(next).toString('base64') };
    },
    leave: () => Promise.resolve(void (s.left += 1)),
    leaveAll: () => Promise.resolve(),
  };
  const home = (): Home => ({ mark: s.mark, turn: s.turn });
  const by = new ByNear({
    ...{ nears, clock, tx: (fn) => store.tx(fn), read: (fn) => store.readTx(fn), home },
    where: async (_, known) => {
      s.knew.push(known);
      await s.look;
      return nextOf(s.places);
    },
    tell: (_, line) => s.canTell && told.push(line) > 0,
    askOwner: (x, line) => {
      const card = houseCard(x, { line, parts: [], ask: { kind: 'do', parts: [], set: [] } });
      return x.putCard({ kind: 'house', threadId, createdBy: 'engine', ...card });
    },
  });
  const ask = (
    more: Partial<ServiceAsk> = {},
    what: NearAsk = 'question',
    until = clock.elapsed() + 60_000,
  ) => {
    const q = { url: 'http://home.invalid/json/info', headers: { 'x-lamp-key': KEY }, ...more };
    return by.ask(THING, q, what, until, home());
  };
  /** The cards that ask the owner, with their state. */
  const cards = () =>
    store
      .readTx((r) => r.prepare('SELECT id, state, body FROM cards ORDER BY rowid').all([]))
      .map((c) => ({ id: String(c['id']), state: String(c['state']), body: String(c['body']) }));
  /** As a tap on the card does it: the card closes, and the answer counts. */
  const says = (isYes: boolean): string | null => {
    const { id } = cards().at(-1) ?? assert.fail('there is no card');
    return store.tx((x) => {
      const line = by.answered(x, id, isYes);
      x.updateCard(id, { state: 'resolved', resolvedBy: null });
      return line;
    });
  };
  const at = (): string[] => sent.map((x) => x.q.address);
  return { ...{ s, by, clock, told, sent, at, ask, store, cards, says } };
}
/** And nothing in it that a thing said of itself: a bot may read it. */
const isRefused = (e: unknown): boolean =>
  e instanceof XinuError && e.code === 'house_refused' && !e.message.includes(MAC);
const isSilent = (e: unknown): boolean => e instanceof XinuError && e.code === 'house_no_answer';

test('house.near.way: a thing is looked for before each request, and asked with no more than its connector says', async (t) => {
  const { s, sent, ask, told } = way(t);
  s.answers = ['{"on":true}'];
  assert.deepEqual(await ask(), { status: 200, body: { on: true } });
  await ask({ method: 'PUT', url: 'http://home.invalid/json/state', json: { on: false } }, 'act');
  // The first time nothing is known, and from then on the address that has answered.
  assert.deepEqual(s.knew, [null, sha256Hex('192.0.2.20')]);
  assert.equal(sent[0]?.q.ms, 3_000, 'a question leaves time for a second one');
  assert.deepEqual(sent[1], {
    port: 80,
    q: {
      ...{ address: '192.0.2.20', interface: 'en0', method: 'PUT', path: '/json/state' },
      headers: [
        ['x-lamp-key', KEY],
        ['content-type', 'application/json'],
      ],
      body: Buffer.from('{"on":false}').toString('base64'),
    },
  });
  // Also without a key, and however soon it is.
  await ask({ headers: {} });
  assert.equal(s.knew.length, 3);
  s.answers = ['ok'];
  assert.equal((await ask()).body, 'ok', 'a bare word');
  assert.deepEqual(told, []);
  await assert.rejects(ask({ headers: { 'x-lamp-key': 'two\nlines' } }), ConnectionError);
  assert.equal(sent.length, 4, 'what the program would not take is not given to it');
});

test('house.near.way: two with one name, a router, this Mac and an unknown router are refused, and the owner hears it once', async (t) => {
  const { s, clock, told, sent, ask } = way(t);
  s.places = [{ found: 'twice' }];
  s.canTell = false;
  await assert.rejects(ask(), isRefused);
  s.canTell = true;
  await assert.rejects(ask(), isRefused);
  await assert.rejects(ask(), isRefused);
  assert.equal(sent.length, 0);
  assert.equal(told.length, 1, 'what could not be said is said the next time, and then once');
  assert.match(told[0] ?? '', /Two things at home call themselves "aabbccddeeff"/);
  await clock.advance(3_600_000);
  await assert.rejects(ask(), isRefused);
  assert.equal(told.length, 2);
  s.places = [here('fe80::20%en0')];
  await assert.rejects(ask(), isRefused);
  assert.equal(sent.length, 0, 'the profile of the program has no way over IPv6');
  assert.match(told.at(-1) ?? '', /only be reached over IPv6/);
  s.places = [here('192.0.2.20')];
  for (const [why, line] of [
    ['router', /address of your router/],
    ['this_mac', /address of this Mac/],
    ['ways_unknown', /cannot tell which address is your router/],
    ['not_home', /outside of your home network/],
  ] as const) {
    s.answers = [why];
    const before: number = told.length;
    await assert.rejects(ask(), isRefused);
    await assert.rejects(ask(), isRefused);
    assert.equal(told.length, before + 1, why);
    assert.match(told.at(-1) ?? '', line);
    assert.doesNotMatch(told.at(-1) ?? '', /192\.0\.2/);
  }
});

test('house.near.way: a question that nobody answered is asked once more, also the very first one, and an act never is', async (t) => {
  const { s, at, ask, told } = way(t);
  const bare = { headers: {} };
  s.answers = ['no_answer', '{"on":true}'];
  assert.deepEqual((await ask(bare)).body, { on: true });
  // It has moved between the two.
  s.answers = ['no_answer', '{"on":false}'];
  s.places = [here('192.0.2.20'), here('192.0.2.30')];
  assert.deepEqual((await ask(bare)).body, { on: false });
  assert.deepEqual(at(), ['192.0.2.20', '192.0.2.20', '192.0.2.20', '192.0.2.30']);
  assert.equal(told.length, 1, 'without a key nothing waits, and the owner hears of it');
  assert.match(told[0] ?? '', /has another address in your home now/);

  s.answers = ['no_answer'];
  await assert.rejects(ask(bare), isSilent);
  assert.equal(at().length, 6);
  // Some things are switched with a GET. It may have arrived.
  for (const method of ['GET', 'PUT', 'POST'] as const)
    await assert.rejects(ask({ ...bare, method }, 'act'), isSilent);
  assert.equal(at().length, 9);
  s.places = [{ found: 'none' }];
  await assert.rejects(ask(bare), isSilent);
  assert.equal(at().length, 9);
});

test('house.near.moves: a key goes to another address only after a yes, which is asked for once and counts for that address', async (t) => {
  const { s, clock, at, ask, told, cards, says, by, store } = way(t);
  await ask();
  s.places = [here('192.0.2.30')];
  await assert.rejects(ask(), isRefused);
  await assert.rejects(ask({}, 'act'), isRefused);
  assert.deepEqual(at(), ['192.0.2.20']);
  assert.deepEqual(
    cards().map((c) => c.state),
    ['open'],
  );
  assert.match(cards()[0]?.body ?? '', /answers at another address in your home now/);
  assert.equal(
    store.tx((x) => by.answered(x, 'crd_other', true)),
    null,
    'another card asked something else',
  );
  assert.match(says(true) ?? '', /at its new address/);
  await ask();
  assert.deepEqual(at(), ['192.0.2.20', '192.0.2.30']);

  // While the question for one address is open it goes to a third. The first question means nothing any more.
  await clock.advance(HOUR);
  s.places = [here('192.0.2.40')];
  await assert.rejects(ask(), isRefused);
  await clock.advance(HOUR);
  s.places = [here('192.0.2.50')];
  await assert.rejects(ask(), isRefused);
  assert.deepEqual(
    cards().map((c) => c.state),
    ['resolved', 'superseded', 'open'],
  );
  assert.match(says(false) ?? '', /nothing at that address/);
  await clock.advance(23 * HOUR);
  await assert.rejects(ask(), isRefused);
  assert.equal(cards().length, 3, 'after a no it is not asked again on that day');
  await clock.advance(HOUR);
  await assert.rejects(ask(), isRefused);
  assert.equal(cards().length, 4);
  // It is back where it was, so there is nothing to ask.
  s.places = [here('192.0.2.30')];
  await ask();
  assert.equal(cards().at(-1)?.state, 'superseded');
  assert.deepEqual([at().length, told], [3, []]);
});

test('house.near.moves: an address that goes to and fro asks once an hour, and each no counts for its own address', async (t) => {
  const { s, clock, at, ask, cards, says } = way(t);
  const isAt = async (n: number): Promise<number> => {
    s.places = [here(`192.0.2.${n}`)];
    await assert.rejects(ask(), isRefused);
    return cards().length;
  };
  await ask();
  for (let i = 0; i < 10; i++) for (const n of [30, 40]) assert.equal(await isAt(n), 1);
  says(false);
  await clock.advance(HOUR);
  assert.equal(await isAt(30), 1, 'it was refused');
  assert.equal(await isAt(40), 2);
  says(false);
  await clock.advance(HOUR);
  for (const n of [30, 40, 30]) assert.equal(await isAt(n), 2, 'both were refused, whichever came last');
  assert.equal(await isAt(50), 3);
  assert.deepEqual(at(), ['192.0.2.20']);
});

test('house.near.moves: an address counts as its own once it was given the key, and with its connector all of it goes', async (t) => {
  const { s, at, ask, by, store, cards } = way(t);
  const rows = () =>
    store.readTx((r) => r.prepare("SELECT value FROM meta WHERE key GLOB 'house_near:*'").all([]));
  // The program has sent nothing there, so nobody has the key.
  s.answers = ['router'];
  await assert.rejects(ask(), isRefused);
  s.answers = ['no_answer'];
  s.places = [here('192.0.2.30')];
  await assert.rejects(ask({}, 'act'), isSilent);
  assert.deepEqual(at(), ['192.0.2.20', '192.0.2.30']);
  // It said nothing, and has the key all the same.
  s.answers = ['{}'];
  s.places = [here('192.0.2.40')];
  await assert.rejects(ask(), isRefused);
  assert.deepEqual([at().length, cards().length], [2, 1]);
  assert.equal(rows().length, 1);
  assert.doesNotMatch(JSON.stringify(rows()), /192\.0\.2/, 'the address itself is kept nowhere');
  // One that is under way when its connector goes writes nothing of it any more.
  const go = Promise.withResolvers<void>();
  [s.places, s.answer] = [[here('192.0.2.30')], go.promise];
  const last = assert.rejects(ask(), isSilent);
  await until('it is asked', () => at().length === 3);
  store.tx((x) => by.leave(x, THING));
  go.resolve();
  await last;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(rows().length, 0);
  assert.equal(cards().at(-1)?.state, 'superseded');
});

test('house.near.moves: each of many refused addresses is known for all of its day', async (t) => {
  const { s, clock, ask, cards, says } = way(t);
  const isAt = async (n: number): Promise<number> => {
    s.places = [here(`192.0.2.${n}`)];
    await assert.rejects(ask(), isRefused);
    return cards().length;
  };
  await ask();
  for (let n = 1; n <= 23; n++) {
    assert.equal(await isAt(100 + n), n);
    says(false);
    await clock.advance(HOUR);
  }
  for (let n = 1; n <= 23; n++) assert.equal(await isAt(100 + n), 23, `address ${n} was refused today`);
  await clock.advance(HOUR);
  assert.equal(await isAt(101), 24, 'its day is over');
});

test('house.near.moves: what is kept of an address and cannot be read stops nothing, and the owner is asked anew', async (t) => {
  const row = { is: sha256Hex('192.0.2.20'), ask: null, no: [] };
  for (const kept of [
    ...[JSON.stringify(row), '{"homes":', 'null', '[]', '{"homes":[]}'],
    JSON.stringify({ homes: { [sha256Hex('home').slice(0, 16)]: row } }),
  ])
    await t.test(kept.slice(0, 24), async (own) => {
      const { at, ask, by, store, cards, says } = way(own);
      const put = (): void =>
        store.tx((x) => {
          x.prepare('INSERT OR REPLACE INTO meta (key, value, created_at) VALUES (?, ?, 1)').run([
            ...[`house_near:${THING}`, kept],
          ]);
        });
      put();
      // Nobody can say where it was, so its key goes nowhere before a yes.
      await assert.rejects(ask(), isRefused);
      assert.deepEqual([at(), cards().length], [[], 1]);
      says(true);
      await ask();
      assert.deepEqual(at(), ['192.0.2.20']);
      put();
      assert.equal(
        store.tx((x) => by.answered(x, 'crd_other', true)),
        null,
      );
      store.tx((x) => by.leave(x, THING));
      const rest = store.readTx((r) =>
        r.prepare("SELECT key FROM meta WHERE key GLOB 'house_near:*'").all([]),
      );
      assert.deepEqual(rest, []);
    });
});

test('house.near.moves: of two first requests that heard two addresses only one gives the key away', async (t) => {
  const { s, at, ask, cards } = way(t);
  s.places = [here('192.0.2.20'), here('192.0.2.30')];
  const [first, second] = [ask({}, 'act'), assert.rejects(ask({}, 'act'), isRefused)];
  await Promise.all([first, second]);
  assert.deepEqual([at(), cards().length], [['192.0.2.20'], 1]);
});

test('house.near.moves: a second home knows nothing of the first, where the same numbers are another device', async (t) => {
  const { s, at, ask, cards } = way(t);
  await ask();
  [s.mark, s.turn] = ['other home', 1];
  s.places = [here('192.0.2.30')];
  await ask();
  [s.mark, s.turn] = ['home', 2];
  await assert.rejects(ask(), isRefused);
  s.places = [here('192.0.2.20')];
  await ask();
  assert.deepEqual(s.knew, [null, null, sha256Hex('192.0.2.20'), sha256Hex('192.0.2.20')]);
  assert.deepEqual([at(), cards().length], [['192.0.2.20', '192.0.2.30', '192.0.2.20'], 1]);
});

test('house.near.moves: when nothing of what is kept can be read, each home waits for a yes of its own', async (t) => {
  const { s, clock, at, ask, store, cards, says } = way(t);
  store.tx((x) => {
    x.prepare('INSERT INTO meta (key, value, created_at) VALUES (?, ?, 1)').run([`house_near:${THING}`, '{']);
  });
  await assert.rejects(ask(), isRefused);
  says(true);
  await ask();
  [s.mark, s.turn] = ['other home', 1];
  await clock.advance(HOUR);
  await assert.rejects(ask(), isRefused);
  assert.deepEqual([at(), cards().length], [['192.0.2.20'], 2]);
  says(true);
  await ask();
  [s.mark, s.turn] = ['home', 2];
  await ask();
  assert.deepEqual([at().length, cards().length], [3, 2], 'each of them is known now');
});

test('house.near.moves: of one thing there is one question an hour, in however many homes it moves', async (t) => {
  const { s, clock, at, ask, cards } = way(t);
  const isIn = async (mark: string, n: number): Promise<void> => {
    [s.mark, s.turn, s.places] = [mark, s.turn + 1, [here(`192.0.2.${n}`)]];
    await ask();
  };
  await isIn('home', 20);
  await isIn('other home', 30);
  await assert.rejects(isIn('home', 40), isRefused);
  assert.equal(cards().length, 1);
  await clock.advance(HOUR - 1);
  await assert.rejects(isIn('other home', 50), isRefused);
  assert.equal(cards().length, 1);
  await clock.advance(1);
  await assert.rejects(isIn('other home', 50), isRefused);
  assert.equal(cards().length, 2);
  assert.deepEqual(at(), ['192.0.2.20', '192.0.2.30']);
});

test('house.near.moves: that a thing without a key has moved is said as soon as it can be, and once', async (t) => {
  const { s, ask, told } = way(t);
  await ask({ headers: {} });
  s.places = [here('192.0.2.30')];
  s.canTell = false;
  await ask({ headers: {} });
  s.canTell = true;
  await ask({ headers: {} });
  await ask({ headers: {} });
  assert.equal(told.length, 1);
  assert.match(told[0] ?? '', /has another address in your home now/);
});

test('house.near.way: whoever asked has one time for all of it, and in another network nothing of it goes on', async (t) => {
  const { s, clock, at, ask } = way(t);
  const by = (ms: number): number => clock.elapsed() + ms;
  await assert.rejects(ask({}, 'act', by(0)), isSilent);
  assert.equal(s.knew.length, 0, 'it is not even looked for');
  const hold = () => {
    const look = Promise.withResolvers<void>();
    s.look = look.promise;
    return look;
  };
  let look = hold();
  const late = assert.rejects(ask({}, 'act', by(3_000)), isSilent);
  await clock.advance(3_000);
  look.resolve();
  await late;
  // Away and home again while it was looked for: what was heard is of before.
  look = hold();
  const gone = assert.rejects(ask({}, 'act'), (e: XinuError) => e.code === 'house_away');
  s.turn += 2;
  look.resolve();
  await gone;
  assert.deepEqual(at(), []);
});

test('house.near.way: when its program took long to start, the thing is looked for again before the key goes out', async (t) => {
  const { s, clock, at, ask, cards } = way(t);
  await ask();
  const slot = Promise.withResolvers<void>();
  s.slot = slot.promise;
  const moved = assert.rejects(ask({}, 'act'), isRefused);
  await until('it waits for its program', () => s.waits === 2);
  await clock.advance(2_001);
  s.places = [here('192.0.2.30')];
  slot.resolve();
  await moved;
  assert.deepEqual([at(), cards().length, s.knew.length], [['192.0.2.20'], 1, 3]);
});

test('house.near.way: a pause and who waits no longer stop what has not gone out, also while the thing is looked for', async (t) => {
  const { s, at, ask, by } = way(t);
  await assert.rejects(ask({ signal: AbortSignal.abort() }), isSilent);
  const looked = Promise.withResolvers<void>();
  s.look = looked.promise;
  const over = new AbortController();
  const gone = [
    assert.rejects(ask({}, 'act'), isSilent),
    assert.rejects(ask({ signal: over.signal }, 'act'), isSilent),
  ];
  over.abort();
  await gone[1];
  await by.stop(THING);
  looked.resolve();
  await Promise.all(gone);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([at(), s.left], [[], 1]);
  // What comes after it goes out.
  await ask({}, 'act');
  assert.equal(at().length, 1);
});

test('house.near.way: what waited behind another request is looked for once more, and sent in its order', async (t) => {
  const { s, clock, at, sent, ask } = way(t);
  const go = Promise.withResolvers<void>();
  s.answer = go.promise;
  const url = (n: number) => ({ url: `http://home.invalid/${n}`, headers: {} });
  const all = [ask(url(1), 'act'), ask(url(2), 'act')];
  await until('the first is asked', () => at().length === 1 && s.knew.length === 2);
  await clock.advance(2_001);
  s.places = [here('192.0.2.30')];
  go.resolve();
  await Promise.all(all);
  assert.equal(s.knew.length, 3);
  assert.deepEqual(
    sent.map(({ q }) => [q.path, q.address]),
    [
      ['/1', '192.0.2.20'],
      ['/2', '192.0.2.30'],
    ],
  );
});

/** The lamp itself: what it was sent, and what it is. */
async function lampAtHome(t: TestContext) {
  const lamp = {
    ...{ on: false, asked: [] as { line: string; headers: IncomingHttpHeaders }[], port: 0 },
    /** Another one stands at its address when this is another. */
    mac: MAC,
    /** It has power again, and this is all that it gives yet. */
    starting: null as string | null,
  };
  const server = createServer((q, r) => {
    let body = '';
    q.on('data', (d: Buffer) => (body += d.toString()));
    q.on('end', () => {
      lamp.asked.push({ line: `${q.method} ${q.url}`, headers: q.headers });
      if (q.headers['x-lamp-key'] !== KEY) return void r.writeHead(401).end();
      if (lamp.starting !== null) return void r.writeHead(200).end(lamp.starting);
      if (q.method === 'PUT') lamp.on = (JSON.parse(body) as { on: boolean }).on;
      const said = q.method === 'PUT' ? { success: true } : { mac: lamp.mac, name: 'Desk lamp', on: lamp.on };
      r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(said));
    });
  });
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  lamp.port = (server.address() as AddressInfo).port;
  return lamp;
}

/** The house hears the lamp, and a bot has described it: what the owner may sign now waits for them. */
async function described(t: TestContext, near?: NearSide) {
  const lamp = await lampAtHome(t);
  const { d, home, leaves, comes } = await withHouse(t, [describe(LAMP), says('It is described.')], near);
  const sign = { type: '_wled._tcp', name: 'lamp', host: 'lamp', port: lamp.port, text: { mac: MAC } };
  const whyNot = (): string | null => d.host.port('house').whyNoConnector(THING);
  assert.match(whyNot() ?? '', /nothing at home/, 'nobody says this of itself yet');
  home.others.add(sign);
  await d.host.port('house').find();
  await until('the lamp is heard', () => now(d).candidates.some((c) => c.key === THING));
  assert.equal(whyNot(), null);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'I have a lamp on my desk.'), 'needs_owner', d.lines.slice(-8).join(''));
  const tap = async (value: string): Promise<string | undefined> => {
    const part = now(d).parts[0]?.id ?? assert.fail('there is no lamp');
    const said = await act<HouseActAnswer>(d, { part, ability: 'power', value, tTap: Date.now() });
    return said.outcomes[0]?.result;
  };
  return { ...{ d, home, leaves, comes, lamp, sign, tap }, a: app(d.phone) };
}
/** The same, signed and with its key, and with the number of programs that run for it. */
async function connectedLamp(t: TestContext) {
  const side = simulatedNear();
  const running = new Set<number>();
  /** Waited for before a program starts, and how many wait for it. */
  const starts = { before: Promise.resolve(), waiting: 0 };
  const near: NearSide = {
    async start(slot, port, mark) {
      starts.waiting += 1;
      await starts.before;
      starts.waiting -= 1;
      const channel = await side.start(slot, port, mark);
      running.add(slot);
      channel.onEnd(() => void running.delete(slot));
      return channel;
    },
    stop: (slot) => side.stop(slot),
  };
  const x = await described(t, near);
  await signs(x.d);
  const { id } = await x.a.add('house_maker.own_desk_lamp', 'personal');
  await x.a.enter(id, 'key', KEY);
  assert.equal((await x.a.check(id))['status'], 'connected', x.d.lines.slice(-8).join(''));
  await until('it is in the house', () => now(x.d).parts.length === 1);
  const part = now(x.d).parts[0]?.id ?? assert.fail('there is no lamp');
  /** What the house knows of it, without a look. */
  const reach = (): string | undefined => now(x.d).parts.find((p) => p.id === part)?.reach;
  const reads = () => x.d.phone.change('POST', '/house/read', { part }).catch(() => undefined);
  return { ...x, id, running, starts, part, reach, reads };
}

test('daemon.house_near: a bot describes one lamp at home, the owner signs, types its key and switches it (R-631)', async (t) => {
  const { d, home, leaves, lamp, sign, tap, a } = await described(t);
  await signs(d);
  const [kept] = d.rows("SELECT value FROM meta WHERE key GLOB 'house_connector:*'");
  assert.match(String(kept?.['value']), /In your home it announces itself as \\"lamp\\"/);
  const { id } = await a.add('house_maker.own_desk_lamp', 'personal');
  await a.enter(id, 'key', KEY);
  assert.equal(lamp.asked.length, 0, 'nothing is asked before the owner has tried it');

  // While a second one says the same of itself, neither gets the key.
  const twin = { ...sign, name: 'other', host: 'other', address: '127.0.0.2' };
  home.others.add(twin);
  await a.check(id).catch(() => undefined);
  assert.notEqual((await a.view(id))?.words, 'working');
  assert.equal(lamp.asked.length, 0);
  // The key that was typed waits: that nothing was asked says nothing of it.
  home.others.vanish(twin);
  assert.equal((await a.check(id))['status'], 'connected', d.lines.slice(-8).join(''));
  await until('it is in the house', () => now(d).parts.length === 1);
  // It announces nothing of what it moves, so the word of the bot is all there is.
  const asked = lamp.asked.length;
  assert.deepEqual([await tap('on'), lamp.asked.length], ['refused', asked]);
  await saysWhat(d);
  assert.equal(lamp.asked[0]?.headers.host, `127.0.0.1:${lamp.port}`);
  assert.equal(now(d).parts[0]?.name, 'Desk lamp');
  assert.equal(d.store.readTx(hasNearDevices), true, 'for this one the house goes on listening');
  const row = d.store.readTx((r) => findRow(r, id)) ?? assert.fail('it has no row');
  assert.equal(descriptorNow(row)?.isOftenOff, true, 'without power it needs no sign-in');
  assert.equal(await tap('on'), 'confirmed');
  assert.equal(lamp.on, true);

  // As if it had been at another address until now: whoever has its name would get its key.
  d.store.tx((x) =>
    x
      .prepare('UPDATE meta SET value = replace(value, ?1, ?2) WHERE key = ?3')
      .run([sha256Hex('127.0.0.1'), 'elsewhere', `house_near:${THING}`]),
  );
  const before = lamp.asked.length;
  assert.notEqual(await tap('off'), 'confirmed');
  assert.deepEqual([lamp.asked.length, lamp.on], [before, true]);
  const asks = d
    .rows("SELECT id, body FROM cards WHERE kind = 'house' AND state = 'open'")
    .filter((c) => String(c['body']).includes('answers at another address in your home now'));
  assert.equal(asks.length, 1);
  const yes = { answer: { action: 'do' }, until: Date.now() + 60_000 };
  await d.phone.change('POST', `/cards/${String(asks[0]?.['id'])}/answer`, yes);
  assert.equal(await tap('off'), 'confirmed');
  assert.equal(lamp.on, false);

  // End the search started by find(). This lamp alone must bring the listener back.
  const { keeper } = d.host.port('house');
  await keeper.end();
  assert.equal(keeper.reach, 'lost');
  await keeper.begin();
  await keeper.settle();
  assert.equal(keeper.reach, 'here', 'a near device alone keeps the house listening');

  // Away from home it is as far away as everything else there.
  leaves();
  await until('it is away', () => now(d).parts[0]?.reach === 'away');
  const last = lamp.asked.length;
  assert.equal(await tap('on'), 'away');
  assert.equal(lamp.asked.length, last);
  assert.ok(!d.lines.join('').includes(KEY));
});

test('daemon.house_near: a thing that has another name when the owner signs is not the one that they read', async (t) => {
  const { d, home, sign } = await described(t);
  // It says no goodbye to the old one.
  home.others.vanish(sign);
  home.others.add({ ...sign, name: 'Boiler' });
  await d.settled(await d.approve(), 'needs_owner');
  assert.deepEqual([keptIn(d), await services(d)], [[], []]);
});

test('daemon.house_near: what is not at home any more when the owner signs gets no connector', async (t) => {
  const { d, home, sign } = await described(t);
  home.others.vanish(sign);
  await d.settled(await d.approve(), 'needs_owner');
  assert.deepEqual([keptIn(d), await services(d)], [[], []]);
});

test('daemon.house_near: a pause ends the program that has the key', async (t) => {
  const { d, id, running } = await connectedLamp(t);
  assert.equal(running.size, 1);
  await d.phone.change('POST', `/accounts/${id}/pause`);
  // By itself it would end only after a minute.
  await until('its program has ended', () => running.size === 0);
});

test('daemon.house_near: a tap still arrives when the program of the thing takes two seconds to start', async (t) => {
  const { d, running, starts, lamp, tap } = await connectedLamp(t);
  await saysWhat(d);
  // Nobody has asked for it in the last minute, so its program has ended.
  await d.waited(61_000);
  await until('its program has ended', () => running.size === 0);
  const go = Promise.withResolvers<void>();
  starts.before = go.promise;
  const said = tap('on');
  await until('its program starts', () => starts.waiting === 1);
  await d.waited(2_000);
  go.resolve();
  await until('it is on', () => lamp.on);
  // The answer to the tap may have come before that, and says then that it is under way.
  assert.match((await said) ?? '', /^(sent|confirmed)$/);
  const power = () => now(d).parts[0]?.state.find((s) => s.ability === 'power');
  await until('it is known to be on', () => power()?.source === 'set' && power()?.value === 'on');
});

test('daemon.house_near: away from home its program ends, and back at home it is there again before anybody looks', async (t) => {
  const { running, reach, leaves, comes } = await connectedLamp(t);
  leaves();
  await until('its program has ended', () => running.size === 0);
  await until('it is away', () => reach() === 'away');
  comes();
  await until('it is there again', () => reach() === 'ok', 30_000);
});

for (const [what, starting] of [
  ['its own page', 'one moment'],
  ['a state without its name', '{"name":"Desk lamp","on":false}'],
] as const)
  test(`daemon.house_near: after a loss of power, with ${what} at first, it comes back by itself, and nobody is asked to sign in`, async (t) => {
    const { d, a, id, lamp, part, reach, reads } = await connectedLamp(t);
    const isMissed = () => now(d).parts.find((p) => p.id === part)?.limits.missed;
    const cards = (): unknown[] => d.rows('SELECT id FROM cards ORDER BY id');
    const before = cards();
    lamp.starting = starting;
    await reads();
    assert.deepEqual([reach(), isMissed()], ['no_answer', undefined]);
    // It is asked again after a minute, and says as little.
    const asked = lamp.asked.length;
    await d.waited(61_000);
    await until('it is asked again', () => lamp.asked.length > asked);
    assert.equal((await a.view(id))?.words, 'working');
    assert.equal(isMissed(), undefined);
    lamp.starting = null;
    await d.waited(5 * 60_000 + 1_000);
    await until('it is there again', () => reach() === 'ok');
    assert.deepEqual(cards(), before);
  });

test('daemon.house_near: another thing in its place is not switched with its tile, and the one that comes back is', async (t) => {
  const { d, lamp, part, reads, tap } = await connectedLamp(t);
  await saysWhat(d);
  assert.equal(await tap('on'), 'confirmed');
  const isPart = () => now(d).parts.find((p) => p.id === part);
  const puts = (): number => lamp.asked.filter((x) => x.line.startsWith('PUT')).length;
  lamp.mac = '001122334455';
  await reads();
  assert.deepEqual([isPart()?.reach, isPart()?.limits.missed], ['no_answer', true]);
  const before = puts();
  const off = { part, ability: 'power', value: 'off', tTap: Date.now() };
  assert.equal((await act<HouseActAnswer>(d, off)).outcomes[0]?.result, 'refused');
  assert.deepEqual([puts(), lamp.on], [before, true]);
  lamp.mac = MAC;
  await reads();
  assert.equal(isPart()?.limits.missed, undefined);
  assert.equal((await act<HouseActAnswer>(d, off)).outcomes[0]?.result, 'confirmed');
});

test('daemon.house_near: when it says that nothing is there its tile is not switched, until it is named again', async (t) => {
  const { d, a, id, lamp, part, reads, tap } = await connectedLamp(t);
  await saysWhat(d);
  assert.equal(await tap('on'), 'confirmed');
  const isPart = () => now(d).parts.find((p) => p.id === part);
  lamp.starting = '[]';
  await reads();
  assert.deepEqual([isPart()?.reach, isPart()?.limits.missed], ['no_answer', true]);
  const asked = lamp.asked.length;
  assert.equal(await tap('off'), 'refused');
  assert.deepEqual([lamp.asked.length, lamp.on], [asked, true]);
  assert.equal((await a.view(id))?.words, 'working');
  lamp.starting = null;
  await reads();
  assert.equal(isPart()?.limits.missed, undefined);
  assert.equal(await tap('off'), 'confirmed');
});

for (const [what, nth] of [
  ['how the account is', 1],
  ['what is in it', 2],
] as const)
  test(`daemon.house_near: a check that asks ${what} does not go out when the server left home and came back while its key was fetched`, async (t) => {
    const { d, a, id, lamp, leaves, comes, reach } = await connectedLamp(t);
    // Held one by one: the key of this question, and then that of whoever asks after the return.
    const [key, others] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let fetched = 0;
    const real = Reflect.get(Access.prototype, 'credentials');
    t.mock.method(
      Access.prototype,
      'credentials',
      async function (this: Access, ...of: Parameters<typeof real>) {
        fetched += 1;
        if (fetched === nth) await key.promise;
        else if (fetched > nth) await others.promise;
        return real.apply(this, of);
      },
    );
    let isOver = false;
    const checked = a
      .check(id)
      .catch(() => undefined)
      .finally(() => (isOver = true));
    await until('the key is being fetched', () => fetched === nth);
    const asked = lamp.asked.length;
    leaves();
    await until('it is away', () => now(d).place !== 'here');
    comes();
    await until('it is home again', () => now(d).place === 'here', 30_000);
    key.resolve();
    await until('the check has ended, or has asked', () => isOver || lamp.asked.length > asked);
    assert.equal(lamp.asked.length, asked);
    others.resolve();
    await checked;
    await until('it is there again', () => reach() === 'ok', 30_000);
  });
