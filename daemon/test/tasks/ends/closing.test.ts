import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type AtEnd,
  type Over,
  closingOf,
  endOf,
  missingLines,
  wordsAtEnd,
} from '../../../src/tasks/ends/closing.ts';
import { resultIn } from '../../../src/tasks/ends/tables.ts';
import type { SourceRow, StepRow } from '../../../src/tasks/plan-types.ts';
import type { RuleCheck, TaskJson, TaskStep } from '../../../src/tasks/schema/types.ts';
import { stepIds } from '../../../src/tasks/teach/keep-parts.ts';
import { TASK_ID } from '../words.ts';

// What code says at the end of a run, by its record alone.

const from = { messageId: 'msg_1', start: 0, end: 1 };
const step = (n: number, text: string, source: string): TaskStep => ({ n, text, source, from: [from] });
const LIMIT: [string, RuleCheck] = [
  'Never above 900 EUR.',
  { kind: 'limit', field: 'price', op: 'max', value: '900 EUR' },
];
const taskOf = (rules: readonly [string, RuleCheck][], more: Partial<TaskJson> = {}): TaskJson => ({
  ...{ v: 1, id: TASK_ID, name: 'trips', title: 'Trips', when: 'trips', notFor: [], inputs: [] },
  sources: [
    { id: 'kestrel', label: 'Kestrel', origin: 'https://kestrel.example', route: 'fetch' },
    { id: 'wayline', label: 'Wayline', origin: 'https://wayline.example', route: 'fetch' },
  ],
  steps: [step(1, 'Look at Kestrel', 'kestrel'), step(2, 'Then Wayline', 'wayline')],
  ...{ exact: true, result: { form: 'text' }, madeBy: 'owner', taughtAt: '2026-01-01T00:00:00.000Z' },
  rules: rules.map(([words, check], i) => ({ id: `r${i + 1}`, words, from, check })),
  ...more,
});
const reachedOf = (task: TaskJson, ...states: (Omit<StepRow, 'id'> | null)[]): AtEnd['reached'] => ({
  steps: states.flatMap((s, i) => (s === null ? [] : [{ id: stepIds(task.steps)[i] ?? '', ...s }])),
  sources: states.flatMap((s, i): SourceRow[] => {
    const id = task.steps[i]?.source ?? '';
    if (s === null) return [];
    return s.why === undefined
      ? [{ id, state: 'read', rows: 0 }]
      : [{ id, state: 'not_checked', why: s.why, rows: 0 }];
  }),
});
const at = (task: TaskJson, more: Partial<AtEnd> = {}): AtEnd => ({
  ...{ reached: reachedOf(task, { state: 'done' }, { state: 'done' }), missing: [], rules: [], result: null },
  codes: new Set(),
  ...more,
});
const says = (task: TaskJson, now: AtEnd, over: Over = 'well', hasAnswer = true): [string, string[]] => {
  const closing = closingOf(task, now);
  const missing = missingLines(task, now, closing);
  const end = endOf(over, now, closing, missing);
  const words = wordsAtEnd(task, end, closing, missing, hasAnswer);
  return [end, words === '' ? [] : words.split('\n')];
};
const table = (price: string): string => `| Where | Price |\n|---|---|\n| Kestrel | ${price} |`;

test('closing: a run that did everything ends as done, and only the rules are said', () => {
  const bare = taskOf([]);
  assert.deepEqual(says(bare, at(bare)), ['done', []]);
  assert.deepEqual(says(bare, at(bare), 'well', false), ['done', ['This is done.']]);
  const task = taskOf([LIMIT]);
  const result = resultIn(table('800 EUR'), task);
  assert.deepEqual(says(task, at(task, { result })), ['done', ['Your rule kept.']]);
});

test('closing: every step that was not done has its line, with the reason that code knows', () => {
  const task = taskOf([]);
  const with_ = (...states: (Omit<StepRow, 'id'> | null)[]): AtEnd =>
    at(task, { reached: reachedOf(task, ...states) });
  assert.deepEqual(says(task, with_({ state: 'done' }, null)), [
    'partly',
    ['Not all of this was done.', 'No sign that step 2 ("Then Wayline") was done.'],
  ]);
  assert.deepEqual(says(task, with_({ state: 'done' }, { state: 'closed', why: 'timed_out' })), [
    'partly',
    ['Not all of this was done.', 'Not done: step 2 ("Then Wayline"), as it took too long.'],
  ]);
  assert.equal(says(task, with_({ state: 'done' }, { state: 'closed', why: 'sign_in' }))[0], 'needs_you');
  assert.deepEqual(
    says(task, with_({ state: 'done' }, { state: 'closed', why: 'nothing_found', isSaid: true }))[1].at(-1),
    'Not done: step 2 ("Then Wayline"). The bot says: nothing was found.',
  );
  assert.deepEqual(
    says(task, with_({ state: 'done' }, { state: 'unknown' }))[1].at(-1),
    'Nobody knows whether step 2 ("Then Wayline") was done.',
  );
  assert.deepEqual(says(task, at(task, { missing: ['date'] })), [
    'partly',
    ['Not all of this was done.', 'Left open: date.'],
  ]);
});

test('closing: a place left at its sign-in is a missing part when another gave rows, and else the run needs the owner', () => {
  const task = taskOf([]);
  const endWith = (rows: number): string =>
    says(
      task,
      at(task, {
        reached: {
          // The lookup closes the step of such a place together with the place.
          steps: [{ id: stepIds(task.steps)[1] ?? '', state: 'closed', why: 'sign_in' }],
          sources: [
            { id: 'kestrel', state: 'read', rows },
            { id: 'wayline', state: 'not_checked', why: 'sign_in', rows: 0 },
          ],
        },
      }),
    )[0];
  assert.equal(endWith(2), 'partly');
  assert.equal(endWith(0), 'needs_you');
});

test('closing: a place that no step names has a line of its own, and one that was read or has a reason keeps its own', () => {
  const task = taskOf([], { steps: [{ n: 1, text: 'Give me the best', from: [from] }] });
  const with_ = (...sources: SourceRow[]): AtEnd =>
    at(task, { hasWorked: true, reached: { steps: [], sources } });
  const read = (id: string): SourceRow => ({ id, state: 'read', rows: 0 });
  const LEFT = 'Not all of this was done.';
  const none = (label: string): string => `No sign that anything was looked up here: ${label}.`;
  assert.deepEqual(says(task, with_()), ['partly', [LEFT, none('Kestrel'), none('Wayline')]]);
  assert.deepEqual(says(task, with_(read('kestrel'))), ['partly', [LEFT, none('Wayline')]]);
  assert.deepEqual(says(task, with_(read('kestrel'), read('wayline'))), ['done', []]);
  const busy: SourceRow = { id: 'wayline', state: 'not_checked', why: 'busy', rows: 0 };
  assert.deepEqual(says(task, with_(read('kestrel'), busy)), [
    'partly',
    [LEFT, 'Not checked: Wayline, as it was busy.'],
  ]);
});

test('closing: a stop and a break each have an end of their own, and never pass for done', () => {
  const task = taskOf([]);
  const one = at(task, { reached: reachedOf(task, { state: 'done' }) });
  const none = at(task, { reached: reachedOf(task) });
  assert.equal(says(task, one, 'stopped')[0], 'stopped');
  assert.equal(says(task, one, 'broken')[0], 'partly');
  assert.deepEqual(says(task, none, 'broken', false), [
    'failed',
    [
      'This ended before anything of it was done.',
      'No sign that step 1 ("Look at Kestrel") was done.',
      'No sign that step 2 ("Then Wayline") was done.',
    ],
  ]);
});

test('closing: what a leg before has checked in its rows stays, until later rows say otherwise', () => {
  const task = taskOf([LIMIT]);
  const first = closingOf(task, at(task, { result: resultIn(table('950 EUR'), task) }));
  assert.deepEqual(
    first.rules.map((r) => r.state),
    ['broken'],
  );
  const goesOn = at(task, { rules: first.rules, reached: { ...at(task).reached, sources: first.sources } });
  const later = closingOf(task, goesOn);
  assert.deepEqual(later.rules, first.rules);
  assert.deepEqual(later.sources, first.sources);
  const [end, lines] = says(task, goesOn);
  assert.equal(end, 'partly');
  assert.match(lines.at(-1) ?? '', /^Not kept: "Never above 900 EUR", by Kestrel \(950 EUR\)/);
  const mended = closingOf(task, { ...goesOn, result: resultIn(table('700 EUR'), task) });
  assert.deepEqual(
    mended.rules.map((r) => r.state),
    ['kept'],
  );
});

test('closing: whether an answer without rows holds a place that was read, code does not claim to know', () => {
  const task = taskOf([['Check them all.', { kind: 'sources_all' }]]);
  assert.match(
    says(task, at(task))[1].join(),
    /^Not checked by code: "Check them all" \(whether the answer has Kestrel, Wayline\)/,
  );
  const one = at(task, { reached: reachedOf(task, { state: 'done' }) });
  assert.match(says(task, one)[1].join(), /Not kept: "Check them all", by Wayline\./);
});

test('closing: one read at a place cannot finish a second step there', () => {
  const task = taskOf([], {
    steps: [step(1, 'Look at Kestrel', 'kestrel'), step(2, 'Book at Kestrel', 'kestrel')],
  });
  const reached = reachedOf(task, { state: 'done' });
  reached.sources.push({ id: 'wayline', state: 'read', rows: 0 });
  const now = at(task, { reached, result: resultIn(table('400 EUR'), task) });
  assert.equal(says(task, now)[0], 'partly');
  assert.match(says(task, now)[1].join(), /No sign that step 2/);
});

test('closing: a row cannot overwrite a failed visit or account for an unvisited place', () => {
  const task = taskOf([['Check them all.', { kind: 'sources_all' }]], { steps: [] });
  const result = resultIn(`${table('400 EUR')}\n| Wayline | 300 EUR |`, task);
  const blocked: SourceRow = { id: 'kestrel', state: 'not_checked', why: 'sign_in', rows: 0 };
  const now = at(task, { reached: { steps: [], sources: [blocked] }, result });
  assert.deepEqual(closingOf(task, now).sources, [blocked, { id: 'wayline', state: 'waiting', rows: 0 }]);
  assert.equal(says(task, now)[0], 'needs_you');
  assert.match(says(task, now)[1].join(), /Not kept: .*Wayline/);
});

test('closing: a failed visit has a line when the step itself cannot be observed', () => {
  const task = taskOf([], {
    sources: [{ id: 'kestrel', label: 'Kestrel', route: 'browser' }],
    steps: [step(1, 'Look at Kestrel', 'kestrel')],
  });
  const source: SourceRow = { id: 'kestrel', state: 'not_checked', why: 'busy', rows: 0 };
  const now = at(task, { reached: { steps: [], sources: [source] } });
  assert.deepEqual(says(task, now), [
    'partly',
    ['Not all of this was done.', 'Not checked: Kestrel, as it was busy.'],
  ]);
});
