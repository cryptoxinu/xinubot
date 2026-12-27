import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { fitting } from '../../src/capture/fitting.ts';
import LOOK_ALIKES from '../../src/capture/look-alikes.json' with { type: 'json' };
import { hasOtherHome } from '../../src/capture/one-home.ts';
import { readings } from '../../src/capture/patterns.ts';
import { wishOf } from '../../src/capture/words.ts';
import { read as readModel } from '../../src/model-control/words.ts';
import { usualParts } from '../../src/reminders/dayparts.ts';
import { grammar } from '../../src/reminders/grammar.ts';
import { shippedTemplates } from '../../src/trackers/templates.ts';
import { item } from '../support/capture-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { says } from '../support/teach-day.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { RUNS, captureLab, today } from './support/lab.ts';

/** Which code answers a sentence. `none`: a model does, which teaches, remembers and writes the wiki. */
type Home = 'tracker' | 'reminder' | 'model' | 'none';
const SENTENCES: readonly (readonly [string, Home])[] = [
  ['ran 5k', 'tracker'],
  ['I ran five k this morning', 'tracker'],
  ['Jogged 7.5 km yesterday', 'tracker'],
  ['ran 3 km 2 days ago', 'tracker'],
  ['coffee 4,20', 'tracker'],
  ['a coffee for 3 euros', 'tracker'],
  ['paid the plumber 240 euros', 'tracker'],
  ['spent 12.50 euros on lunch', 'tracker'],
  ['bought shoes for 89 euros', 'tracker'],
  ['bezahlt 30 euro für parken', 'tracker'],
  ['stop tracking runs', 'tracker'],
  ['stop logging my coffees', 'tracker'],
  ['Remind me tomorrow at 7 to run 5k', 'reminder'],
  ['Remind me in 20 minutes to pay the plumber', 'reminder'],
  ['Remind me on 24 January at 9:00 to buy coffee', 'reminder'],
  ['Remind me that I ran 5k', 'none'],
  ['ran 5k, and always log my runs like this', 'none'],
  ['From now on I run 5k', 'none'],
  ['Always write my runs down', 'none'],
  ['Every morning I run 5k', 'none'],
  ['remember that I ran 5k', 'none'],
  ['Remember: the plumber costs 240 euros', 'none'],
  ['forget that I ran 5k', 'none'],
  ['Forget the plumber', 'none'],
  ['add ran 5k to the wiki', 'none'],
  ['Add this to the wiki: coffee 4,20', 'none'],
  ['start a page on running', 'none'],
  ['5k is also called parkrun', 'none'],
  ['How far did I run this week?', 'none'],
  ['show me my runs', 'none'],
  ['what did I pay the plumber', 'none'],
  ['how many coffees did I have', 'none'],
  ['Ran 5k with Tom and he paid 20 euros', 'none'],
  ['I want to run 5k', 'none'],
  ['Pay the plumber 240 euros', 'none'],
  ['Book a table for 5', 'none'],
  ['switch to another model', 'model'],
  ['use another model for this talk', 'model'],
  ['No, 6', 'none'],
  ['Thanks, that was 5k well spent', 'none'],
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
/** The model answers, and memory takes every sentence that it is shown for a fact, which is the most it could keep. */
const keepsAll = (seen: Seen): Turn => {
  const text = seen.blocks.map((b) => b.text ?? '').join('\n');
  const said = /<owner_said>\n([^]*?)\n<\/owner_said>/.exec(text)?.[1];
  if (said === undefined) return says('Fine.');
  return says(JSON.stringify({ items: [item({ value: said, span: said })] }));
};
/** Everything that a sentence of the owner can become, each counted where it is kept. */
const KEPT = {
  tracker: `SELECT (SELECT count(*) FROM record_history) + (SELECT count(*) FROM collections WHERE put_away_at IS NOT NULL) AS n`,
  reminder: 'SELECT count(*) AS n FROM automations',
  model: `SELECT (SELECT count(*) FROM model_changes) + (SELECT count(*) FROM cards WHERE kind = 'model_picker') AS n`,
  // One that is left was looked at and not taken: it has its home elsewhere, or none.
  task: `SELECT (SELECT count(*) FROM taught WHERE state <> 'left' AND home <> 'memory') + (SELECT count(*) FROM task_runs) AS n`,
  memory: 'SELECT count(*) AS n FROM facts',
} as const;
const ANSWERS: ReadonlySet<unknown> = new Set(['capture', 'reminders', 'model-control']);
const HANDLER = { tracker: 'capture', reminder: 'reminders', model: 'model-control' } as const;

async function wholeDay(t: TestContext) {
  const d = await wholeDaemon(t, keepsAll, { background: true });
  for (const part of [
    'bots',
    'tasks',
    'memory',
    'model-control',
    'attention',
    'trackers',
    'capture',
  ] as const)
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
  const counts = (): Record<keyof typeof KEPT, number> =>
    Object.fromEntries(
      Object.entries(KEPT).map(([home, sql]) => [home, Number(d.rows(sql)[0]?.['n'])]),
    ) as never;
  /** Says it, waits until every reader is done, and gives where something was written and which code has answered. */
  const hears = async (thread: string, words: string): Promise<{ homes: string[]; by: unknown }> => {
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
    const homes = Object.keys(KEPT).filter(
      (h) => after[h as keyof typeof KEPT] !== before[h as keyof typeof KEPT],
    );
    const [run] = d.rows(
      'SELECT handled_by FROM runs WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1',
      thread,
    );
    return { homes, by: run?.['handled_by'] ?? null };
  };
  return { d, hears };
}

test('capture.one_home: through the whole daemon each of 40 sentences is written in one place at most, and in the one that is meant', async (t) => {
  assert.equal(SENTENCES.length, 40);
  const { d, hears } = await wholeDay(t);
  const wrong: string[] = [];
  for (const [words, home] of SENTENCES) {
    // One that an earlier sentence has ended reads this one all the same.
    d.store.tx((tx) => tx.prepare('UPDATE collections SET put_away_at = NULL').run([]));
    const { homes, by } = await hears(await d.thread(), words);
    const isRight =
      home === 'none'
        ? homes.length <= 1 && !ANSWERS.has(by) && !homes.some((h) => h in HANDLER)
        : homes.join() === home && by === HANDLER[home];
    if (!isRight) wrong.push(`${words}: ${homes.join(' and ') || 'nowhere'}, by ${String(by)}`);
  }
  assert.deepEqual(wrong, []);
});

test('capture.one_home: below an open reminder an entry is its answer or the model’s, and no row; behind its end it is one', async (t) => {
  const { d, hears } = await wholeDay(t);
  assert.deepEqual(await hears(await d.thread(), 'Remind me in 20 minutes to run 5k'), {
    ...{ homes: ['reminder'], by: 'reminders' },
  });
  await d.waited(21 * 60_000);
  const open = () => d.rows("SELECT thread_id FROM cards WHERE kind = 'reminder' AND state = 'open'");
  await until('it comes', () => open().length === 1);
  const there = String(open()[0]?.['thread_id']);
  const ran = await hears(there, 'ran 5k');
  assert.ok(!ran.homes.includes('tracker') && ran.homes.length <= 1, ran.homes.join());
  assert.notEqual(ran.by, 'capture');
  // In a talk of its own the same words are an entry, whatever stands open elsewhere.
  assert.deepEqual(await hears(await d.thread(), 'ran 5k'), { homes: ['tracker'], by: 'capture' });
  const done = await hears(there, 'I did it');
  assert.ok(!done.homes.includes('tracker'), done.homes.join());
});

test('capture.one_home: of 40 sentences none is read by two grammars, so that no order between them decides', async (t) => {
  assert.equal(SENTENCES.length, 40);
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  x.tracker('coffees', COFFEES);
  const templates = x.port('trackers').templates();
  const at = x.clock.now();
  const homesOf = (words: string): Home[] => {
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
  const wrong = SENTENCES.flatMap(([words, home]) => {
    const found = homesOf(words);
    const isRight = home === 'none' ? found.length === 0 : found.length === 1 && found[0] === home;
    return isRight ? [] : [`${words}: ${found.join(' and ') || 'none'}`];
  });
  assert.deepEqual(wrong, []);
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
