import assert from 'node:assert/strict';
import { type IncomingHttpHeaders, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, JsonObject } from '@xinu/proto';
import type { Where } from '@xinu/proto/house';
import type { ServiceAsk } from '../../src/connections/types.ts';
import { XinuError } from '../../src/errors.ts';
import { ownDescription, ownFrom, textOfOwn } from '../../src/house/describe/own.ts';
import { ByNear } from '../../src/house/near-way.ts';
import type { Answer, Why } from '../../src/house/near/wire.ts';
import type { Asked, Nears } from '../../src/house/nears.ts';
import { app } from '../support/connections-journey.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import { tempStore } from '../support/temp-store.ts';
import { KEY, describe, says, signs } from './support/own.ts';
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
  assert.match(text, /the one that calls itself "aabbccddeeff" \(wled\)/);
  assert.match(text, /over your home network unprotected, and another program there can pretend/);
  assert.match(text, /never the password or a key of an account/);
  assert.equal(textOfOwn(ownFrom(text)), text);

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
  ])
    assert.throws(() => ownDescription(d), XinuError, JSON.stringify(d));
  for (const origin of [
    ...['near:', 'near:wled', 'near:wled:', 'near:wled:a/b', 'near:wled:a\nb', 'near:WLED:a'],
    ...[`http:${'/'}/${four}`, `near:${'/'}/${four}`, `https:${'/'}/${four}`],
  ])
    assert.throws(() => ownDescription(but({ origin })), XinuError, origin);
  assert.throws(
    () => ownDescription(but({ key: { ...(LAMP['key'] as JsonObject), header: 'Host' } })),
    XinuError,
  );
  // What a thing at home does have in its paths.
  for (const path of ['/rpc/Switch.Set', '/json/state', '/api/v1/light.json', '/relay/0'])
    assert.ok(ownDescription(set(path)), path);
});

/** The way to a thing whose process this test plays. */
function way(t: TestContext) {
  const { store } = tempStore(t);
  const clock = new FakeClock();
  const told: string[] = [];
  const sent: { port: number; q: Asked }[] = [];
  const s = {
    place: { found: 'here', address: '192.0.2.20', port: 80, interface: 'en0' } as Where,
    /** What comes back, in order; the last one stays. */
    answers: [] as string[],
    looks: 0,
    mark: 'home',
  };
  const nears = {
    ask(_: string, { port }: { port: number }, q: Asked): Promise<Answer> {
      sent.push({ port, q });
      const [next = '{}'] = s.answers.length > 1 ? s.answers.splice(0, 1) : s.answers;
      const isWhy = /^[a-z_]+$/.test(next) && next !== 'ok';
      return Promise.resolve(
        isWhy
          ? { id: 1, failed: next as Why }
          : { id: 1, status: 200, type: '', body: Buffer.from(next).toString('base64') },
      );
    },
    leave: () => Promise.resolve(),
    leaveAll: () => Promise.resolve(),
  } as unknown as Nears;
  const by = new ByNear({
    ...{ nears, clock, tx: (fn) => store.tx(fn), tell: (_, line) => void told.push(line) },
    home: () => s.mark,
    where: () => {
      s.looks += 1;
      return Promise.resolve(s.place);
    },
  });
  const ask = (more: Partial<ServiceAsk> = {}) =>
    by.ask(THING, { url: 'http://home.invalid/json/info', headers: { 'x-lamp-key': KEY }, ...more });
  return { ...{ s, by, clock, told, sent, ask, store } };
}
const isRefused = (e: unknown): boolean => e instanceof XinuError && e.code === 'house_refused';
const isSilent = (e: unknown): boolean => e instanceof XinuError && e.code === 'house_no_answer';

test('house.near.way: a thing is looked for once a minute, and asked with no more than its connector says', async (t) => {
  const { s, clock, sent, ask, told } = way(t);
  s.answers = ['{"on":true}'];
  assert.deepEqual(await ask(), { status: 200, body: { on: true } });
  await ask({ method: 'PUT', url: 'http://home.invalid/json/state', json: { on: false } });
  assert.equal(s.looks, 1);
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
  await clock.advance(60_000);
  await ask();
  assert.equal(s.looks, 2);
  s.mark = 'other home';
  await ask();
  assert.equal(s.looks, 3, 'in another network the same address is another thing');
  s.answers = ['ok'];
  assert.equal((await ask()).body, 'ok', 'a bare word');
  assert.deepEqual(told, []);
});

test('house.near.way: two with one name, a router, this Mac and an unknown router are refused, and the owner hears it once', async (t) => {
  const { s, told, sent, ask } = way(t);
  const place = s.place;
  s.place = { found: 'twice' };
  await assert.rejects(ask(), isRefused);
  await assert.rejects(ask(), isRefused);
  assert.equal(sent.length, 0);
  assert.equal(told.length, 1);
  assert.match(told[0] ?? '', /Two things at home call themselves "aabbccddeeff"/);
  s.place = { ...place, address: 'fe80::20%en0' } as Where;
  await assert.rejects(ask(), isRefused);
  assert.equal(sent.length, 0, 'the profile of the program has no way over IPv6');
  assert.match(told.at(-1) ?? '', /only be reached over IPv6/);
  s.place = place;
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

test('house.near.way: after a silence only a question is asked again, at the place where the thing is now', async (t) => {
  const { s, sent, ask, told } = way(t);
  s.answers = ['{}'];
  await ask();
  s.answers = ['no_answer', '{"on":true}'];
  s.place = { found: 'here', address: '192.0.2.30', port: 80, interface: 'en0' };
  assert.deepEqual((await ask()).body, { on: true });
  assert.deepEqual(
    sent.map((x) => x.q.address),
    ['192.0.2.20', '192.0.2.20', '192.0.2.30'],
  );
  assert.equal(told.length, 1, 'it has a key, so the owner hears of its new address');
  assert.match(told[0] ?? '', /has another address in your home now/);

  s.answers = ['no_answer'];
  await assert.rejects(ask({ method: 'PUT', json: { on: true } }), isSilent);
  assert.equal(sent.length, 4, 'an act may have arrived');
  s.place = { found: 'none' };
  await assert.rejects(ask(), isSilent);
});

test('house.near.way: without a key a new address is no news, and who goes away waits no longer', async (t) => {
  const { s, clock, ask, told, by, store } = way(t);
  s.answers = ['{}'];
  await ask({ headers: {} });
  s.place = { found: 'here', address: '192.0.2.30', port: 80, interface: 'en0' };
  await clock.advance(60_000);
  await ask({ headers: {} });
  assert.deepEqual(told, []);
  await assert.rejects(ask({ signal: AbortSignal.abort() }), isSilent);
  await ask();
  const rows = () =>
    store.readTx((r) => r.prepare("SELECT value FROM meta WHERE key GLOB 'house_near:*'").all([]));
  assert.equal(rows().length, 1);
  assert.doesNotMatch(JSON.stringify(rows()), /192\.0\.2/, 'the address itself is kept nowhere');
  store.tx((x) => by.leave(x, THING));
  assert.equal(rows().length, 0);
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

test('daemon.house_near: a bot describes one lamp at home, the owner signs, types its key and switches it (R-631)', async (t) => {
  const lamp = await lampAtHome(t);
  const { d, home } = await withHouse(t, [describe(LAMP), says('It is described.')]);
  const sign = { type: '_wled._tcp', name: 'lamp', host: 'lamp', port: lamp.port, text: { mac: MAC } };
  const whyNot = (): string | null => d.host.port('house').whyNoConnector(THING);
  assert.match(whyNot() ?? '', /nothing at home/, 'nobody says this of itself yet');
  home.others.add(sign);
  await d.host.port('house').find();
  await until('the lamp is heard', () => now(d).candidates.some((c) => c.key === THING));

  assert.equal(whyNot(), null);

  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'I have a lamp on my desk.'), 'needs_owner', d.lines.slice(-8).join(''));
  await signs(d);
  const a = app(d.phone);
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

  const part = now(d).parts[0] ?? assert.fail('there is no lamp');
  assert.equal(part.name, 'Desk lamp');
  const said = await act<HouseActAnswer>(d, {
    ...{ part: part.id, ability: 'power', value: 'on', tTap: Date.now() },
  });
  assert.equal(said.outcomes[0]?.result, 'confirmed');
  assert.equal(lamp.on, true);
  assert.ok(!d.lines.join('').includes(KEY));
});
