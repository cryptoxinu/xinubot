import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MessageBlock } from '@xinu/proto';
import { type RunIsOver, overHooks } from '../../src/engine/registry.ts';
import { closeQuestions } from '../../src/tools/cards/ask-owner.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation } from '../support/automations.ts';
import { type FixtureWeb, page, startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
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

// Whatever ends the run of a task: its owner reads why, what is missing, and has a button that goes on.

const TEACHES = 'Whenever I ask for a trip, check fares at example.org and then at example.com.';
const TRIP: JsonObject = proposal({
  ...{ title: 'Trip', when: 'Whenever I ask for a trip' },
  sources: ['example.org', 'example.com'].map((x) => ({ label: x, name: x, site: x })),
  steps: [
    { words: 'check fares at example.org', source: 'example.org' },
    { words: 'then at example.com', source: 'example.com' },
  ],
});
const [ORG, COM] = ['https://example.org/fares', 'https://example.com/fares'];
const teaches: Decides = (words) => (words.startsWith('Whenever') ? { as: 'task' } : null);
const fetches = (...urls: string[]): Turn => calls('web_fetch', { op: 'fetch', urls });
const ofSkill = (operation: string, args: JsonObject): Turn =>
  calls('tool_call', { op: 'call', name: 'skill', operation, args });
const LOADS = ofSkill('load', { name: 'trip' });
const BREAKS: Turn = { events: [{ error: { code: 'invalid_argument', status: 400 } }] };
const IS_PART = 'has given you this part';

interface Day {
  d: TeachDay;
  web: FixtureWeb;
  thread: string;
  /** What the talk does next, and what a part does that it has given away. */
  turns: { talk: Turn[]; part: Turn[] };
  /** What each request of the work said, the newest last. */
  heard: string[];
  /** Sends a message, plays these turns and gives the run when it rests. */
  asks: (words: string, ...turns: Turn[]) => Promise<string>;
  /** Presses a button of the card at the end, plays these turns, and gives the run that goes on. */
  presses: (option: string, ...turns: Turn[]) => Promise<string>;
  lines: (runId: string) => string;
  /** The steps by their states, and how the run of the task ended. */
  row: () => { end: unknown; steps: string[] };
}
const linesOf = (rows: Record<string, unknown>[]): string =>
  rows
    .flatMap((m) => JSON.parse(String(m['blocks'])) as MessageBlock[])
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('\n');
async function day(t: TestContext): Promise<Day> {
  const web = await startFixtureWeb(t);
  web.set('example.org/fares', { body: page('Fares', LONG) });
  const booker = fakeTool(
    'booker',
    { press: { effect: 'external_effect' } },
    {
      facts: () =>
        Promise.resolve(factsOf({ target: { origin: ORG, control: 'Next' }, payload: new Uint8Array([1]) })),
    },
  );
  const turns: Day['turns'] = { talk: [], part: [] };
  const heard: string[] = [];
  const d = await teachDay(t, {
    ...{ web, tools: [booker], writes: () => TRIP },
    chat: decidesBy(teaches, (seen: Seen) => {
      const text = textOf(seen);
      heard.push(text);
      return turns[text.includes(IS_PART) ? 'part' : 'talk'].shift() ?? says('All right.');
    }),
  });
  assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(d.task('trip')?.steps.length, 2, JSON.stringify(d.task('trip')));
  const thread = await d.thread();
  return {
    ...{ d, web, thread, turns, heard },
    async asks(words, ...given) {
      turns.talk = given;
      const { runId } = await d.phone.send(thread, words);
      await d.settled(runId as string);
      return runId as string;
    },
    async presses(option, ...given) {
      turns.talk = given;
      const card = d.question(thread) ?? assert.fail(`there is no card with "${option}"`);
      const known = d.rows('SELECT id FROM runs').length;
      await d.phone.answer(card.id, { option });
      await until('it goes on', () => d.rows('SELECT id FROM runs').length > known);
      const [run] = d.rows('SELECT id FROM runs ORDER BY rowid DESC LIMIT 1');
      await d.settled(String(run?.['id']));
      return String(run?.['id']);
    },
    lines: (runId) =>
      linesOf(d.rows("SELECT blocks FROM messages WHERE run_id = ? AND role = 'system' ORDER BY n", runId)),
    row() {
      const [x, ...others] = d.rows('SELECT end, plan FROM task_runs');
      assert.equal(others.length, 0, 'one row, whichever run works on it');
      const { steps = [] } = JSON.parse((x?.['plan'] ?? '{}') as string) as { steps?: { state: string }[] };
      return { end: x?.['end'], steps: steps.map((s) => s.state) };
    },
  };
}
const ASKS = `Trip, please: ${ORG} ${COM}`;

test('five-ends: a budget, a deadline, a limit, a fault and a model error each say why, what is missing, and go on', async (t) => {
  const { d, asks, thread } = await day(t);
  const run = await asks(ASKS, fetches(ORG), calls('booker', { op: 'press' }));
  assert.equal(d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'], 'needs_owner');
  const UNDO = new Error('undo');
  /** The end of this very run, in each way that the engine has for one. */
  const endedBy = (over: RunIsOver): { end: unknown; lines: string; options: string[] } => {
    let was = { end: null as unknown, lines: '', options: [] as string[] };
    assert.throws(
      () =>
        d.store.tx((tx) => {
          for (const hook of overHooks()) hook(tx, run, over);
          const card = tx
            .prepare("SELECT body FROM cards WHERE run_id = ? AND kind = 'question' AND thread_id = ?")
            .get([run, thread]);
          was = {
            end: tx.prepare('SELECT end FROM task_runs WHERE run_id = ?').get([run])?.['end'],
            lines: linesOf(
              tx.prepare("SELECT blocks FROM messages WHERE run_id = ? AND role = 'system'").all([run]),
            ),
            options: (JSON.parse(String(card?.['body'] ?? '{}')) as { options?: string[] }).options ?? [],
          };
          throw UNDO;
        }),
      UNDO,
    );
    return was;
  };
  for (const over of [
    { state: 'out_of_budget', reason: 'run' },
    { state: 'failed', reason: 'timeout' },
    { state: 'failed', reason: 'step_limit' },
    { state: 'failed', reason: 'broken' },
    { state: 'failed', reason: 'provider_error' },
    { state: 'cancelled', reason: 'owner' },
  ] as const) {
    const { end, lines, options } = endedBy(over);
    const isStopped = over.reason === 'owner';
    assert.equal(end, isStopped ? 'stopped' : 'partly', over.reason);
    assert.match(lines, isStopped ? /^You stopped this/ : /^Not all of this was done\./, over.reason);
    assert.match(lines, /No sign that step 2/, over.reason);
    assert.deepEqual(options, ['Go on', 'Leave it'], over.reason);
  }
  // Something may have been done outside, and nobody knows: that is never begun again by one tap.
  const unknown = endedBy({ state: 'outcome_unknown', reason: 'timeout' });
  assert.match(unknown.lines, /No sign that step 2/);
  assert.deepEqual(unknown.options, []);
});

test('five-ends: "Go on" takes the same order up where it was, and the upkeep leaves the button there', async (t) => {
  const { d, web, asks, presses, thread, lines, row, heard } = await day(t);
  web.set('example.com/fares', { body: page('Fares', LONG) });
  const first = await asks(ASKS, fetches(ORG), BREAKS);
  assert.deepEqual(row(), { end: 'partly', steps: ['done'] });
  assert.match(lines(first), /No sign that step 2/);
  d.store.tx((tx) => {
    closeQuestions(tx);
  });
  assert.deepEqual(d.question(thread)?.options, ['Go on', 'Leave it']);
  const next = await presses('Go on', fetches(COM), says('Both are read.'));
  const [run] = d.rows('SELECT root_id, state FROM runs WHERE id = ?', next);
  assert.deepEqual({ ...run }, { root_id: first, state: 'succeeded' });
  assert.match(heard.at(-1) ?? '', /Steps so far, by the record: done: 1/);
  assert.deepEqual(row(), { end: 'done', steps: ['done', 'done'] });
  assert.equal(d.question(thread), null);
  assert.equal(d.rows("SELECT 1 FROM messages WHERE role = 'owner' AND thread_id = ?", thread).length, 1);
});

test('five-ends: without the part that is not possible it goes on with the rest, and later with that part too', async (t) => {
  const { web, asks, presses, d, thread, row, heard } = await day(t);
  web.set('example.com/fares', { status: 404, body: 'gone' });
  await asks(ASKS, fetches(COM), says('That one does not work.'));
  assert.deepEqual(row(), { end: 'partly', steps: ['closed'] });
  assert.deepEqual(d.question(thread)?.options, ['Go on', 'Without it', 'Leave it']);
  await presses('Without it', fetches(ORG), says('The other one is read.'));
  assert.match(heard.at(-1) ?? '', /tried and not possible: 2/);
  assert.deepEqual(row(), { end: 'partly', steps: ['closed', 'done'] });
  // There is nothing else to do beside it now.
  assert.deepEqual(d.question(thread)?.options, ['Go on', 'Leave it']);
  web.set('example.com/fares', { body: page('Fares', LONG) });
  // For ten minutes a page that was gone is not asked for again.
  d.later(11 * 60_000);
  await presses('Go on', fetches(COM), says('Now both.'));
  // The notes of the runs before it stand in the talk too.
  const notes = [...(heard.at(-1) ?? '').matchAll(/Steps so far, by the record: ([^\n]*)/g)];
  assert.equal(notes.at(-1)?.[1], 'done: 1.');
  assert.deepEqual(row(), { end: 'done', steps: ['done', 'done'] });
});

test('five-ends: a button goes when the talk has gone on, and "Leave it" begins nothing', async (t) => {
  const { d, asks, thread, lines } = await day(t);
  const first = await asks(ASKS, fetches(ORG), says('Half of it.'));
  const card = d.question(thread) ?? assert.fail('there is a card');
  await asks('What is the weather like?', says('Fine.'));
  const stateOf = (id: string): unknown => d.rows('SELECT state FROM cards WHERE id = ?', id)[0]?.['state'];
  await until('the old one is closed', () => stateOf(card.id) === 'superseded');
  assert.match(lines(first), /No sign that step 2/);

  await asks(ASKS, fetches(ORG), says('Half of it.'));
  const again = d.question(thread) ?? assert.fail('there is a card');
  const runs = d.rows('SELECT id FROM runs').length;
  await d.phone.answer(again.id, { option: 'Leave it' });
  await until(
    'it is dealt with',
    () => !d.rows('SELECT plan FROM task_runs').some((x) => String(x['plan']).includes(again.id)),
  );
  assert.equal(d.rows('SELECT id FROM runs').length, runs);
});

test('five-ends: the bot closes a step with a reason once it was tried, and the end says whose word that is', async (t) => {
  const { web, asks, lines, row, heard, d, thread } = await day(t);
  web.set('example.com/fares', { body: page('Fares', LONG) });
  const close = ofSkill('close', { step: 2, why: 'nothing_found' });
  const run = await asks(ASKS, fetches(ORG), close, fetches(COM), close, says('Only the first has some.'));
  assert.match(heard.at(-3) ?? '', /step 2 was not closed: nothing was tried at its place yet/);
  assert.deepEqual(row(), { end: 'partly', steps: ['done', 'closed'] });
  assert.match(lines(run), /Not done: step 2 \("then at example\.com"\)\. The bot says: nothing was found\./);
  assert.deepEqual(d.question(thread)?.options, ['Go on', 'Leave it']);
});

test('five-ends: what a part did not do is told where the whole was asked for', async (t) => {
  const { d, turns, thread } = await day(t);
  turns.part = [LOADS, fetches(ORG), says('I read one.')];
  turns.talk = [
    calls('spawn_task', {
      ...{ op: 'spawn', title: 'Fares', instructions: `Do the task "trip" for ${ORG} and ${COM}.` },
      tools: ['web_fetch', 'skill'],
    }),
    says('It has started.'),
  ];
  const { runId } = await d.phone.send(thread, `Give this to somebody: ${ORG} ${COM}`);
  await d.settled(runId as string);
  const told = (): string[] =>
    d
      .rows("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'system' ORDER BY n", thread)
      .map((m) => linesOf([m]))
      .filter((x) => x.includes('Of a part that was handed on:'));
  await until('the owner hears of it', () => told().length > 0);
  await until('nothing runs', () => d.rows('SELECT 1 FROM runs WHERE ended_at IS NULL').length === 0);
  assert.equal(told().length, 1, 'once');
  assert.match(told()[0] ?? '', /Not all of this was done\.\nNo sign that step 2/);
});

test('five-ends: work that was given away is done when the part has done it, and what is missing is told once then', async (t) => {
  const { d, web, turns, thread, row, lines } = await day(t);
  web.set('example.com/fares', { body: page('Fares', LONG) });
  const gives = async (...part: Turn[]): Promise<string> => {
    turns.part = part;
    turns.talk = [
      calls('spawn_task', {
        ...{ op: 'spawn', title: 'Fares', instructions: `Read ${ORG} and ${COM}.`, tools: ['web_fetch'] },
      }),
      says('It has started.'),
    ];
    const { runId } = await d.phone.send(thread, ASKS);
    await d.settled(runId as string);
    await until('nothing runs', () => d.rows('SELECT 1 FROM runs WHERE ended_at IS NULL').length === 0);
    return runId as string;
  };
  const told = (): string =>
    linesOf(d.rows("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'system' ORDER BY n", thread));
  const first = await gives(fetches(ORG, COM), says('Both are read.'));
  assert.deepEqual(row(), { end: 'done', steps: ['done', 'done'] });
  assert.equal(lines(first), '');
  assert.doesNotMatch(told(), /Not all of this|No sign/);

  d.store.tx((tx) => tx.prepare('DELETE FROM task_runs').run([]));
  await gives(says('All of it is done.'));
  assert.equal(row().end, 'partly');
  assert.equal(told().match(/Not all of this was done\./g)?.length, 1, told());
  assert.match(told(), /No sign that step 1.*\nNo sign that step 2/);
});

test('five-ends: a run that nobody reads along with puts what it did not do on a card', async (t) => {
  const { d, turns } = await day(t);
  const app = automationApp(d.phone);
  assert.equal(await d.host.need('scheduler'), 'ready');
  turns.talk = [LOADS, fetches(ORG), says('Half of it.')];
  const made = await app.put(
    automation({
      ...{ prompt: `Do the task "trip" for ${ORG} and ${COM}.`, why: WHY, tools: ['skill', 'web_fetch'] },
      budget: { perRunMicro: 500_000, perDayMicro: 2_500_000 },
      trigger: { kind: 'once', at: d.host.clock.now() + 3000 },
    }),
  );
  await app.enable(made.ref);
  const fired = (): Record<string, unknown> | undefined => d.rows('SELECT state, reason FROM occurrences')[0];
  await until('it is over', () => !['undefined', 'due', 'running'].includes(String(fired()?.['state'])));
  assert.equal(fired()?.['state'], 'done', `${JSON.stringify(fired())} ${d.lines.slice(-12).join('')}`);
  const cards = d.rows("SELECT id, body, created_by FROM cards WHERE kind = 'text'");
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.['created_by'], 'engine');
  assert.match(String(cards[0]?.['body']), /Not all of this was done\..*No sign that step 2/);
  assert.equal(d.rows('SELECT 1 FROM deliveries WHERE card_id = ?', String(cards[0]?.['id'])).length, 1);
  assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'question' AND state = 'open'").length, 0);
});
