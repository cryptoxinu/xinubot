import assert from 'node:assert/strict';
import { type IncomingHttpHeaders, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, JsonObject } from '@xinu/proto';
import type { Where } from '@xinu/proto/house';
import { sha256Hex } from '@xinu/proto/signing';
import { ConnectionError } from '../../src/connections/oauth.ts';
import { descriptorNow } from '../../src/connections/registry.ts';
import { findRow, insertRow } from '../../src/connections/rows.ts';
import type { ServiceAsk } from '../../src/connections/types.ts';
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
import { type Ways, doneAt } from '../../src/house/describe/run.ts';
import { descriptionForm } from '../../src/house/describing.ts';
import { ByNear } from '../../src/house/near-way.ts';
import type { Why } from '../../src/house/near/wire.ts';
import { type Asked, Nears, givenUp } from '../../src/house/nears.ts';
import type { NearSide, Sign } from '../../src/house/ports.ts';
import { hasNearDevices } from '../../src/house/rows.ts';
import { simulatedNear } from '../../src/house/simulated-host.ts';
import { idMaker } from '../../src/ids.ts';
import { app } from '../support/connections-journey.ts';
import { until } from '../support/model-lab.ts';
import { tempStore } from '../support/temp-store.ts';
import { fakeHouse } from './support/fake-house.ts';
import { KEY, describe, keptIn, says, services, signs } from './support/own.ts';
import { act, now, withHouse } from './support/with-daemon.ts';

const MAC = 'aabbccddeeff';
const THING = `wled:${MAC}`;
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

test('house.near.text: one thing at home has one connector', (t) => {
  const { store } = tempStore(t);
  const keep = (d: JsonObject): void =>
    store.tx((x) => keepOwn(x, ownDescription(d), { action: 'act_1', now: 1, said: 'Lamp' }));
  keep(LAMP);
  keep(but({ name: 'Lamp on the desk' }));
  assert.throws(() => keep(but({ slug: 'own_other' })), { message: /take own_desk_lamp/ });
  keep(but({ slug: 'own_other', origin: 'near:wled:001122334455' }));
});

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

test('house.lifecycle.away: a pending connector act survives program loss but ends on leaving home', async (t) => {
  const h = await fakeHouse(t, {
    near: NOBODY,
    connections: () => assert.fail('the account is played here'),
  });
  const accounts = h.house.accounts ?? assert.fail('no maker accounts');
  t.mock.method(accounts, 'act', () =>
    Promise.resolve({ result: 'sent' as const, also: [], at: h.clock.now() }),
  );
  const newId = idMaker(h.clock);
  const part = h.store.tx((x) => {
    const account = newId('acc');
    const now = h.clock.now();
    const d = ownDescription(LAMP);
    keepOwn(x, d, { action: newId('act'), now, said: 'Lamp' });
    insertRow(x, h.clock, {
      ...{ id: account, space: 'personal', kind: 'house_maker', label: 'Lamp' },
      ...{ state: 'ok', connection: null, config: {} },
    });
    const { added } = adoptFrom(
      x,
      { account, driver: driverOf(d), maker: 'Lamp', limits: {}, kind: 'light' },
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
  assert.equal(h.house.acts.isAsked(part.id, 'power'), true);
  h.host.dies();
  assert.equal(h.house.keeper.reach, 'lost');
  assert.equal(h.house.acts.isAsked(part.id, 'power'), true);
  h.host.moves('cafe');
  assert.equal(h.house.acts.isAsked(part.id, 'power'), false);
  assert.equal((await h.house.ended(tap))[0]?.result, 'no_answer');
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
  for (const [id, ci] of Object.entries({ b: '2', g: '4', l: '6', a: '11', c: '17', p: '7' }))
    h.hears(hap(id, ci));
  h.hears({ type: 'wled', host: 'long', name: 'x'.repeat(81) });
  await h.clock.advance(200);
  const why = (key: string): string => h.house.whyNoConnector(key) ?? 'it may';
  for (const good of [THING, 'wled:fan', 'apple_home:p']) assert.equal(why(good), 'it may', good);
  for (const hub of ['hue:hue', 'home_assistant:home_assistant', 'lutron:lutron', 'apple_home:b'])
    assert.match(why(hub), /this is a hub/, hub);
  for (const key of ['g', 'l', 'a', 'c']) assert.match(why(`apple_home:${key}`), /of this kind/, key);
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
    mark: 'home',
    canTell: true,
    /** Waited for before a look or an answer is over. */
    look: Promise.resolve(),
    answer: Promise.resolve(),
    left: 0,
  };
  const nextOf = <T>(all: T[]): T =>
    (all.length > 1 ? all.shift() : all[0]) ?? assert.fail('nothing is left');
  const nears: Pick<Nears, 'ask' | 'leave' | 'leaveAll'> = {
    async ask(_, { port, signal }, q) {
      // As the real one does: what is given up before it is written is not written.
      if (signal?.aborted === true) throw givenUp();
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
  const by = new ByNear({
    ...{ nears, clock, tx: (fn) => store.tx(fn), read: (fn) => store.readTx(fn), home: () => s.mark },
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
  const ask = (more: Partial<ServiceAsk> = {}, what: NearAsk = 'question') =>
    by.ask(THING, { url: 'http://home.invalid/json/info', headers: { 'x-lamp-key': KEY }, ...more }, what);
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
  s.places = [here('192.0.2.40')];
  await assert.rejects(ask(), isRefused);
  s.places = [here('192.0.2.50')];
  await assert.rejects(ask(), isRefused);
  assert.deepEqual(
    cards().map((c) => c.state),
    ['resolved', 'superseded', 'open'],
  );
  assert.match(says(false) ?? '', /nothing at that address/);
  await assert.rejects(ask(), isRefused);
  assert.equal(cards().length, 3, 'after a no it is not asked again at once');
  await clock.advance(24 * 60 * 60_000);
  await assert.rejects(ask(), isRefused);
  assert.equal(cards().length, 4);
  // It is back where it was, so there is nothing to ask.
  s.places = [here('192.0.2.30')];
  await ask();
  assert.equal(cards().at(-1)?.state, 'superseded');
  assert.deepEqual([at().length, told], [3, []]);
});

test('house.near.moves: an address counts as its own once something there has answered, and with its connector all of it goes', async (t) => {
  const { s, at, ask, by, store, cards } = way(t);
  const rows = () =>
    store.readTx((r) => r.prepare("SELECT value FROM meta WHERE key GLOB 'house_near:*'").all([]));
  s.answers = ['no_answer'];
  await assert.rejects(ask(), isSilent);
  assert.equal(rows().length, 0);
  s.answers = ['{}'];
  s.places = [here('192.0.2.30')];
  await ask();
  assert.equal(at().at(-1), '192.0.2.30');
  assert.equal(rows().length, 1);
  assert.doesNotMatch(JSON.stringify(rows()), /192\.0\.2/, 'the address itself is kept nowhere');
  s.places = [here('192.0.2.40')];
  await assert.rejects(ask(), isRefused);
  // One that is under way when its connector goes writes nothing of it any more.
  const go = Promise.withResolvers<void>();
  [s.places, s.answer] = [[here('192.0.2.30')], go.promise];
  const last = assert.rejects(ask(), isSilent);
  await until('it is asked', () => at().length === 4);
  store.tx((x) => by.leave(x, THING));
  go.resolve();
  await last;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(rows().length, 0);
  assert.equal(cards().at(-1)?.state, 'superseded');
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
  const lamp = { on: false, asked: [] as { line: string; headers: IncomingHttpHeaders }[], port: 0 };
  const server = createServer((q, r) => {
    let body = '';
    q.on('data', (d: Buffer) => (body += d.toString()));
    q.on('end', () => {
      lamp.asked.push({ line: `${q.method} ${q.url}`, headers: q.headers });
      if (q.headers['x-lamp-key'] !== KEY) return void r.writeHead(401).end();
      if (q.method === 'PUT') lamp.on = (JSON.parse(body) as { on: boolean }).on;
      const said = q.method === 'PUT' ? { success: true } : { mac: MAC, name: 'Desk lamp', on: lamp.on };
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
  const { d, home, leaves } = await withHouse(t, [describe(LAMP), says('It is described.')], near);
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
  return { ...{ d, home, leaves, lamp, sign, tap }, a: app(d.phone) };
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
      .prepare("UPDATE meta SET value = json_set(value, '$.is', 'elsewhere') WHERE key = ?")
      .run([`house_near:${THING}`]),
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

test('daemon.house_near: what is not at home any more when the owner signs gets no connector', async (t) => {
  const { d, home, sign } = await described(t);
  home.others.vanish(sign);
  await d.settled(await d.approve(), 'needs_owner');
  assert.deepEqual([keptIn(d), await services(d)], [[], []]);
});

test('daemon.house_near: a pause ends the program that has the key', async (t) => {
  const side = simulatedNear();
  const running = new Set<number>();
  const near: NearSide = {
    async start(slot, port, mark) {
      const channel = await side.start(slot, port, mark);
      running.add(slot);
      channel.onEnd(() => void running.delete(slot));
      return channel;
    },
    stop: (slot) => side.stop(slot),
  };
  const { d, a } = await described(t, near);
  await signs(d);
  const { id } = await a.add('house_maker.own_desk_lamp', 'personal');
  await a.enter(id, 'key', KEY);
  assert.equal((await a.check(id))['status'], 'connected', d.lines.slice(-8).join(''));
  await until('it is in the house', () => now(d).parts.length === 1);
  assert.equal(running.size, 1);
  await d.phone.change('POST', `/accounts/${id}/pause`);
  // By itself it would end only after a minute.
  await until('its program has ended', () => running.size === 0);
});
