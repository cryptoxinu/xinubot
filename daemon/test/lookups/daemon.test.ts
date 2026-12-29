import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, QuestionCard } from '@xinu/proto';
import { Citations } from '../../src/web/citations.ts';
import { app } from '../support/connections-journey.ts';
import { until } from '../support/engine-start.ts';
import { turnOn } from '../support/choice.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { FORECAST, PLACES, RATES, TOWNS, openServices, place } from '../support/lookup-answers.ts';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const calls = (name: string, operation: string, args: JsonObject): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { op: 'call', name, operation, args } } },
    { stop: 'tool_calls' },
  ],
});
const weather = (args: JsonObject): Turn => calls('weather', 'forecast', args);
const places = (args: JsonObject): Turn => calls('places', 'find', args);
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

interface Lab {
  d: WholeDaemon;
  web: FixtureWeb;
  /** Asks in a new thread and gives the state in which the run rests. */
  ask(text: string): Promise<string>;
  /** Answers the open question on the phone and gives the state in which the run then rests. */
  answer(said: JsonObject): Promise<string>;
  questions(): QuestionCard[];
  /** The last view in words, its blocks as they are stored. */
  card(): string;
  views(): number;
  /** What the model has read so far. */
  read(): string;
}
async function lab(t: TestContext, turns: Turn[], o: Parameters<typeof openServices>[1] = {}): Promise<Lab> {
  const web = await startFixtureWeb(t);
  openServices(web, o);
  const d = await wholeDaemon(t, turns, { web });
  const cards = (kind: string) =>
    d.rows('SELECT id, run_id, body FROM cards WHERE kind = ? ORDER BY id', kind);
  return {
    ...{ d, web },
    ask: async (text) => d.ask(await d.thread(), text),
    async answer(said) {
      const card = cards('question').at(-1) ?? assert.fail(d.lines.slice(-8).join(''));
      await d.phone.answer(String(card['id']), said);
      return d.settled(String(card['run_id']), 'needs_owner');
    },
    questions: () => cards('question').map((c) => JSON.parse(String(c['body'])) as QuestionCard),
    card: () => String(d.rows('SELECT body FROM views ORDER BY rowid DESC LIMIT 1')[0]?.['body']),
    views: () => cards('view').length,
    read: () => d.script.seen.map(textOf).join('\n'),
  };
}
const said = (d: WholeDaemon): string =>
  String(d.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY id DESC LIMIT 1")[0]?.['blocks']);

test('lookups.umbrella: one tap, then the answer with a card and its source, and the next time no question', async (t) => {
  const x = await lab(t, [
    weather({ place: 'Lisbon', day: 'tomorrow' }),
    says('Yes, take one: rain from 14:00 [s1].'),
    weather({ place: 'Lisbon', days: 7 }),
    says('It stays mild [s1].'),
  ]);
  assert.equal(await x.ask('Do I need an umbrella tomorrow?'), 'needs_owner', x.d.lines.slice(-8).join(''));
  assert.equal(x.web.asked.length, 0, 'nothing leaves before the yes');
  const [question] = x.questions();
  assert.match(question?.prompt ?? '', /Open-Meteo.*never your name.*Connections/);
  assert.deepEqual([question?.options, question?.allowFreeText], [['Yes', 'Not now'], false]);

  assert.equal(await x.answer({ option: 'Yes' }), 'succeeded', x.d.lines.slice(-8).join(''));
  assert.match(x.read(), /rain\W+likely/);
  assert.match(x.read(), /14:00 to 18:00/);
  assert.match(x.card(), /Weather in Lisbon.*80%/);
  assert.match(said(x.d), /\(https:\/\/open-meteo\.com\/\)/);
  // A daemon that starts anew reads the sources of a run from its steps.
  const anew = new Citations({ store: () => x.d.store, blobs: () => x.d.host.port('blobs') });
  const runId = String(x.d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1')[0]?.['id']);
  await anew.load(runId);
  assert.equal(anew.named(runId, 'Rain [s1]'), 'Rain (open-meteo.com)');
  const [first, second] = x.web.asked.map((a) => new URL(a.path, `https://${a.host}`));
  assert.deepEqual(
    [first?.host, first?.searchParams.get('name')],
    ['geocoding-api.open-meteo.com', 'Lisbon'],
  );
  const { searchParams: q } = second ?? assert.fail('the forecast was not asked for');
  assert.deepEqual([q.get('latitude'), q.get('longitude')], ['38.7', '-9.1']);
  for (const { headers } of x.web.asked) {
    assert.equal(headers['user-agent'], 'Mozilla/5.0 (compatible; XinuBot/1.0)');
    assert.deepEqual([headers.cookie, headers.referer, headers.from], [undefined, undefined, undefined]);
  }

  assert.equal(await x.ask('And the week?'), 'succeeded');
  assert.deepEqual([x.questions().length, x.web.asked.length, x.views()], [1, 2, 2], 'read a moment ago');
  const log = readFileSync(join(x.d.root, 'logs', 'egress.jsonl'), 'utf8');
  assert.doesNotMatch(log, /Lisbon|38\.7/);
});

test('lookups.off: a no and a pause ask nobody, and each says what the owner can do', async (t) => {
  const x = await lab(t, [
    ...[weather({ place: 'Lisbon' }), says('As you like.')],
    ...[weather({ place: 'Lisbon' }), says('Dry.')],
    ...[weather({ place: 'Porto' }), says('It is switched off.')],
  ]);
  await x.ask('Rain?');
  assert.equal(await x.answer({ option: 'Not now' }), 'succeeded');
  assert.match(x.read(), /You said not now to asking Open-Meteo/);
  assert.equal(x.web.asked.length, 0);

  assert.equal(await x.ask('Rain now?'), 'needs_owner', 'a later question may ask again');
  await x.answer({ option: 'Yes' });
  const { accounts } = await app(x.d.phone).list();
  const row = accounts.find((a) => a.service === 'weather') ?? assert.fail('it has no row under Connections');
  await x.d.phone.change('POST', `/accounts/${row.id}/pause`);
  const before = x.web.asked.length;
  assert.equal(await x.ask('Rain in Porto?'), 'succeeded');
  assert.match(x.read(), /Weather is switched off under Connections/);
  assert.deepEqual([x.web.asked.length, x.questions().length], [before, 2]);
});

test('lookups.off: a no to one service is none to the other, and holds whatever is said to that one', async (t) => {
  const x = await lab(t, [
    ...[weather({ place: 'Lisbon' }), places({ kind: 'cafe', near: 'Lisbon' }), weather({ place: 'Lisbon' })],
    says('As you like.'),
  ]);
  const { d } = x;
  const { runId } = (await d.phone.send(await d.thread(), 'Rain, and a café?')) as { runId: string };
  assert.equal(await d.settled(runId), 'needs_owner', d.lines.slice(-8).join(''));
  const ids = (): string[] =>
    d.rows("SELECT id FROM cards WHERE kind = 'question' ORDER BY id").map((c) => String(c['id']));
  await d.phone.answer(ids()[0] ?? '', { option: 'Not now' });
  await until('the other service is asked about', () => ids().length === 2);
  assert.match(x.questions()[1]?.prompt ?? '', /May I ask OpenStreetMap/);
  await d.phone.answer(ids()[1] ?? '', { option: 'Yes' });
  assert.equal(await d.settled(runId, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual([ids().length, x.web.hits(FORECAST)], [2, 0], 'nobody is asked twice for the same');
  const last = textOf(d.script.seen.at(-1) ?? assert.fail('the model was not asked'));
  assert.equal(last.match(/You said not now to asking Open-Meteo/g)?.length, 2);
});

test('lookups.full_access: with the choice that the owner signed there is no question', async (t) => {
  const x = await lab(t, [weather({ place: 'Lisbon' }), says('It is dry [s1].')]);
  await turnOn(x.d);
  assert.equal(await x.ask('What is the weather in Lisbon?'), 'succeeded', x.d.lines.slice(-8).join(''));
  assert.deepEqual([x.questions().length, x.web.hits(FORECAST), x.web.hits(TOWNS)], [0, 1, 1]);
  const { accounts } = await app(x.d.phone).list();
  assert.ok(
    accounts.some((a) => a.service === 'weather'),
    'and the switch is there to turn it off',
  );
});

test('lookups.town: without a place the owner is asked once, on the card of the yes, and then it is known', async (t) => {
  const x = await lab(t, [weather({}), says('Dry.'), weather({}), says('Dry still.')]);
  assert.equal(await x.ask('Do I need a coat?'), 'needs_owner');
  const [question] = x.questions();
  assert.match(question?.prompt ?? '', /^Which town is it for\? I ask Open-Meteo/);
  assert.equal(question?.allowFreeText, true);
  assert.equal(await x.answer({ text: 'Lisbon' }), 'succeeded', x.d.lines.slice(-8).join(''));
  assert.equal(await x.ask('And now?'), 'succeeded');
  assert.deepEqual([x.questions().length, x.web.hits(TOWNS)], [1, 1]);
});

test('lookups.private: the answer and the town of a private talk stay there, and a shared one asks for itself', async (t) => {
  const x = await lab(t, [
    ...[weather({ place: 'Lisbon', usual: true }), says('Dry.')],
    ...[weather({ place: 'Lisbon' }), says('Dry.')],
    ...[weather({}), says('Dry.'), weather({}), says('Dry still.')],
  ]);
  await turnOn(x.d);
  const mine = await x.d.thread();
  x.d.store.tx((t) => t.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([x.d.phone.id, mine]));
  const hits = (): number[] => [x.web.hits(TOWNS), x.web.hits(FORECAST)];
  assert.equal(await x.d.ask(mine, 'I live in Lisbon. Rain?'), 'succeeded', x.d.lines.slice(-8).join(''));
  assert.equal(await x.d.ask(mine, 'And now?'), 'succeeded');
  assert.deepEqual(hits(), [1, 1], 'its own copy is taken');
  assert.equal(await x.ask('Do I need a coat?'), 'needs_owner', 'nobody has named a town here');
  assert.equal(await x.answer({ text: 'Lisbon' }), 'succeeded');
  assert.deepEqual(hits(), [2, 2]);
  assert.equal(await x.ask('And now?'), 'succeeded');
  assert.deepEqual([hits(), x.questions().length], [[2, 2], 1]);
});

test('lookups.pharmacy: the nearest that is open, by its own hours, with what is not known said so', async (t) => {
  const x = await lab(
    t,
    [places({ kind: 'pharmacy', near: 'Camden Town' }), says('Late Pharmacy is open day and night [s1].')],
    {
      places: (q) =>
        q.get('q') === 'Camden Town'
          ? [place('Camden Town', { lat: 51.53912, lon: -0.14263 })]
          : [
              place('Old Pharmacy', { lat: 51.539, id: 3 }),
              place('Late Pharmacy', { lat: 51.541, id: 4, extra: { opening_hours: '24/7' } }),
              place('Shut Pharmacy', { lat: 51.5391, id: 5, extra: { opening_hours: 'Mo-Su,PH off' } }),
            ],
    },
  );
  assert.equal(await x.ask('Is the pharmacy in Camden still open?'), 'needs_owner');
  assert.equal(x.web.asked.length, 0);
  assert.match(x.questions()[0]?.prompt ?? '', /May I ask OpenStreetMap/);
  assert.equal(await x.answer({ option: 'Yes' }), 'succeeded', x.d.lines.slice(-8).join(''));
  assert.match(x.card(), /Pharmacies near Camden Town, London.*Old Pharmacy.*Late Pharmacy.*Shut Pharmacy/);
  assert.match(x.card(), /all day and night/);
  assert.match(x.read(), /Never guess them/);
  assert.match(said(x.d), /\(https:\/\/www\.openstreetmap\.org\/copyright\)/);
  // The middle of the area is rounded, and the name of the owner's question goes nowhere.
  const [, area] = x.web.asked.filter((a) => a.host.startsWith('nominatim'));
  assert.equal(
    new URL(area?.path ?? '', 'https://x.test').searchParams.get('viewbox'),
    '-0.16,51.55,-0.12,51.53',
  );
});

test('lookups.near_me: without the place of the phone the bot asks near which one, and goes on', async (t) => {
  const x = await lab(t, [places({ kind: 'cafe', nearMe: true }), says('Café Central [s1].')], {
    places: (q) =>
      q.get('q') === 'Camden Town'
        ? [place('Camden Town', { lat: 51.53912, lon: -0.14263 })]
        : [place('Café Central', { tag: ['amenity', 'cafe'] })],
  });
  assert.equal(await x.ask('Coffee near me'), 'needs_owner');
  assert.match(x.questions()[0]?.prompt ?? '', /^Near which place\?/);
  assert.equal(await x.answer({ text: 'Camden Town' }), 'succeeded', x.d.lines.slice(-8).join(''));
  assert.match(x.card(), /Café Central/);
  assert.ok(x.web.hits(PLACES) > 1);
});

test('lookups.command_line: what runs on this Mac cannot give the first yes for the owner', async (t) => {
  const x = await lab(t, [weather({ place: 'Lisbon' }), says('Tap it on your phone.')]);
  assert.equal(await x.ask('Rain?'), 'needs_owner');
  const cli = x.d.device('cli');
  await cli.pair(x.d.host.port('pairing').begin().qr);
  const [card] = x.d.rows("SELECT id, run_id FROM cards WHERE kind = 'question'");
  await cli.answer(String(card?.['id']), { option: 'Yes' });
  assert.equal(await x.d.settled(String(card?.['run_id']), 'needs_owner'), 'succeeded');
  assert.match(x.read(), /a tap on your phone or your Mac/);
  assert.equal(x.web.asked.length, 0);
});

/** A log of the boat in two currencies, and then what else is said. */
const boat = (...more: Turn[]): Turn[] => {
  const row = (what: string, minor: number, currency: string): JsonObject => ({
    ...{ what, paid: { minor, currency } },
  });
  const fields = [
    { name: 'what', type: 'text' },
    { name: 'paid', type: 'money' },
  ];
  return [
    calls('tracker', 'define', { collection: 'boat-costs', fields, row: row('paint', 10_000, 'EUR') }),
    calls('tracker', 'upsert', { collection: 'boat-costs', values: row('rope', 10_800, 'USD') }),
    ...[says('Written down.'), ...more],
  ];
};
const LOG = 'Start a log for the boat: paint 100 euros, rope 108 dollars';
const boatIn = (oneSumIn?: string): Turn =>
  calls('tracker', 'query', {
    collection: 'boat-costs',
    ...(oneSumIn === undefined ? {} : { oneSumIn }),
  });

test('lookups.rates: one sum over two currencies asks once for the list of the day, and tells the bank nothing', async (t) => {
  const x = await lab(
    t,
    boat(
      ...[boatIn(), says('100 euros and 108 dollars.')],
      ...[boatIn('EUR'), says('200 euros.')],
      ...[boatIn('EUR'), says('200 euros.')],
    ),
  );
  assert.equal(await x.ask(LOG), 'succeeded');
  assert.equal(await x.ask('What did the boat cost?'), 'succeeded');
  assert.deepEqual([x.questions().length, x.web.asked.length], [0, 0], 'nobody has asked for one sum');

  assert.equal(await x.ask('And in one sum, in euros?'), 'needs_owner', x.d.lines.slice(-8).join(''));
  const [question] = x.questions();
  assert.match(question?.prompt ?? '', /Europe’s central bank.*never hears your amounts.*Connections/);
  assert.equal(x.web.asked.length, 0, 'nothing leaves before the yes');
  assert.equal(await x.answer({ option: 'Yes' }), 'succeeded', x.d.lines.slice(-8).join(''));
  assert.match(x.read(), /200\.00 EUR/);
  assert.match(x.read(), /1 USD = 0\.925926 EUR/);
  assert.match(x.read(), /the European Central Bank/);

  assert.equal(await x.ask('Once more?'), 'succeeded');
  assert.deepEqual([x.questions().length, x.web.hits(RATES), x.web.asked.length], [1, 1, 1]);
  const [asked] = x.web.asked;
  assert.equal(asked?.path, '/stats/eurofxref/eurofxref-daily.xml', 'neither an amount nor a currency');
});

test('lookups.rates: after a "Not now", and with a bank that is silent, the sums stay per currency', async (t) => {
  for (const [option, why, asked] of [
    ['Not now', /noOneSum/, 0],
    ['Yes', /central bank does not answer at the moment/, 1],
  ] as const) {
    const x = await lab(t, boat(boatIn('EUR'), says('100 euros and 108 dollars.')));
    x.web.set(RATES, { status: 503 });
    assert.equal(await x.ask(LOG), 'succeeded');
    assert.equal(await x.ask('In one sum?'), 'needs_owner');
    assert.equal(await x.answer({ option }), 'succeeded', x.d.lines.slice(-8).join(''));
    assert.match(x.read(), why);
    assert.match(x.read(), /100\.00 EUR.*108\.00 USD/s);
    assert.doesNotMatch(x.read(), /"oneSum\\?":/);
    assert.equal(x.web.hits(RATES) > 0, asked === 1);
  }
});
