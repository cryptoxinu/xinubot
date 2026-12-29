import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { fitting } from '../../src/capture/fitting.ts';
import LOOK_ALIKES from '../../src/capture/look-alikes.json' with { type: 'json' };
import { hasOtherHome } from '../../src/capture/one-home.ts';
import { readings } from '../../src/capture/patterns.ts';
import { wishOf } from '../../src/capture/words.ts';
import { read as readModel } from '../../src/model-control/words.ts';
import { usualParts } from '../../src/reminders/dayparts.ts';
import { grammar } from '../../src/reminders/grammar.ts';
import { shippedTemplates } from '../../src/trackers/templates.ts';
import { calls } from '../documents/support/talk.ts';
import { item } from '../support/capture-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { decidesBy, says } from '../support/teach-day.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { RUNS, captureLab, today } from './support/lab.ts';

/** Everything that a sentence of the owner can become, each counted where it is kept. */
const KEPT = {
  /** Each row that was written or changed, and each tracker that was put away. */
  tracker: `SELECT (SELECT count(*) FROM record_history) + (SELECT count(*) FROM collections WHERE put_away_at IS NOT NULL) AS n`,
  reminder: 'SELECT count(*) AS n FROM automations',
  model: `SELECT (SELECT count(*) FROM model_changes) + (SELECT count(*) FROM cards WHERE kind = 'model_picker') AS n`,
  // One that is left was looked at and not taken: it has its home elsewhere, or none.
  task: `SELECT (SELECT count(*) FROM taught WHERE state <> 'left' AND home <> 'memory') + (SELECT count(*) FROM task_runs) AS n`,
  memory: 'SELECT count(*) AS n FROM facts',
} as const;
type Home = keyof typeof KEPT;
/** The code that answers without a model, for the homes that have some. */
const HANDLER: Partial<Record<Home, string>> = {
  ...{ tracker: 'capture', reminder: 'reminders', model: 'model-control' },
};
interface Case {
  words: string;
  /** Where it is written, once. Null: it leaves nothing behind. */
  home: Home | null;
  /** It says two things, and this is the home of the second. */
  also?: Home;
  /** A model has to answer it, although its home has code. */
  isModels?: true;
  /** What the model that answers it calls. */
  calls?: JsonObject;
  /** What it says the sentence is, when the note beside it asks. */
  teaches?: string;
}
const byCode = (home: Home, ...all: string[]): Case[] => all.map((words) => ({ words, home }));
const SENTENCES: readonly Case[] = [
  ...byCode(
    'tracker',
    ...['ran 5k', 'I ran five k this morning', 'Jogged 7.5 km yesterday', 'ran 3 km 2 days ago'],
    ...['coffee 4,20', 'a coffee for 3 euros', 'paid the plumber 240 euros', 'spent 12.50 euros on lunch'],
    ...['bought shoes for 89 euros', 'bezahlt 30 euro für parken', 'stop tracking runs'],
    'stop logging my coffees',
  ),
  ...byCode(
    'reminder',
    ...['Remind me tomorrow at 7 to run 5k', 'Remind me in 20 minutes to pay the plumber'],
    'Remind me on 24 January at 9:00 to buy coffee',
  ),
  ...byCode('model', 'switch to another model', 'use another model for this talk'),
  // How things are to be done: the tasks and rules.
  {
    ...{ words: 'ran 5k, and always log my runs like this', home: 'task', teaches: 'bot_rule' },
    // The run itself, which is no part of the rule (rule 69 of L91).
    ...{ also: 'tracker', calls: { op: 'upsert', collection: 'runs', values: { distance: 5 } } },
  },
  { words: 'Always write my runs down', home: 'task', teaches: 'bot_rule' },
  // What stays so, or is to be known: memory.
  { words: 'From now on I run 5k', home: 'memory' },
  { words: 'Every morning I run 5k', home: 'memory' },
  { words: 'remember that I ran 5k', home: 'memory' },
  { words: 'Remember: the plumber costs 240 euros', home: 'memory' },
  { words: 'I want to run 5k', home: 'memory' },
  { words: '5k is also called parkrun', home: 'memory' },
  // More than the pattern of the tracker reads, so a model writes its row.
  {
    ...{ words: 'Ran 5k with Tom and he paid 20 euros', home: 'tracker', isModels: true },
    calls: { op: 'upsert', collection: 'runs', values: { distance: 5 } },
  },
  // Nothing was told in these: a question, an order, a thing to forget, or words about nothing that is there. The wiki has
  // no tool yet, so what is meant for it is written nowhere.
  ...[
    ...['Remind me that I ran 5k', 'forget that I ran 5k', 'Forget the plumber', 'add ran 5k to the wiki'],
    ...['Add this to the wiki: coffee 4,20', 'start a page on running', 'How far did I run this week?'],
    ...['show me my runs', 'what did I pay the plumber', 'how many coffees did I have'],
    ...['Pay the plumber 240 euros', 'Book a table for 5', 'No, 6', 'Thanks, that was 5k well spent'],
  ].map((words): Case => ({ words, home: null })),
];
const COFFEES = RUNS.replace('ran|run|jogged', 'coffee|coffees')
  .replace('type: number }', 'type: money }')
  .replace('type: number, unit: km', 'type: money, unit: EUR');

/** It takes any words for the name of a thing, so also "Remember: the plumber": only the look at other homes stops it. */
const PRICES = `
fields:
  - { name: date, type: date }
  - { name: what, type: text }
  - { name: price, type: money }
  - { name: ref, type: text }
key: [ref]
writers: [primary]
capture:
  - words: ['{what}', 'cost|costs', '{price}']
    slots: [{ field: what, type: text }, { field: price, type: money }]
`;
/** What the models of the day do with the sentence that is said now. */
function modelsOf(now: () => Case) {
  const answers = decidesBy(
    () => {
      const { teaches } = now();
      return teaches === undefined ? null : { as: teaches };
    },
    (seen: Seen): Turn => {
      const { calls: args } = now();
      const isDone = seen.blocks.at(-1)?.body.includes('tool_result') === true;
      return args === undefined || isDone ? says('Fine.') : calls('tracker', args);
    },
  );
  const both = (seen: Seen): Turn => {
    const [turn, { calls: args, also }] = [answers(seen), now()];
    const isTeaching = turn.events.some((e) => 'tool_call' in e);
    if (also === undefined || args === undefined) return turn;
    return isTeaching ? { events: [...calls('tracker', args).events.slice(0, 1), ...turn.events] } : says('');
  };
  return (seen: Seen): Turn => {
    const text = seen.blocks.map((b) => b.text ?? '').join('\n');
    const said = /<owner_said>\n([^]*?)\n<\/owner_said>/.exec(text)?.[1];
    if (said === undefined) return both(seen);
    // Memory takes for a fact all that has a home, which is the most that it could keep: only code can stop the second one.
    const { home, isModels } = now();
    const items = home === null || isModels === true ? [] : [item({ value: said, span: said })];
    return says(JSON.stringify({ items }));
  };
}
type Counts = Record<Home, number>;
const NOWHERE: Counts = { tracker: 0, reminder: 0, model: 0, task: 0, memory: 0 };
const once = (...homes: (Home | null | undefined)[]): Counts => ({
  ...NOWHERE,
  ...Object.fromEntries(homes.flatMap((home) => (home == null ? [] : [[home, 1]]))),
});

/**
 * Noon, wherever this runs. Between midnight and five no code reads "tomorrow", because nobody knows which day it is, and on
 * the 24th of January "24 January" is not ahead.
 */
const NOON = new Date(2027, 0, 14, 12).getTime();

async function wholeDay(t: TestContext, o: { atOnce?: true } = {}) {
  let now: Case = { words: '', home: null };
  const d = await wholeDaemon(
    t,
    modelsOf(() => now),
    { background: true, clockOff: NOON - Date.now() },
  );
  for (const part of [
    'bots',
    'tasks',
    'memory',
    'model-control',
    'attention',
    'trackers',
    'capture',
  ] as const)
    if (o.atOnce !== true)
      assert.equal(await d.host.need(part), 'ready', `${part}: ${d.lines.slice(-8).join('')}`);
  const put = (slug: string, text: string): void =>
    d.store.tx((tx) => {
      d.host.port('homeRepo').commitIn(tx, {
        ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' } },
        files: [{ path: `spaces/personal/trackers/${slug}.yaml`, text }],
      });
    });
  put('runs', RUNS);
  put('coffees', COFFEES);
  put('prices', PRICES);
  const counts = (): Counts =>
    Object.fromEntries(
      Object.entries(KEPT).map(([home, sql]) => [home, Number(d.rows(sql)[0]?.['n'])]),
    ) as never;
  /** Says it, waits until every reader is done, and gives what was written in each home and which code has answered. */
  const hears = async (thread: string, said: Case): Promise<{ wrote: Counts; by: unknown }> => {
    now = said;
    const { words } = said;
    const before = counts();
    assert.equal(await d.ask(thread, words), 'succeeded', `${words}: ${d.lines.slice(-8).join('')}`);
    await until(
      `memory has read "${words}"`,
      () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0,
    );
    await until(
      `it is settled what "${words}" teaches`,
      () => d.rows("SELECT 1 FROM taught WHERE state = 'open'").length === 0,
    );
    const after = counts();
    const wrote = Object.fromEntries(
      Object.entries(after).map(([home, n]) => [home, n - before[home as Home]]),
    ) as Counts;
    const [run] = d.rows(
      'SELECT handled_by FROM runs WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1',
      thread,
    );
    return { wrote, by: run?.['handled_by'] ?? null };
  };
  return { d, hears };
}

test('capture.one_home: through the whole daemon each of 40 sentences is written once, in the home that is meant and in no other', async (t) => {
  assert.equal(SENTENCES.length, 40);
  const { d, hears } = await wholeDay(t);
  const [found, meant]: [unknown[], unknown[]] = [[], []];
  for (const said of SENTENCES) {
    // One that an earlier sentence has ended reads this one all the same.
    d.store.tx((tx) => tx.prepare('UPDATE collections SET put_away_at = NULL').run([]));
    const { wrote, by } = await hears(await d.thread(), said);
    const { words, home, also, isModels } = said;
    found.push({ words, ...wrote, by });
    const code = home === null || isModels === true ? undefined : HANDLER[home];
    meant.push({ words, ...once(home, also), by: code ?? null });
  }
  assert.deepEqual(found, meant);
});

test('capture.one_home: a reminder that is said right after a start, before the part that keeps them has begun, is made', async (t) => {
  const { d, hears } = await wholeDay(t, { atOnce: true });
  const stateOf = (part: string) => d.host.health().find((x) => x.module === part)?.state;
  assert.equal(stateOf('scheduler'), 'starting');
  const words = 'Remind me tomorrow at 7 to run 5k';
  assert.deepEqual(await hears(await d.thread(), { words, home: 'reminder' }), {
    ...{ wrote: once('reminder'), by: 'reminders' },
  });
  // It is there when that part begins, and comes at its time.
  await d.waited(20 * 60 * 60_000);
  const open = () => d.rows("SELECT 1 FROM cards WHERE kind = 'reminder' AND state = 'open'");
  await until('it comes', () => open().length === 1);
});

test('capture.one_home: the first entry, which a model writes down, is a row and no memory beside it', async (t) => {
  const { d, hears } = await wholeDay(t);
  const swam: Case = {
    ...{ words: 'Swam 2 km', home: 'tracker' },
    calls: {
      ...{ op: 'define', collection: 'swims', fields: [{ name: 'distance', type: 'number' }] },
      row: { distance: 2 },
      capture: [{ words: ['swam'], slots: [{ field: 'distance', type: 'number', unit: 'km' }] }],
    },
  };
  assert.deepEqual(await hears(await d.thread(), swam), { wrote: once('tracker'), by: null });
  assert.deepEqual(await hears(await d.thread(), { words: 'swam 3 km', home: 'tracker' }), {
    ...{ wrote: once('tracker'), by: 'capture' },
  });
});

test('capture.one_home: below an open reminder an entry is its answer or the model’s, and no row; behind its end it is one', async (t) => {
  const { d, hears } = await wholeDay(t);
  assert.deepEqual(
    await hears(await d.thread(), { words: 'Remind me in 20 minutes to run 5k', home: 'reminder' }),
    { wrote: once('reminder'), by: 'reminders' },
  );
  await d.waited(21 * 60_000);
  const open = () => d.rows("SELECT thread_id FROM cards WHERE kind = 'reminder' AND state = 'open'");
  await until('it comes', () => open().length === 1);
  const there = String(open()[0]?.['thread_id']);
  const ran = await hears(there, { words: 'ran 5k', home: null });
  assert.equal(ran.wrote.tracker, 0);
  assert.notEqual(ran.by, 'capture');
  // In a talk of its own the same words are an entry, whatever stands open elsewhere.
  assert.deepEqual(await hears(await d.thread(), { words: 'ran 5k', home: 'tracker' }), {
    ...{ wrote: once('tracker'), by: 'capture' },
  });
  const done = await hears(there, { words: 'I did it', home: null });
  assert.equal(done.wrote.tracker, 0);
});

test('capture.one_home: of 40 sentences none is read by two grammars, so that no order between them decides', async (t) => {
  assert.equal(SENTENCES.length, 40);
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  x.tracker('coffees', COFFEES);
  const templates = x.port('trackers').templates();
  const at = x.clock.now();
  const homesOf = (words: string): string[] => {
    const said = grammar.read(words, at, 'Europe/Berlin', usualParts(), 'work');
    // "No, 6" is about a reminder only while the line of one stands right above, and here there is none.
    const isOfLast = said !== null && 'ref' in said && 'last' in said.ref;
    const fits = x.store.readTx((r) => fitting(r, { words, space: 'work', at, templates }));
    const isEntry = !hasOtherHome(words) && fits !== null && fits.length > 0;
    return [
      ...(said !== null && !('held' in said) && !isOfLast ? (['reminder'] as const) : []),
      ...(readModel(words) !== null ? (['model'] as const) : []),
      ...(isEntry || wishOf(words) !== null ? (['tracker'] as const) : []),
    ];
  };
  const byItsCode = ({ home, isModels }: Case): string[] =>
    home === null || isModels === true || HANDLER[home] === undefined ? [] : [home];
  assert.deepEqual(
    SENTENCES.map((s) => [s.words, homesOf(s.words)]),
    SENTENCES.map((s) => [s.words, byItsCode(s)]),
  );
});

test('capture.one_home: no sentence that only sounds like an entry is one of the trackers that ship', async (t) => {
  const x = await captureLab(t);
  const how = (fields: Parameters<typeof readings>[2]['fields']) => ({
    ...{ fields, today: today(x), currencies: new Set(['EUR']) },
  });
  const found = shippedTemplates().flatMap(({ slug, fields, capture = [] }) =>
    capture.flatMap((p) =>
      LOOK_ALIKES.filter((s) => readings(p, s, how(fields)).length > 0).map((s) => `${slug}: ${s}`),
    ),
  );
  assert.deepEqual(found, []);
});
