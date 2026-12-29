import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkCame } from '../../../src/policy/registries.ts';
import type { Proposed } from '../../../src/tasks/rules/acts.ts';
import { verdictOf } from '../../../src/tasks/rules/before.ts';
import { type Reached, closedByWord, progressOf, reachedAfter } from '../../../src/tasks/rules/progress.ts';
import type { TaskJson, TaskStep } from '../../../src/tasks/schema/types.ts';
import { stepIds } from '../../../src/tasks/teach/keep-parts.ts';
import { TASK_ID } from '../words.ts';

// How far the steps of a run are, by what came of its calls and by nothing that a model says.

const KESTREL = 'https://kestrel.example';
const WAYLINE = 'https://wayline.example';
const SOURCES: TaskJson['sources'] = [
  { id: 'kestrel', label: 'Kestrel', origin: KESTREL, route: 'fetch' },
  { id: 'wayline', label: 'Wayline', origin: WAYLINE, route: 'fetch' },
  { id: 'post', label: 'my post', route: 'interface', connection: 'acc_post' },
];
const step = (n: number, text: string, source?: string): TaskStep => ({
  ...{ n, text, from: [{ messageId: 'msg_1', start: 0, end: 1 }] },
  ...(source === undefined ? {} : { source }),
});
const taskOf = (...steps: TaskStep[]): TaskJson => ({
  ...{ v: 1, id: TASK_ID, name: 'trips', title: 'Trips', when: 'trips', notFor: [], inputs: [] },
  ...{ sources: SOURCES, steps, rules: [], exact: true, result: { form: 'text' }, madeBy: 'owner' },
  taughtAt: '2026-01-01T00:00:00.000Z',
});
const look = (url: string): Proposed => ({
  ...{ tool: 'web_fetch', operation: 'fetch', effect: 'read', risks: [], account: null },
  ...{ subject: { kind: 'site', origin: new URL(url).origin }, target: { url }, payload: new Uint8Array() },
});
const press = (control: string): Proposed => ({
  ...{ tool: 'browser', operation: 'act', effect: 'external_effect', risks: [], account: null },
  ...{ subject: null, target: { origin: KESTREL, control }, payload: new Uint8Array() },
});
const NONE: Reached = { steps: [], sources: [] };
const DONE: WorkCame = { is: 'done' };
const failed = (code: Extract<WorkCame, { is: 'failed' }>['code']): WorkCame => ({
  is: 'failed',
  ...(code === undefined ? {} : { code }),
});
type Call = [p: Proposed, came: WorkCame, action?: string];
const after = (task: TaskJson, ...calls: Call[]): Reached =>
  calls.reduce((now, [p, came, action]) => reachedAfter(task, now, p, came, action) ?? now, NONE);
/** The steps by their number, each with its state and the reason. */
const states = (task: TaskJson, now: Reached): string =>
  task.steps
    .map((_, i) => now.steps.find((s) => s.id === stepIds(task.steps)[i]))
    .map((s) => (s === undefined ? 'open' : [s.state, s.why].filter(Boolean).join(' ')))
    .join(', ');
const says = (task: TaskJson, reached: Reached, p: Proposed): string => {
  const v = verdictOf([{ json: task, reached }], p, () => false);
  return 'step' in v ? `${v.is} ${v.step.n}` : v.is;
};

const TASK = taskOf(
  step(1, 'Look at Kestrel', 'kestrel'),
  step(2, 'Then Wayline', 'wayline'),
  step(3, 'Book the cheapest at Kestrel', 'kestrel'),
);

test('progress: a step is done when its place was read, and only then the next one may begin', () => {
  assert.equal(says(TASK, NONE, look(WAYLINE)), 'too_early 1');
  const one = after(TASK, [look(KESTREL), DONE]);
  assert.equal(states(TASK, one), 'done, open, open');
  assert.deepEqual(one.sources, [{ id: 'kestrel', state: 'read', rows: 0 }]);
  assert.equal(says(TASK, one, look(WAYLINE)), 'ok');
  assert.equal(says(TASK, one, press('Book now')), 'too_early 2');
  // What was held back for its order has not been tried, whatever it says.
  assert.equal(states(TASK, after(TASK, [look(WAYLINE), failed('policy_blocked')])), 'open, open, open');
  assert.equal(states(TASK, after(TASK, [look(WAYLINE), DONE])), 'open, open, open');
});

test('progress: a place that could not be read closes its step with the reason, and a later try can still do it', () => {
  for (const [code, why] of [
    ['timeout', 'timed_out'],
    ['policy_blocked', 'blocked'],
    ['needs_sign_in', 'sign_in'],
    ['unsupported', 'by_hand'],
    [undefined, 'no_answer'],
  ] as const) {
    const now = after(TASK, [look(KESTREL), failed(code)]);
    assert.equal(states(TASK, now), `closed ${why}, open, open`);
    assert.deepEqual(now.sources, [{ id: 'kestrel', state: 'not_checked', why, rows: 0 }]);
    assert.equal(says(TASK, now, look(WAYLINE)), 'ok');
  }
  // These say nothing of the place: the call was wrong, or the owner has to be asked in a call of its own.
  for (const code of ['invalid_argument', 'needs_approval', 'conflict', 'use_search'] as const)
    assert.equal(states(TASK, after(TASK, [look(KESTREL), failed(code)])), 'open, open, open', code);
  // The same place comes again in step 3, and step 2 is still open: this is step 1 once more.
  const timedOut = after(TASK, [look(KESTREL), failed('timeout')]);
  assert.equal(says(TASK, timedOut, look(KESTREL)), 'ok');
  const late = after(TASK, [look(KESTREL), failed('timeout')], [look(KESTREL), DONE]);
  assert.equal(states(TASK, late), 'done, open, open');
  // What was read stays read when a second page of it fails.
  const second = after(TASK, [look(KESTREL), DONE], [look(`${KESTREL}/2`), failed('timeout')]);
  assert.equal(states(TASK, second), 'done, open, open');
});

test('progress: words on the order itself are no act of ordering, so they hold up nothing', () => {
  for (const words of ['Do it in exactly this order', 'In the following order', 'In this exact order']) {
    const task = taskOf(step(1, words), step(2, 'Look at Kestrel', 'kestrel'));
    assert.equal(says(task, NONE, look(KESTREL)), 'ok', words);
  }
  const buys = taskOf(step(1, 'Order the tickets'), step(2, 'Look at Kestrel', 'kestrel'));
  assert.equal(says(buys, NONE, look(KESTREL)), 'too_early 1');
});

test('progress: a look begins an act and does not end it, and one that failed leaves it open', () => {
  const both: Call[] = [
    [look(KESTREL), DONE],
    [look(WAYLINE), DONE],
  ];
  const looked = after(TASK, ...both, [look(KESTREL), DONE]);
  assert.equal(states(TASK, looked), 'done, done, open');
  assert.equal(
    states(TASK, after(TASK, ...both, [press('Book now'), failed(undefined), 'act_1'])),
    'done, done, open',
  );
  const booked = after(TASK, ...both, [press('Book now'), DONE, 'act_1']);
  assert.equal(states(TASK, booked), 'done, done, done');
});

test('progress: an act of which nobody knows closes its step as unknown, is asked for before it is done again, and what is found out later counts', () => {
  const both: Call[] = [
    [look(KESTREL), DONE],
    [look(WAYLINE), DONE],
  ];
  const unknown = after(TASK, ...both, [press('Book now'), { is: 'unknown' }, 'act_1']);
  assert.equal(states(TASK, unknown), 'done, done, unknown');
  assert.equal(says(TASK, unknown, press('Book now')), 'maybe_done 3');
  assert.equal(says(TASK, unknown, look(KESTREL)), 'ok');
  const found = reachedAfter(TASK, unknown, press('Book now'), DONE, 'act_1');
  assert.equal(states(TASK, found ?? NONE), 'done, done, done');
  const never = reachedAfter(TASK, unknown, press('Book now'), failed(undefined), 'act_1');
  assert.equal(states(TASK, never ?? NONE), 'done, done, open');
  assert.equal(says(TASK, never ?? NONE, press('Book now')), 'ok');
});

test('progress: consecutive sends need distinct receipts even when a result comes twice or late', () => {
  const task = taskOf(step(1, 'Send the summary'), step(2, 'Send the details'));
  const send = press('Send');
  const one = after(task, [send, DONE, 'act_1']);
  assert.equal(states(task, one), 'done, open');
  assert.equal(reachedAfter(task, one, send, DONE, 'act_1'), null);
  assert.equal(reachedAfter(task, one, send, DONE), null);
  const both = reachedAfter(task, one, send, DONE, 'act_2');
  assert.ok(both);
  assert.equal(states(task, both), 'done, done');
  assert.deepEqual(
    both.steps.map((s) => s.action),
    ['act_1', 'act_2'],
  );
  assert.equal(reachedAfter(task, both, send, DONE, 'act_1'), null);
  const late = after(task, [send, { is: 'unknown' }, 'act_1'], [send, DONE, 'act_2']);
  assert.equal(states(task, late), 'unknown, done');
  const found = reachedAfter(task, late, send, DONE, 'act_1');
  assert.deepEqual(found?.steps, both.steps);
});

test('progress: a step is known by its words, so one that comes in the middle of a run moves none of the others', () => {
  const now = after(TASK, [look(KESTREL), DONE], [look(WAYLINE), DONE]);
  const [first, second, third] = TASK.steps;
  assert.ok(first && second && third);
  const more = taskOf(
    step(1, 'Read my post', 'post'),
    { ...first, n: 2 },
    { ...second, n: 3 },
    { ...third, n: 4 },
  );
  assert.deepEqual([...progressOf(more, now).over], [2, 3]);
  assert.equal(says(more, now, press('Book now')), 'too_early 1');
});

test('progress: a connected service is the place of its step', () => {
  const task = taskOf(step(1, 'Read my post', 'post'), step(2, 'Then Wayline', 'wayline'));
  const read: Proposed = {
    ...look(KESTREL),
    subject: null,
    target: { account: 'acc_post' },
    account: 'acc_post',
  };
  assert.equal(says(task, NONE, look(WAYLINE)), 'too_early 1');
  assert.equal(says(task, after(task, [read, DONE]), look(WAYLINE)), 'ok');
});

test('progress: the word of the bot closes a step that was tried, and makes none done or undone', () => {
  const [first, second, book] = TASK.steps;
  assert.ok(first !== undefined && second !== undefined && book !== undefined);
  assert.equal(closedByWord(TASK, NONE, first, 'nothing_found'), 'not_tried');
  const later: Reached = { steps: [], sources: [{ id: 'kestrel', state: 'waiting', rows: 0 }] };
  assert.equal(closedByWord(TASK, later, first, 'nothing_found'), 'not_tried');
  assert.equal(closedByWord(TASK, NONE, second, 'nothing_found'), 'too_early');
  const read = after(TASK, [look(KESTREL), DONE]);
  // The page came, and what stood on it was a wall.
  const wall = closedByWord(TASK, read, first, 'sign_in');
  assert.ok(typeof wall === 'object');
  assert.equal(states(TASK, wall), 'closed sign_in, open, open');
  assert.deepEqual(wall.sources, [{ id: 'kestrel', state: 'not_checked', why: 'sign_in', rows: 0 }]);
  assert.equal(says(TASK, wall, look(WAYLINE)), 'ok');
  // A later try that brings something counts more than the word.
  assert.equal(states(TASK, reachedAfter(TASK, wall, look(KESTREL), DONE) ?? NONE).split(',')[0], 'done');
  const both: Call[] = [
    [look(KESTREL), DONE],
    [look(WAYLINE), DONE],
  ];
  const booked = after(TASK, ...both, [press('Book now'), DONE, 'act_1']);
  assert.equal(closedByWord(TASK, booked, book, 'by_hand'), 'done');
  const unknown = after(TASK, ...both, [press('Book now'), { is: 'unknown' }, 'act_1']);
  assert.equal(closedByWord(TASK, unknown, book, 'by_hand'), 'unknown');
  const looked = after(TASK, ...both, [look(KESTREL), DONE]);
  const left = closedByWord(TASK, looked, book, 'by_hand');
  assert.ok(typeof left === 'object');
  assert.equal(states(TASK, left), 'done, done, closed by_hand');
  assert.deepEqual(left.sources, looked.sources, 'what was read there stays read');
});

test('progress: a place without an address counts as looked at when a call names it, and never by what looks like it', () => {
  const task = {
    ...taskOf(step(1, 'Look at Rondo', 'rondo')),
    sources: [{ id: 'rondo', label: 'Cars at Rondo', route: 'browser' as const }],
  };
  const reads = (p: Proposed): string[] =>
    (reachedAfter(task, NONE, p, DONE)?.sources ?? []).map((s) => `${s.id} ${s.state}`);
  assert.deepEqual(reads(look('https://www.rondo-cars.example/lisbon')), ['rondo read']);
  assert.deepEqual(reads(look(KESTREL)), []);
  // One with an address is known by that alone.
  assert.deepEqual(reachedAfter(TASK, NONE, look('https://news.example/kestrel'), DONE)?.sources ?? [], []);
});
