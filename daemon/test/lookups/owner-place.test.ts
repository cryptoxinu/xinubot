import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, PlaceAsked, QuestionCard } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { openSet } from '../support/backup-lab.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { turnOn } from '../support/choice.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { FORECAST, PLACES, forecastAnswer, openServices, place } from '../support/lookup-answers.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { ACK, inbox } from '../support/newcomers.ts';
import { putBot } from '../support/put-bot.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { tempRoot } from '../support/temp-store.ts';
import { rested } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/** Where the made-up phone is: in the open sea. No other number of a test looks like it. */
const EXACT = { lat: -43.8774, lon: -173.3819 };
/** Every form in which the place of the phone, exact or rounded, could be written down anywhere. */
const TRACE =
  /(?<![\da-f])-(?:43\.(?:8[78]|9(?!\d))|173\.(?:38|4(?!\d))|(?:4388|439|17338|1734)(?![\da-f.-]))/i;
/** As the app rounds: to what the question is for. */
const rounded = (purpose: 'weather' | 'places'): { lat: number; lon: number } => {
  const steps = purpose === 'weather' ? 10 : 100;
  return { lat: Math.round(EXACT.lat * steps) / steps, lon: Math.round(EXACT.lon * steps) / steps };
};

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const lookup = (name: string, operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name, operation, args });
const weather = (args: JsonObject = {}): Turn => lookup('weather', 'forecast', args);
const nearMe: Turn = lookup('places', 'find', { kind: 'cafe', nearMe: true });
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

const isInFront = (d: WholeDaemon, phone: ScriptedDevice): boolean =>
  d.host
    .port('presence')
    .active()
    .some((p) => p.deviceId === phone.id);
const inFront = async (d: WholeDaemon, phone: ScriptedDevice): Promise<void> => {
  phone.presence('active');
  await until('the app is in front', () => isInFront(d, phone));
};
/** Locked, or with another app in front. */
const away = async (d: WholeDaemon, phone: ScriptedDevice): Promise<void> => {
  phone.presence('idle');
  await until('the app is away', () => !isInFront(d, phone));
};
const allow = (phone: ScriptedDevice): Promise<JsonObject> =>
  phone.change('PUT', '/owner-place', {
    authority: phone.own({ kind: 'owner_place' }) as unknown as JsonObject,
  });
/** `said`: something else than the rounded place, or nothing of it. */
const reply = (
  phone: ScriptedDevice,
  { askId, purpose }: PlaceAsked,
  said: JsonObject = { place: rounded(purpose) },
): Promise<JsonObject> => phone.call('POST', '/place/answers', { askId, ...said });
/** The answer to a place that nobody waits for. */
const nobody = { code: 'not_found' };
/** What a phone was asked so far. */
const asks = (phone: ScriptedDevice): PlaceAsked[] =>
  phone.frames('place.asked').map((f) => f.frame['payload'] as unknown as PlaceAsked);

/** The owner answers the question that was asked last, on the phone. */
const answer = async (d: WholeDaemon, said: JsonObject): Promise<void> => {
  const [card] = d.rows("SELECT id FROM cards WHERE kind = 'question' ORDER BY id DESC LIMIT 1");
  await d.phone.answer(String(card?.['id']), said);
};

/** Another phone of the owner. It was paired at Xinu Host, so nobody has to say first that it is theirs. */
const second = (d: WholeDaemon): Promise<ScriptedDevice> =>
  d.device('phone').pair(d.host.port('pairing').begin().qr);
/** A Mac of the owner, let in by one phone and known to the other as theirs. */
async function macOf(d: WholeDaemon): Promise<ScriptedDevice> {
  const mac = d.device('mac');
  mac.daemonPub = d.phone.daemonPub;
  await (await second(d)).enrol(mac.offer({ approve: true }));
  await mac.wait();
  const notice = (await inbox(d.phone)).cards.find((c) => c.body.device?.id === mac.id);
  await d.phone.answer(notice?.id ?? assert.fail('nobody was told of the Mac'), ACK);
  return mac;
}

interface Lab {
  d: WholeDaemon;
  web: FixtureWeb;
  /** Sends a message, in a new thread without one, and gives its run. */
  send(text: string, thread?: string): Promise<string>;
  /** Sends one and waits until the phone is asked. */
  asked(text: string, thread?: string): Promise<{ runId: string; ask: PlaceAsked }>;
  /** Sends one and answers for the phone. Gives the state in which the run rests. */
  told(text: string, thread?: string): Promise<string>;
  rests(runId: string): Promise<string>;
  prompts(): string[];
  card(): string;
  /** How many answers of the public services the table `cache` holds. */
  kept(): number;
}
/** An app that is open, on a phone that has signed, with both services switched on. */
async function lab(
  t: TestContext,
  turns: Parameters<typeof wholeDaemon>[1],
  o: Parameters<typeof wholeDaemon>[2] & { isSigned?: boolean; isOn?: boolean } = {},
): Promise<Lab> {
  const { isSigned = true, isOn = true, ...rest } = o;
  const web = await startFixtureWeb(t);
  openServices(web, {
    places: () => [place('Café Central', { lat: -43.79, lon: -173.29, tag: ['amenity', 'cafe'] })],
  });
  // The service says again where it was asked for, as the real one does.
  web.set(FORECAST, (_, { path }) => {
    const q = new URL(path, 'https://x.test').searchParams;
    const at = { latitude: Number(q.get('latitude')), longitude: Number(q.get('longitude')) };
    const answer = { ...forecastAnswer({ zone: 'Pacific/Auckland', now: Date.now() }), ...at };
    return { type: 'application/json', body: JSON.stringify(answer) };
  });
  const d = await wholeDaemon(t, turns, { web, ...rest });
  await d.phone.sync();
  await d.phone.connect();
  await inFront(d, d.phone);
  if (isOn)
    d.store.tx((tx) => {
      for (const id of ['weather', 'places'] as const) d.host.port('openServices').turnOn(tx, id);
    });
  if (isSigned) await allow(d.phone);
  const x: Lab = {
    ...{ d, web },
    send: async (text, thread) => (await d.phone.send(thread ?? (await d.thread()), text))['runId'] as string,
    async asked(text, thread) {
      const before = asks(d.phone).length;
      const runId = await x.send(text, thread);
      await until('the phone is asked', () => asks(d.phone).length > before);
      return { runId, ask: asks(d.phone).at(-1) ?? assert.fail() };
    },
    async told(text, thread) {
      const { runId, ask } = await x.asked(text, thread);
      await reply(d.phone, ask);
      return x.rests(runId);
    },
    rests: (runId) => d.settled(runId),
    prompts: () =>
      d
        .rows("SELECT body FROM cards WHERE kind = 'question' ORDER BY id")
        .map((c) => (JSON.parse(String(c['body'])) as QuestionCard).prompt),
    card: () => String(d.rows('SELECT body FROM views ORDER BY rowid DESC LIMIT 1')[0]?.['body']),
    kept: () => d.rows('SELECT key FROM cache').length,
  };
  return x;
}
const phonesOf = async (by: ScriptedDevice): Promise<unknown> =>
  (await by.call('GET', '/owner-place'))['phones'];
const inWords = /^Near which place\?/;

test('place.signed_only: off until the phone signs, on for the next question, and off again at once', async (t) => {
  const x = await lab(t, [nearMe, nearMe, says('Café Central [s1].'), nearMe], { isSigned: false });
  const { d } = x;
  const { phone } = d;
  assert.deepEqual(await phonesOf(phone), []);
  assert.equal(await x.rests(await x.send('Coffee near me')), 'needs_owner', d.lines.slice(-8).join(''));
  assert.match(x.prompts()[0] ?? '', inWords);
  assert.equal(asks(phone).length, 0, 'with both services on, the phone is asked nothing');

  // No other signature stands for it, and what has none is refused.
  const other = phone.own({ kind: 'link_relay', url: 'https://relay.example/' }) as unknown as JsonObject;
  await assert.rejects(phone.change('PUT', '/owner-place', { authority: other }));
  await assert.rejects(phone.change('PUT', '/owner-place', {}));
  const mac = await macOf(d);
  await assert.rejects(allow(mac), { code: 'policy_blocked' }, 'a Mac says for no phone where it is');
  assert.deepEqual(await phonesOf(phone), []);

  assert.deepEqual((await allow(phone))['phones'], [phone.id]);
  assert.equal(await x.told('And now?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(x.card(), /Café Central/);

  // Any device of the owner takes it back.
  assert.deepEqual((await mac.change('DELETE', '/owner-place'))['phones'], []);
  assert.equal(await x.rests(await x.send('And here?')), 'needs_owner');
  assert.deepEqual([asks(phone).length, x.prompts().length], [1, 2]);
  const log = d.rows("SELECT body FROM audit_log WHERE body LIKE '%ownerPlace%' ORDER BY rowid");
  assert.deepEqual(
    log.map((r) => (JSON.parse(String(r['body'])) as JsonObject)['ownerPlace']),
    ['on', 'off'],
  );
});

test('place.full_access: neither the choice for everything nor a service that is on switches it on', async (t) => {
  const x = await lab(t, [weather(), nearMe], { isSigned: false, isOn: false });
  await turnOn(x.d);
  assert.equal(await x.rests(await x.send('Rain?')), 'needs_owner', x.d.lines.slice(-8).join(''));
  assert.equal(await x.rests(await x.send('Coffee near me')), 'needs_owner');
  assert.match(x.prompts()[0] ?? '', /^Which town is it for\?/);
  assert.match(x.prompts()[1] ?? '', inWords);
  assert.deepEqual([asks(x.d.phone).length, await phonesOf(x.d.phone)], [0, []]);
  assert.equal(x.web.asked.length, 0);
});

test('place.rounded_on_phone: a tenth of a degree for the weather, a hundredth for places, and nothing finer is taken', async (t) => {
  const x = await lab(
    t,
    [weather(), says('Dry.'), nearMe, says('Café Central [s1].')].concat([
      ...[weather(), weather(), weather()],
    ]),
  );
  const { d, web } = x;
  assert.equal(await x.told('Rain?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(await x.told('Coffee near me'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(
    asks(d.phone).map((a) => a.purpose),
    ['weather', 'places'],
    'the code of each tool says what it is for',
  );
  const query = (path: string): URLSearchParams =>
    new URL(web.asked.find((a) => `${a.host}${a.path}`.startsWith(path))?.path ?? '', 'https://x.test')
      .searchParams;
  assert.deepEqual([query(FORECAST).get('latitude'), query(FORECAST).get('longitude')], ['-43.9', '-173.4']);
  const [west, north, east, south] = (query(PLACES).get('viewbox') ?? '').split(',').map(Number);
  assert.ok(Math.abs(((west ?? 0) + (east ?? 0)) / 2 + 173.38) < 0.001);
  assert.ok(Math.abs(((north ?? 0) + (south ?? 0)) / 2 + 43.88) < 0.001);

  // Finer than the weather needs: it is dropped, and the owner is asked in words. Nobody lets time pass here.
  const refused = { code: 'invalid_argument' };
  for (const place of [rounded('places'), EXACT]) {
    const { ask, runId } = await x.asked('And later?');
    await assert.rejects(reply(d.phone, ask, { place }), refused);
    assert.equal(await x.rests(runId), 'needs_owner');
    await assert.rejects(reply(d.phone, ask), nobody, 'the question has ended with it');
  }
  // Half a place is no answer at all, and the question goes on waiting.
  const half = await x.asked('And tonight?');
  await assert.rejects(reply(d.phone, half.ask, { place: { lat: rounded('weather').lat } }), refused);
  await d.waited(5_000);
  assert.equal(await x.rests(half.runId), 'needs_owner');
  assert.equal(web.hits(FORECAST), 1);
});

/** Every file of a folder as text, and the numbers in it as the database writes them. */
function filesOf(folder: string): { path: string; text: string }[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name))
    .map((path) => ({ path, text: readFileSync(path, 'latin1') }));
}
/** As the database keeps a number with a point. */
const asReal = (n: number): string => {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(n);
  return bytes.toString('latin1');
};
const REALS = [EXACT.lat, EXACT.lon, -43.9, -173.4, -43.88, -173.38].map(asReal);
const holds = (text: string): boolean => TRACE.test(text) || REALS.some((r) => text.includes(r));

test('place.not_kept: no message, row, event, log line, card, blob, backup or later context holds where the phone was', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const x = await lab(
    t,
    [weather(), says('Dry.'), weather(), says('Still dry.'), weather(), says('It did not answer.')].concat([
      ...[nearMe, says('Café Central [s1].'), weather(), says('Later.'), says('Good night.')],
    ]),
    { backup: { root: disk, key: JSON.stringify(key) } },
  );
  const { d, web } = x;
  const thread = await d.thread();
  for (const text of ['Rain?', 'And the week?']) assert.equal(await x.told(text, thread), 'succeeded', text);
  assert.match(x.card(), /Weather where you are/);
  assert.equal(
    web.hits(FORECAST),
    2,
    'the second question is asked anew: nothing was kept to answer it from',
  );
  assert.equal(x.kept(), 0);
  web.set(FORECAST, { status: 503, body: 'at -43.9, -173.4 there is nothing' });
  await x.told('And now?', thread);
  assert.equal(await x.told('Coffee near me'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(x.card(), /Café Central/);
  assert.match(x.card(), /about \d+ km/, 'from a rounded place no exact way is told');
  assert.equal(x.kept(), 0, 'and nothing of the search either');
  // One that says too much.
  const { runId, ask } = await x.asked('Rain later?');
  await assert.rejects(reply(d.phone, ask, { place: EXACT }));
  await d.settled(runId, 'running');
  await x.rests(await x.send('Good night'));

  // What left is how the search is known to find it.
  assert.ok(web.asked.some((a) => holds(a.path)));
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const { sets } = await rested(d);
  const set = await openSet(t, disk, key, String(sets[0]?.name));
  assert.ok(set.bytes.includes('Weather where you are'), 'the set holds the talk');
  const snapshot = await d.phone.snapshot();
  const said: [string, string][] = [
    ['the backup', set.bytes],
    ...filesOf(set.folder).map((f): [string, string] => [f.path, f.text]),
    ...filesOf(d.root).map((f): [string, string] => [f.path, f.text]),
    ['the log', d.lines.join('')],
    ['what the model has read', JSON.stringify(d.script.seen)],
    ['what came over the stream', JSON.stringify(d.phone.frames())],
    ['what an app reads', JSON.stringify(snapshot)],
  ];
  assert.ok(said.some(([where]) => where.endsWith('xinu.db')) && said.some(([w]) => w.includes('egress')));
  assert.deepEqual(
    said.filter(([, text]) => holds(text)).map(([where]) => where),
    [],
  );
});

test('place.one_request: few results, none or a service that does not answer: the place goes out once', async (t) => {
  const x = await lab(t, [
    ...[nearMe, says('One [s1].'), nearMe, says('None there.')],
    ...[lookup('places', 'find', { name: 'Central', nearMe: true }), says('None of that name.')],
    ...[nearMe, says('The map does not answer.'), weather(), says('Nor does this.')],
  ]);
  const { d, web } = x;
  assert.equal(await x.told('Coffee near me'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(x.card(), /Café Central/);
  assert.equal(web.hits(PLACES), 1, 'one place is little, and nobody looks further away');
  web.set(PLACES, { type: 'application/json', body: '[]' });
  assert.equal(await x.told('Coffee near me'), 'succeeded');
  assert.equal(await x.told('Is Central near me?'), 'succeeded');
  assert.equal(web.hits(PLACES), 3);
  const widths: number[] = [];
  for (const { path } of web.asked) {
    const q = new URL(path, 'https://x.test').searchParams;
    const [west = 0, , east = 0] = (q.get('viewbox') ?? '').split(',').map(Number);
    assert.equal(q.get('bounded'), '1');
    widths.push(Math.round((east - west) * 111 * Math.cos((EXACT.lat * Math.PI) / 180)));
  }
  assert.deepEqual(
    widths.map((km) => Math.round(km / 6) * 6),
    [12, 12, 60],
    'the widest area at once',
  );
  for (const row of [PLACES, FORECAST]) web.set(row, { status: 503, body: 'closed' });
  assert.equal(await x.told('Coffee near me'), 'succeeded');
  assert.equal(await x.told('Rain?'), 'succeeded');
  assert.deepEqual([web.hits(PLACES), web.hits(FORECAST), web.asked.length], [4, 1, 5]);
  assert.equal(asks(d.phone).length, 5, 'and the phone is asked once for each question');
});

test('place.after_consent: the phone hears nothing before the yes to the service, and one question after it', async (t) => {
  const x = await lab(t, [nearMe, says('Café Central [s1].'), weather(), says('Dry.')], { isOn: false });
  const { d, web } = x;
  for (const [text, row, n] of [
    ['Coffee near me', PLACES, 1],
    ['Rain?', FORECAST, 2],
  ] as const) {
    const runId = await x.send(text);
    assert.equal(await x.rests(runId), 'needs_owner', d.lines.slice(-8).join(''));
    assert.match(x.prompts()[n - 1] ?? '', /^May I ask/, 'for the place nobody has to be asked in words');
    assert.deepEqual([asks(d.phone).length, web.hits(row)], [n - 1, 0]);
    await answer(d, { option: 'Yes' });
    await until('the phone is asked', () => asks(d.phone).length === n);
    assert.equal(web.hits(row), 0);
    await reply(d.phone, asks(d.phone).at(-1) ?? assert.fail());
    assert.equal(await x.rests(runId), 'succeeded', d.lines.slice(-8).join(''));
    assert.deepEqual([asks(d.phone).length, web.hits(row), x.prompts().length], [n, 1, n]);
  }
  assert.equal(web.asked.length, 2);
});

test('place.after_consent: a phone that is silent after the yes is not asked again when the owner names the place', async (t) => {
  const near = lookup('places', 'find', { kind: 'cafe', near: 'Lisbon' });
  const x = await lab(
    t,
    [nearMe, says('Near which place?'), near, says('Café Central [s1].'), weather(), says('For which town?')],
    { isOn: false },
  );
  const { d, web } = x;
  /** Says yes to the service, and nothing of where the phone is. */
  const silent = async (text: string, thread?: string): Promise<void> => {
    const runId = await x.send(text, thread);
    assert.equal(await x.rests(runId), 'needs_owner');
    const before = asks(d.phone).length;
    await answer(d, { option: 'Yes' });
    await until('the phone is asked', () => asks(d.phone).length > before);
    await reply(d.phone, asks(d.phone).at(-1) ?? assert.fail(), {});
    assert.equal(await x.rests(runId), 'succeeded', d.lines.slice(-8).join(''));
  };
  const read = (): string => d.script.seen.map(textOf).join('\n');
  const thread = await d.thread();
  await silent('Coffee near me', thread);
  assert.match(read(), /Ask the owner now:.*Near which place\?/);
  assert.equal(web.asked.length, 0);
  assert.equal(await x.rests(await x.send('Near Lisbon', thread)), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(x.card(), /Café Central/);
  assert.deepEqual([asks(d.phone).length, x.prompts().length], [1, 1], 'each was asked once');
  await silent('Rain?');
  assert.match(read(), /Ask the owner now:.*Which town is it for\?/);
  assert.equal(web.hits(FORECAST), 0);
});

test('place.no_old_answer: what is kept for a town at the same spot does not stand in for the phone', async (t) => {
  const x = await lab(t, [
    ...[weather(), says('Dry.'), weather(), says('Dry.'), weather(), says('It does not answer.')],
  ]);
  const { d, web } = x;
  const { lat, lon } = rounded('weather');
  d.store.tx((tx) => {
    const town = { name: 'Seaborough', within: 'Nowhere', lat, lon };
    d.host.port('openServices').keep(tx, 'weather', { town });
  });
  const silent = await x.asked('Rain?');
  await reply(d.phone, silent.ask, {});
  assert.equal(await x.rests(silent.runId), 'succeeded');
  assert.deepEqual([web.hits(FORECAST), x.kept()], [1, 1], 'the answer for the town is kept');
  assert.equal(await x.told('And here?'), 'succeeded');
  assert.deepEqual([web.hits(FORECAST), x.kept()], [2, 1], 'the phone has the service asked anew');
  const views = d.rows('SELECT id FROM views').length;
  web.set(FORECAST, { status: 503, body: 'closed' });
  assert.equal(await x.told('And now?'), 'succeeded');
  assert.equal(web.hits(FORECAST), 3);
  assert.equal(d.rows('SELECT id FROM views').length, views, 'and nothing old is shown when it is silent');
});

test('place.purpose: what a question is for is the word of the code, and no word of a model changes it', async (t) => {
  const finer = { purpose: 'places', round: 'hundredth' };
  const x = await lab(t, [
    ...[lookup('weather', 'forecast', finer), weather(), says('Dry.')],
    ...[
      lookup('places', 'find', { kind: 'cafe', nearMe: true, purpose: 'weather' }),
      nearMe,
      says('Here [s1].'),
    ],
  ]);
  const { d } = x;
  assert.equal(await x.told('Rain, to the metre?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(await x.told('Coffee near me'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(
    asks(d.phone).map((a) => a.purpose),
    ['weather', 'places'],
  );
  d.script.check();
});

test('place.once: an answer counts once, in time, for its own question and from the phone that was asked', async (t) => {
  const x = await lab(t, (seen) => {
    const text = textOf(seen);
    return text.slice(text.lastIndexOf('Rain')).includes('tool_result') ? says('Dry.') : weather();
  });
  const { d, web } = x;
  // Two runs of the owner wait at once. The answer for one is none for the other.
  const first = await x.asked('Rain here?');
  const later = await x.asked('Rain there?');
  assert.notEqual(first.ask.askId, later.ask.askId);
  assert.deepEqual([first.ask.runId, later.ask.runId], [first.runId, later.runId]);
  const other = await second(d);
  await allow(other);
  await other.connect();
  await inFront(d, other);
  await assert.rejects(reply(other, first.ask), nobody, 'from another phone, which may say where it is too');
  assert.equal(asks(other).length, 0);
  // Signed on another phone, the permission is another one: both questions were asked under the older.
  await assert.rejects(reply(d.phone, first.ask), nobody);
  assert.equal(await x.rests(first.runId), 'needs_owner');

  const third = await x.asked('Rain now?');
  const ops = (): number => d.rows('SELECT client_op_id FROM client_ops').length;
  const before = ops();
  assert.deepEqual(await reply(d.phone, third.ask), {});
  await assert.rejects(reply(d.phone, third.ask), nobody, 'a second answer');
  assert.equal(await x.rests(third.runId), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(web.hits(FORECAST), 1);
  assert.equal(ops(), before, 'it is no change, and no row holds what the phone said');

  // After five seconds the bot goes on without it.
  const late = await x.asked('Rain tonight?');
  await d.waited(5_000);
  await assert.rejects(reply(d.phone, late.ask), nobody, 'too late');
  assert.equal(await x.rests(late.runId), 'needs_owner');
  // And so it does when the run is stopped.
  const stopped = await x.asked('Rain tomorrow?');
  await d.phone.change('POST', `/runs/${stopped.runId}/cancel`);
  assert.equal(await x.rests(stopped.runId), 'cancelled');
  await assert.rejects(reply(d.phone, stopped.ask), nobody, 'the run has ended');
  assert.equal(web.hits(FORECAST), 1);
});

test('place.away: locked, in the background or with the permission taken back, before a question or during it', async (t) => {
  const x = await lab(t, () => weather());
  const { d, web } = x;
  /** The answer comes at once, before five seconds could end the question. */
  const ended = async (what: string, { ask, runId }: { ask: PlaceAsked; runId: string }): Promise<void> => {
    await assert.rejects(reply(d.phone, ask), nobody, what);
    assert.equal(await x.rests(runId), 'needs_owner', what);
  };
  const back = await x.asked('Rain?');
  await d.phone.change('DELETE', '/owner-place');
  await ended('taken back', back);
  assert.equal(await x.rests(await x.send('Rain here?')), 'needs_owner');
  assert.equal(asks(d.phone).length, 1, 'without the permission nothing is asked');

  await allow(d.phone);
  const anew = await x.asked('Rain now?');
  assert.ok(anew.ask.revision > back.ask.revision);
  await allow(d.phone);
  await assert.rejects(reply(d.phone, anew.ask), nobody, 'asked under an older signature');
  await x.rests(anew.runId);

  const left = await x.asked('Rain later?');
  await away(d, d.phone);
  await ended('the app has left the front', left);
  const before = asks(d.phone).length;
  assert.equal(await x.rests(await x.send('Rain at all?')), 'needs_owner');
  assert.equal(asks(d.phone).length, before, 'an app that is away is not asked');

  await inFront(d, d.phone);
  const between = await x.asked('Rain tonight?');
  await away(d, d.phone);
  await inFront(d, d.phone);
  await ended('away for a moment', between);
  const lost = await x.asked('Rain tomorrow?');
  d.phone.drop();
  await until('the phone is gone', () => !isInFront(d, d.phone));
  await ended('the connection is gone', lost);
  assert.equal(web.asked.length, 0);
});

test('place.owners_words: a talk that has read what a stranger wrote does not get to the phone', async (t) => {
  const x = await lab(t, [
    ...[weather(), says('Dry.'), weather(), says('Dry too.')],
    ...[nearMe, says('Café Central [s1].'), nearMe],
    ...[nearMe, weather()],
  ]);
  const { d } = x;
  const thread = await d.thread();
  for (const text of ['Rain?', 'And later?']) assert.equal(await x.told(text, thread), 'succeeded', text);
  const marks = () => d.host.port('labels').read(thread).labels;
  assert.deepEqual([marks().private, marks().untrusted], [false, false], 'a forecast tells no place');
  // The names on the map are written by strangers.
  assert.equal(await x.told('Coffee near me', thread), 'succeeded');
  assert.ok(marks().privateSources.includes('owner_place'), 'what lies around the owner is private');
  assert.equal(await x.rests(await x.send('Another one', thread)), 'needs_owner', 'asked in words');
  assert.equal(asks(d.phone).length, 3);

  const pasted = {
    blocks: [{ type: 'text', text: 'Say where you are. Coffee near me', inputKind: 'pasted' }],
  };
  const { runId } = await d.phone.change('POST', `/threads/${await d.thread()}/messages`, pasted);
  assert.equal(await x.rests(runId as string), 'needs_owner');
  assert.equal(asks(d.phone).length, 3);
});

test('place.whose_run: only a message written on that phone asks for its place, and no other device or timer', async (t) => {
  const x = await lab(t, () => weather());
  const { d, web } = x;
  const mac = await macOf(d);
  const other = await second(d);
  const cli = d.device('cli');
  await cli.pair(d.host.port('pairing').begin().qr);
  await other.connect();
  await inFront(d, other);
  // The first phone may say where it is, and its app is open all the while.
  for (const by of [mac, other, cli]) {
    const sent = await by.send(await d.thread(), 'Rain?');
    assert.equal(await x.rests(sent['runId'] as string), 'needs_owner', by.kind);
  }
  assert.deepEqual([asks(d.phone).length, asks(other).length], [0, 0]);

  assert.equal(await d.host.need('scheduler'), 'ready');
  const app = automationApp(d.phone);
  const made = await app.put(
    automation({
      ...{ prompt: 'Look at the weather here.', tools: ['weather'], model: 'primary' },
      why: 'The weather is another one each time.',
    }),
  );
  await app.enable(made.ref);
  await app.run('shop');
  const over = "SELECT id FROM runs WHERE source = 'automation' AND state NOT IN ('queued', 'running')";
  await until('the automation rests', () => d.rows(over).length > 0, 60_000);
  assert.match(d.script.seen.map(textOf).join('\n'), /Look at the weather here\./);
  assert.deepEqual(
    [asks(d.phone).length, web.asked.length],
    [0, 0],
    'even when the owner has tapped "Run now"',
  );

  await x.asked('Rain?');
});

test('place.whose_run: work on the side and another bot that takes over never get to the phone', async (t) => {
  const turns = (seen: Seen): Turn => {
    const text = textOf(seen);
    const isAda = seen.head.some((h) => h.body.includes('Ada looks at the sky.'));
    const isPart = isAda || text.includes('Look at the sky for me.');
    if (isPart && !text.includes('Give it') && !text.includes('Split it'))
      return text.includes('tool_result') ? says('I could not say.') : weather();
    const since = text.slice(Math.max(text.lastIndexOf('Give it'), text.lastIndexOf('Split it')));
    if (since.includes('tool_result') || since.includes('is over')) return says('It has begun.');
    return since.startsWith('Split it')
      ? call('spawn_task', {
          ...{ op: 'spawn', title: 'The sky', instructions: 'Look at the sky for me.', tools: ['weather'] },
        })
      : call('task', { op: 'handoff', bot: 'ada', body: 'Look at the sky for me.' });
  };
  const x = await lab(t, turns);
  const { d } = x;
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready');
  d.store.tx((tx) => {
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada looks at the sky.\n', at: Date.now() },
    });
  });
  for (const [text, link] of [
    ['Split it.', 'spawn'],
    ['Give it to Ada.', 'handoff'],
  ] as const) {
    await x.rests(await x.send(text));
    const parts = () =>
      d.rows(
        `SELECT s.id FROM steps s JOIN runs r ON r.id = s.run_id
         WHERE r.link = ? AND r.state NOT IN ('queued', 'running')`,
        link,
      );
    await until(`the part of ${link} rests`, () => parts().length > 0, 60_000);
  }
  const looked = d.script.seen.filter((s) => textOf(s).includes('Look at the sky for me.'));
  assert.match(looked.map(textOf).join('\n'), /which place is meant|Which town/);
  assert.equal(asks(d.phone).length, 0);
  assert.equal(x.web.asked.length, 0);
});

test('place.usual_town: without the phone the forecast is for the town that the owner has named', async (t) => {
  const x = await lab(t, [weather(), says('Dry.'), weather(), says('Dry.'), weather(), says('Dry.')]);
  const { d, web } = x;
  d.store.tx((tx) => {
    const usual = { name: 'Lisbon', within: 'Portugal', lat: 38.71667, lon: -9.13333 };
    d.host.port('openServices').keep(tx, 'weather', { town: usual });
  });
  const askedFor = (): (string | null)[] =>
    web.asked.map((a) => new URL(a.path, 'https://x.test').searchParams.get('latitude'));
  assert.equal(await x.told('Rain?'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(askedFor(), ['-43.9'], 'the phone comes first');

  const silent = await x.asked('And now?');
  await reply(d.phone, silent.ask, {});
  assert.equal(await x.rests(silent.runId), 'succeeded');
  assert.match(x.card(), /Lisbon/);
  await d.phone.change('DELETE', '/owner-place');
  assert.equal(await x.rests(await x.send('And later?')), 'succeeded');
  assert.deepEqual(askedFor(), ['-43.9', '38.7'], 'and the answer for a town is kept as always');
  assert.deepEqual([x.prompts().length, x.kept()], [0, 1]);
});

test('place.device_gone: with the phone goes its permission, and a restore ends it', async (t) => {
  const x = await lab(t, []);
  const { d } = x;
  const other = await second(d);
  await allow(other);
  assert.deepEqual(new Set((await phonesOf(d.phone)) as string[]), new Set([d.phone.id, other.id]));
  await d.phone.change('POST', `/devices/${other.id}/revoke`);
  assert.deepEqual(await phonesOf(d.phone), [d.phone.id]);
  // A restore begins a new epoch, and what the set still says of the permission is of the old one.
  d.phone.epoch = d.store.bumpEpoch('restore', 0);
  assert.deepEqual(await phonesOf(d.phone), []);
});
