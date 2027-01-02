import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { DaemonModule } from '../../src/host.ts';
import { asksCheckpoint, checkpoint, withShortLegs } from '../support/checkpoints.ts';
import { signed } from '../support/engine-start.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { textOf } from '../support/loop-lab.ts';
import { LONG } from '../support/pages.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { type Decides, calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';
import { fakeTool } from '../support/tool-start.ts';

// A task that goes on in a later leg keeps the owner's bans, the order of its steps and how far they were.

const TEACHES =
  'Whenever I ask for a trip, do it in exactly this order: check fares at example.org, then hotels at example.com. Never open example.net.';
const NEVER = 'Never open example.net.';
const TRIP: JsonObject = proposal({
  ...{ title: 'Trip', when: 'Whenever I ask for a trip', exact: true },
  sources: ['example.org', 'example.com'].map((x) => ({ label: x, name: x, site: x })),
  steps: [
    { words: 'check fares at example.org', source: 'example.org' },
    { words: 'then hotels at example.com', source: 'example.com' },
  ],
  rules: [{ words: NEVER, check: null }],
});
const [FARES, HOTELS, DEAL] = [
  'https://example.org/fares',
  'https://example.com/hotels',
  'https://example.net/deal',
];
const teaches: Decides = (words) => (words.startsWith('Whenever') ? { as: 'task' } : null);
const fetches = (...urls: string[]): Turn => calls('web_fetch', { op: 'fetch', urls });
const legsOf = (stepLimit: number) => ({
  swap: (m: DaemonModule) => (m.name === 'agent-loop' ? withShortLegs(m, stepLimit) : m),
});

test('order-in-legs: consecutive sends in different legs each have their own receipt', async (t) => {
  const when = 'Whenever I ask for a dispatch';
  const steps = ['send the summary', 'then send the details'].map((words) => ({ words, source: null }));
  const outbox = fakeTool('outbox', { send: { effect: 'external_effect' } });
  const turns: Turn[] = [];
  const talk = decidesBy(teaches, () => turns.shift() ?? says('All right.'));
  let stretch = 0;
  const d = await teachDay(t, {
    ...legsOf(2),
    tools: [outbox],
    writes: () => proposal({ title: 'Dispatch', when, steps, exact: true }),
    chat: (seen) => (asksCheckpoint(seen) ? says(checkpoint(`Stretch ${++stretch} is over.`)) : talk(seen)),
  });
  d.store.tx((tx) =>
    signed(tx, { kind: 'bot_permission', key: 'primary.mode', value: 'run_everything', at: Date.now() }),
  );
  const words = `${when}, do it in exactly this order: send the summary, then send the details.`;
  assert.equal(await d.ask(await d.thread(), words), 'succeeded');
  assert.equal(d.task('dispatch')?.exact, true);
  turns.push(...['Summary', 'Details'].map((text) => calls('outbox', { op: 'send', text })), says('Done.'));
  const { runId: id } = await d.phone.send(await d.thread(), 'Dispatch, please.');
  assert.ok(typeof id === 'string');
  assert.equal(await d.settled(id), 'succeeded', d.lines.slice(-8).join(''));
  const acts = d.rows(
    `SELECT a.id, s.leg FROM actions a JOIN steps s ON s.id = a.step_id
     WHERE a.run_id = ? AND a.tool = 'outbox' AND a.state = 'confirmed' ORDER BY s.n`,
    id,
  );
  assert.equal(acts.length, 2);
  assert.notEqual(acts[0]?.['leg'], acts[1]?.['leg']);
  const [row] = d.rows('SELECT end, plan FROM task_runs WHERE run_id = ?', id);
  const plan = JSON.parse(String(row?.['plan'])) as { steps: { state: string; action?: string }[] };
  assert.deepEqual(
    plan.steps.map((s) => [s.state, s.action]),
    acts.map((a) => ['done', a['id']]),
  );
  assert.equal(row?.['end'], 'done');
});

test('order-in-legs: a later leg keeps the bans, the order and what was done', async (t) => {
  const web = await startFixtureWeb(t);
  for (const url of [FARES, HOTELS, DEAL])
    web.set(url.replace('https://', ''), { body: page('A page', LONG) });
  const hits = (): number[] => [FARES, HOTELS, DEAL].map((x) => web.hits(x.replace('https://', '')));
  let turns: Turn[] = [];
  let stretch = 0;
  const talk = decidesBy(teaches, () => turns.shift() ?? says('All right.'));
  /** The hits of the pages before each request of the work. */
  const asked: { seen: Seen; hits: number[] }[] = [];
  const d = await teachDay(t, {
    ...{ web, writes: () => TRIP, ...legsOf(4) },
    chat: (seen) => {
      if (asksCheckpoint(seen)) return says(checkpoint(`Stretch ${++stretch} is over.`));
      asked.push({ seen, hits: hits() });
      return talk(seen);
    },
  });
  const tail = (): string => d.lines.slice(-8).join('');
  assert.equal(await d.ask(await d.thread(), TEACHES), 'succeeded', tail());
  const task = d.task('trip');
  assert.equal(task?.exact, true, JSON.stringify(task));
  assert.deepEqual(
    // The words on the order itself stand there as a step without a place, which holds up nothing.
    task.steps.flatMap((s) => task.sources.find((x) => x.id === s.source)?.origin ?? []),
    ['https://example.org', 'https://example.com'],
  );

  asked.length = 0;
  // The hotels come too early and beside the fares too; then the fares, and in later legs the ban and the hotels.
  turns = [
    ...[fetches(HOTELS), fetches(FARES, HOTELS)],
    ...[fetches(DEAL), fetches(HOTELS), fetches(DEAL)],
    says('Both are read.'),
  ];
  const { runId } = await d.phone.send(await d.thread(), `Trip, please: ${FARES} ${HOTELS} ${DEAL}`);
  assert.equal(await d.settled(runId as string), 'succeeded', tail());
  assert.deepEqual(hits(), [1, 1, 0]);
  const [run] = d.rows('SELECT leg FROM runs WHERE id = ?', runId as string);
  assert.ok(Number(run?.['leg']) >= 3, `it was in ${String(run?.['leg'])} legs`);
  assert.deepEqual(
    asked.map((x) => x.hits.slice(0, 2)),
    [
      [0, 0],
      [0, 0],
      [1, 0],
      [1, 0],
      [1, 1],
      [1, 1],
    ],
  );
  assert.match(textOf(asked[1]?.seen), /step 2 \(\\*"check fares at example\.org/);
  const last = textOf(asked.at(-1)?.seen);
  assert.match(last, /the owner's rule for this work forbids it/);
  // Every leg is told by code where the steps are, beside the rule word for word.
  assert.match(last, /Steps so far, by the record: done: 2/);
  assert.ok(last.includes(`Rule: ${NEVER}`), last.slice(0, 3000));
  const [row] = d.rows('SELECT plan FROM task_runs WHERE run_id = ?', runId as string);
  const plan = JSON.parse(String(row?.['plan'])) as { steps: { state: string }[] };
  assert.deepEqual(
    plan.steps.map((s) => s.state),
    ['done', 'done'],
  );
});
