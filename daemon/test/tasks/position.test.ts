import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { numbersOf } from '../../src/tasks/rules/so-far.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type Decides, calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';

// Behind each result of the work stands how far it is, and a change of the owner holds for the run that is under way.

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
const fetches = (url: string): Turn => calls('web_fetch', { op: 'fetch', urls: [url] });
const CHANGED = /The owner has changed the task trip meanwhile/g;

test('position: each result says how far the work is, and a correction makes a new revision that the run is told once', async (t) => {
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
  let turns: Turn[] = [];
  const heard: string[] = [];
  const d = await teachDay(t, {
    ...{ web, tools: [booker], writes: () => TRIP },
    chat: decidesBy(teaches, (seen) => {
      heard.push(textOf(seen));
      return turns.shift() ?? says('All right.');
    }),
  });
  const plan = (): Record<string, unknown> | undefined => d.rows('SELECT rev, version FROM task_runs')[0];
  assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', d.lines.slice(-8).join(''));
  const thread = await d.thread();
  turns = [fetches(ORG), calls('booker', { op: 'press' }), fetches(COM), says('Both are read.')];
  assert.equal(await d.ask(thread, `Trip, please: ${ORG} ${COM}`), 'needs_owner');
  assert.match(heard.at(-1) ?? '', /Where the task trip stands, by the record: done: 1; still open: 2\./);
  const before = plan();
  assert.equal(before?.['rev'], 1);

  // It waits for the owner, who corrects the task in another talk.
  await d.ask(await d.thread(), 'Change Trip: never open example.net.');
  assert.match(JSON.stringify(d.task('trip')?.rules), /never open example\.net/i);
  const after = plan();
  assert.equal(after?.['rev'], 2);
  assert.notEqual(after['version'], before['version']);

  const run = await d.approve();
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
  const last = heard.at(-1) ?? '';
  assert.equal([...last.matchAll(CHANGED)].length, 1, 'it is told once');
  assert.match(last, /Where the task trip stands, by the record: done: 1, 2\./);
});

test('position: many numbers stand in few words', () => {
  assert.equal(numbersOf([1]), '1');
  assert.equal(numbersOf([1, 2]), '1, 2');
  assert.equal(numbersOf([1, 2, 3, 4, 6]), '1 to 4, 6');
  const odd = Array.from({ length: 14 }, (_, i) => 2 * i + 1);
  assert.equal(numbersOf(odd), '1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23 and 2 more');
});
