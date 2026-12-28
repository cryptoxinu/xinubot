import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MessageBlock } from '@xinu/proto';
import type { DaemonModule } from '../../src/host.ts';
import { codesOf } from '../../src/tasks/teach/codes.ts';
import { filesOf } from '../../src/tasks/teach/files.ts';
import { putItem } from '../support/vault-row.ts';
import { asksCheckpoint, checkpoint, withShortLegs } from '../support/checkpoints.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import {
  type Decides,
  type TeachDay,
  calls,
  decidesBy,
  proposal,
  says,
  teachDay,
} from '../support/teach-day.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';

// Whatever ends the run of a task, code has the last word on it: what is missing and how each rule stands.

const CHEAP = 'Never above 900 euros.';
const NO_BASIC = 'Leave out the Basic cabin.';
const TEACHES = `Whenever I ask for a trip, check fares at example.org and then at example.com. ${CHEAP} ${NO_BASIC}`;
const TRIP: JsonObject = proposal({
  ...{ title: 'Trip', when: 'Whenever I ask for a trip' },
  sources: ['example.org', 'example.com'].map((x) => ({ label: x, name: x, site: x })),
  steps: [
    { words: 'check fares at example.org', source: 'example.org' },
    { words: 'then at example.com', source: 'example.com' },
  ],
  rules: [
    { words: CHEAP, check: JSON.stringify({ kind: 'limit', field: 'price', op: 'max', value: '900 euros' }) },
    {
      words: NO_BASIC,
      check: JSON.stringify({ kind: 'leave_out', field: 'cabin', op: 'eq', value: 'Basic' }),
    },
  ],
});
const [ORG, COM] = ['https://example.org/fares', 'https://example.com/fares'];
const teaches: Decides = (words) => (words.startsWith('Whenever') ? { as: 'task' } : null);
const fetches = (...urls: string[]): Turn => calls('web_fetch', { op: 'fetch', urls });
const TABLE = [
  '| Where | Price | Cabin |',
  '|---|---|---|',
  '| example.org | 950 EUR | Economy |',
  '| example.com | 400 EUR | Basic |',
  '| example.com | 600 EUR | Economy |',
].join('\n');

interface Plan {
  rules?: { id: string; state: string }[];
}
/** A turn, or what makes one at the moment in which it is asked for. */
type Plays = Turn | (() => Turn);
interface Day {
  d: TeachDay;
  /** Asks for a trip, plays these turns and gives the run. */
  trip: (...turns: Plays[]) => Promise<string>;
  /** The same for any words. */
  asks: (words: string, ...turns: Plays[]) => Promise<string>;
  /** What code has said in a run. */
  lines: (runId: string) => string;
  row: (runId: string) => { end: unknown; plan: Plan };
}
async function day(t: TestContext, stepLimit?: number, trip = TRIP): Promise<Day> {
  const web = await startFixtureWeb(t);
  for (const url of [ORG, COM]) web.set(url.replace('https://', ''), { body: page('Fares', LONG) });
  const booker = fakeTool(
    'booker',
    { press: { effect: 'external_effect' } },
    {
      facts: () =>
        Promise.resolve(factsOf({ target: { origin: ORG, control: 'Next' }, payload: new Uint8Array([1]) })),
    },
  );
  let turns: Plays[] = [];
  let stretch = 0;
  const talk = decidesBy(teaches, () => {
    const next = turns.shift() ?? says('All right.');
    return typeof next === 'function' ? next() : next;
  });
  const d = await teachDay(t, {
    ...{ web, tools: [booker], writes: () => trip },
    ...(stepLimit === undefined
      ? {}
      : { swap: (m: DaemonModule) => (m.name === 'agent-loop' ? withShortLegs(m, stepLimit) : m) }),
    // Two that are the same would say that the work stands still.
    chat: (seen) => (asksCheckpoint(seen) ? says(checkpoint(`Stretch ${++stretch} is over.`)) : talk(seen)),
  });
  assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(
    d.task('trip')?.rules.map((r) => r.check?.kind),
    ['limit', 'leave_out'],
    JSON.stringify(d.task('trip')),
  );
  const asks: Day['asks'] = async (words, ...given) => {
    turns = given;
    const { runId } = await d.phone.send(await d.thread(), words);
    await d.settled(runId as string);
    return runId as string;
  };
  return {
    ...{ d, asks },
    trip: (...given) => asks(`Trip, please: ${ORG} ${COM}`, ...given),
    lines: (runId) =>
      d
        .rows("SELECT blocks FROM messages WHERE run_id = ? AND role = 'system' ORDER BY n", runId)
        .flatMap((m) => JSON.parse(String(m['blocks'])) as (MessageBlock & { checkpoint?: true })[])
        .flatMap((b) => (b.type === 'text' && b.checkpoint !== true ? [b.text] : []))
        .join('\n'),
    row(runId) {
      const [x] = d.rows('SELECT end, plan FROM task_runs WHERE run_id = ?', runId);
      return { end: x?.['end'], plan: JSON.parse((x?.['plan'] ?? '{}') as string) as Plan };
    },
  };
}

test('close: code mends the answer, and says what was not kept, whatever the model claims', async (t) => {
  const { d, trip, lines, row } = await day(t);
  const run = await trip(fetches(ORG), fetches(COM), says(`All your rules are kept.\n\n${TABLE}`));
  const [answer] = d.rows("SELECT blocks FROM messages WHERE run_id = ? AND role = 'bot'", run);
  const shown = String(answer?.['blocks']);
  assert.match(shown, /600 EUR/);
  assert.doesNotMatch(shown, /400 EUR/);
  assert.match(shown, /Left out 1 row by your rule/);
  assert.match(lines(run), /Not kept: "Never above 900 euros", by .*950 EUR/);
  assert.match(lines(run), /Your rule kept/);
  assert.equal(row(run).end, 'partly');
});

test('close: a model that breaks off, says nothing or is stopped leaves no run without an end and its words', async (t) => {
  const { d, trip, lines, row } = await day(t);
  const broken = await trip(fetches(ORG), { events: [{ error: { code: 'invalid_argument', status: 400 } }] });
  assert.equal(row(broken).end, 'partly');
  assert.match(lines(broken), /Not all of this was done\.\nNo sign that step 2/);

  const silent = await trip(fetches(ORG), says(''));
  assert.equal(row(silent).end, 'partly');
  assert.match(lines(silent), /No sign that step 2/);

  const stopped = await trip(fetches(ORG), calls('booker', { op: 'press' }));
  const [thread] = d.rows('SELECT thread_id AS id FROM runs WHERE id = ?', stopped);
  await d.phone.send(String(thread?.['id']), 'Stop');
  await until('it is over', () => row(stopped).end !== null);
  assert.equal(row(stopped).end, 'stopped');
  assert.match(lines(stopped), /You stopped this before it was done\.\nNo sign that step 2/);
});

test('close: a long run that came to no place of its task says so, and does not pass for done', async (t) => {
  const { d, trip, lines, row } = await day(t, 2);
  const run = await trip(...[1, 2, 3, 4, 5].map(writesNotes), says('All of it is done.'));
  const [is] = d.rows('SELECT leg, state FROM runs WHERE id = ?', run);
  assert.equal(is?.['state'], 'succeeded');
  assert.ok(Number(is['leg']) > 1, `it was in ${String(is['leg'])} legs`);
  assert.equal(row(run).end, 'partly');
  assert.match(lines(run), /^Not all of this was done\.$/m);
  assert.match(lines(run), /No sign that step 1 \("check fares at example\.org"\) was done\./);
  assert.match(lines(run), /Not checked by code: "Never above 900 euros"/);
});

const writesNotes = (n: number): Turn =>
  calls('files_write', { op: 'write', path: `notes-${n}.md`, content: 'Notes.\n' });

test('close: other work in one stretch and a word that all is done make no task done', async (t) => {
  const { trip, asks, lines, row } = await day(t);
  const other = await trip(writesNotes(1), says('All of it is done.'));
  assert.equal(row(other).end, 'partly');
  assert.match(lines(other), /^Not all of this was done\.$/m);
  assert.match(lines(other), /No sign that step 1 \("check fares at example\.org"\) was done\./);
  assert.match(lines(other), /No sign that step 2 \("then at example\.com"\) was done\./);
  // It was asked for this and has looked nowhere at all.
  const none = await asks('Trip, please.', says('All of it is done.'));
  assert.equal(row(none).end, 'partly');
  assert.match(lines(none), /^Not all of this was done\.\nNo sign that step 1/);
  // Who asks back, and who only speaks of the task, owes no report. Neither of them is done.
  for (const [words, answer] of [
    ['Trip, please.', 'Where to?'],
    ['Trip to Lisbon: how long was it?', 'It was a week.'],
  ] as const) {
    const run = await asks(words, says(answer));
    assert.equal(lines(run), '', words);
    // The row is there, so it is the end that says nothing and not a task that nobody began.
    assert.equal(row(run).end, 'partly', words);
  }
});

test('close: an answer about a task that was meant says in a word when nothing was done for it', async (t) => {
  const { d, asks, lines, row } = await day(t);
  const load = calls('skill', { op: 'load', name: 'trip' });
  for (const [words, ...turns] of [
    ['Trip to Lisbon with the children, something cheap.', says('Take the one at 400 EUR.')],
    ['Trip on Friday: call it off.', says('It is called off.')],
    ['Trip to Lisbon, could you?', load, says('Take the one at 400 EUR.')],
  ] as const) {
    const run = await asks(words, ...turns);
    assert.equal(lines(run), 'Nothing was done for Trip in this answer.', words);
    assert.equal(row(run).end, 'partly', words);
    assert.equal(
      d.rows("SELECT 1 FROM cards WHERE run_id = ? AND kind = 'question'", run).length,
      0,
      'one word, and no question beside it',
    );
  }
});

test('close: a place that no step names is missed too, in the words of the owner', async (t) => {
  const loose = proposal({
    ...{ title: 'Trip', when: 'Whenever I ask for a trip', rules: TRIP['rules'] ?? [] },
    ...{ sources: TRIP['sources'] ?? [], steps: [{ words: 'check fares at example.org', source: null }] },
  });
  const { d, trip, lines, row } = await day(t, undefined, loose);
  assert.ok(
    d.task('trip')?.steps.every((s) => s.source === undefined),
    'its steps are not linked',
  );
  const none = await trip(writesNotes(1), says('All of it is done.'));
  assert.equal(row(none).end, 'partly');
  assert.match(lines(none), /^No sign that anything was looked up here: example\.org\.$/m);
  assert.match(lines(none), /^No sign that anything was looked up here: example\.com\.$/m);
  const one = await trip(fetches(ORG), says('All of it is done.'));
  assert.equal(row(one).end, 'partly');
  assert.doesNotMatch(lines(one), /here: example\.org/);
  assert.match(lines(one), /^No sign that anything was looked up here: example\.com\.$/m);
  const both = await trip(fetches(ORG, COM), says('Both are read.'));
  assert.equal(row(both).end, 'done');
  assert.doesNotMatch(lines(both), /No sign/);
});

test('close: what one leg has checked is in the row, and the end in a later leg still says it', async (t) => {
  const { d, trip, lines, row } = await day(t, 4);
  // The table comes with a call in the first leg, and the last answer has none.
  let before: unknown;
  const run = await trip({ events: [{ text: TABLE }, ...(fetches(ORG).events ?? [])] }, fetches(COM), () => {
    // The run is in its second leg, and nothing has ended it yet.
    [before] = d.rows("SELECT end, json_extract(plan, '$.rules[0].state') AS first FROM task_runs");
    return says('That is all.');
  });
  const [now] = d.rows('SELECT state, leg FROM runs WHERE id = ?', run);
  assert.deepEqual([now?.['state'], Number(now?.['leg']) >= 2], ['succeeded', true], JSON.stringify(now));
  assert.deepEqual({ ...(before as object) }, { end: null, first: 'broken' });
  assert.match(lines(run), /Not kept: "Never above 900 euros", by .*950 EUR/);
  assert.deepEqual(
    row(run).plan.rules?.map((r) => r.state),
    ['broken', 'kept'],
  );
});

test('close: a complete table cannot stand in for a visit, even in the next leg', async (t) => {
  const { d, trip, lines, row } = await day(t, 4);
  const cheap = TABLE.replace('950 EUR', '750 EUR');
  let before: unknown;
  const run = await trip({ events: [{ text: cheap }, ...fetches(ORG).events] }, writesNotes(1), () => {
    [before] = d.rows("SELECT end, plan -> '$.sources' AS places FROM task_runs");
    return says('All done.');
  });
  const [now] = d.rows('SELECT state, leg FROM runs WHERE id = ?', run);
  assert.deepEqual([now?.['state'], Number(now?.['leg']) >= 2], ['succeeded', true]);
  assert.equal(row(run).end, 'partly');
  assert.match(lines(run), /No sign that step 2/);
  const saved = before as { end: null; places: string };
  assert.equal(saved.end, null);
  const places = JSON.parse(saved.places) as { state: string; rows: number }[];
  assert.deepEqual(
    places.map((x) => [x.state, x.rows]),
    [
      ['read', 1],
      ['waiting', 0],
    ],
  );
});

test('close: a complete table alone leaves both visits open', async (t) => {
  const { trip, lines, row } = await day(t);
  const run = await trip(says(TABLE.replace('950 EUR', '750 EUR')));
  assert.equal(row(run).end, 'partly');
  assert.match(lines(run), /No sign that step 1/);
  assert.match(lines(run), /No sign that step 2/);
});

test('close: only a membership, not a login, calls for a code result at its place', async (t) => {
  const { d, trip, lines, row } = await day(t);
  const task = d.task('trip') ?? assert.fail();
  const login = putItem(d, { kind: 'login', title: 'Trip access' });
  const membership = putItem(d, { kind: 'membership', title: 'Trip club' });
  const rule = task.rules[0] ?? assert.fail();
  const given = {
    ...task,
    sources: task.sources.map((s, i) => ({ ...s, items: [i === 0 ? login : membership] })),
    rules: [{ ...rule, words: 'Try every code.', check: { kind: 'codes_all' as const } }],
  };
  d.store.tx((tx) => {
    d.host.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' } },
      files: filesOf('primary', given, 'personal'),
    });
    assert.deepEqual([...codesOf(tx, 'personal', given).has], [given.sources[1]?.id]);
  });
  const run = await trip(fetches(ORG), fetches(COM), says(TABLE));
  assert.equal(row(run).end, 'partly');
  assert.match(lines(run), /Not kept: "Try every code", by example\.com\./);
  assert.doesNotMatch(lines(run), /by example\.org/);
});
