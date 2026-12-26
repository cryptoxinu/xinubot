import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import type { Json, JsonObject } from '@xinu/proto';
import type { InputType, TaskJson } from '../../src/tasks/schema/types.ts';
import { decidesBy, proposal, teachDay } from '../support/teach-day.ts';
import { made, typed } from './words.ts';

interface Parts {
  places?: string[];
  steps?: string[];
  rules?: string[];
}
interface Dictation extends Parts {
  say: string;
  title?: string;
  when: string;
  writes?: Parts;
  adds?: Parts;
  silent?: true;
  /** What it is asked for each time, by its name, and how the first answer says so. */
  inputs?: Record<string, InputType>;
  asks?: string;
}
const SET = join(import.meta.dirname, '../../../evals/tasks-teaching/dictations.yaml');
const dictations = parse(readFileSync(SET, 'utf8')) as Dictation[];
/** Within this time the owner has the answer. A Mac or a runner that does much else at once gets more. */
const SECONDS = 5;
const SLOW = 3;

const written = (x: Dictation): JsonObject => {
  const of = (part: keyof Parts): string[] => [
    ...(x.writes?.[part] ?? x[part] ?? []),
    ...(x.adds?.[part] ?? []),
  ];
  return proposal({
    ...{ title: x.title ?? '', when: x.when },
    sources: of('places').map((label) => ({ label, name: null, site: null })),
    steps: of('steps').map((words) => ({ words, source: null })),
    rules: of('rules').map((words) => ({ words, check: null })),
    inputs: Object.entries(x.inputs ?? {}).map(([name, type]) => ({
      ...{ name, type, required: true, choices: [], assume: null },
    })),
  });
};
const plain = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const heldIn = (task: TaskJson) => ({
  places: task.sources.map((s) => s.label),
  steps: task.steps.map((s) => s.text),
  rules: task.rules.map((r) => r.words),
});
/** What a dictation asks for and the first answer does not have, each part in the place that is its own (R-389). */
function lostOf(x: Dictation, task: TaskJson, answer: string): string[] {
  const held = heldIn(task);
  const all = [...held.places, ...held.steps, ...held.rules].map(plain).join('\n');
  const isIn = (of: string[]) => (words: string) => of.some((h) => plain(h).includes(plain(words)));
  return [
    ...(x.places ?? []).filter((p) => !isIn(held.places)(p)),
    ...(x.steps ?? []).filter((p) => !all.includes(plain(p))),
    ...(x.rules ?? []).filter((r) => !isIn(held.rules)(r)),
    ...Object.entries(x.inputs ?? {}).flatMap(([name, type]) =>
      task.inputs.some((i) => i.name === name && i.type === type) ? [] : [name],
    ),
    ...(x.asks === undefined || answer.endsWith(` Give me ${x.asks}.`) ? [] : [x.asks]),
    ...(plain(task.when).includes(plain(x.when)) ? [] : [x.when]),
  ];
}

/*
 * The writer here has the right answer, and in some cases more than was said. So this proves what code does with it: that
 * nothing of a dictation is lost and nothing comes in that the owner did not say. How well a model writes is asked of
 * real ones, in the suite `task-picks` of `live.yml`.
 */
test('dictations-kept: of 30 dictations at least 27 are kept whole in the first answer, none holds what the owner did not say', async (t) => {
  assert.equal(dictations.length, 30);
  const d = await teachDay(t, {
    writes(said) {
      const x = dictations.find((one) => said.includes(one.say));
      return x === undefined || x.silent === true ? undefined : written(x);
    },
    // Not every one is of a form that code is sure of. Those are for the model that answers.
    chat: decidesBy(() => ({ as: 'task' })),
  });
  const names = (): string[] =>
    d
      .rows("SELECT path FROM home_paths WHERE path LIKE '%/task.json'")
      .map((r) => String(r['path']).split('/').at(-2) ?? '');
  const wrong: string[] = [];
  const invented: string[] = [];
  const times: number[] = [];
  for (const x of dictations) {
    const before = new Set(names());
    const blocks = [{ type: 'text', text: x.say, inputKind: 'spoken' }] as unknown as Json;
    const thread = await d.thread();
    const at = performance.now();
    const { runId } = await d.phone.send(thread, '', { blocks });
    const state = await d.settled(runId as string);
    times.push((performance.now() - at) / 1000);
    const answer = d.said(thread).text;
    const task = d.task(names().find((n) => !before.has(n)) ?? '');
    if (state !== 'succeeded' || task === null) {
      wrong.push(`${x.say}: ${state}, ${answer}`);
      continue;
    }
    const held = heldIn(task);
    const lost = lostOf(x, task, answer);
    if (lost.length > 0 || !answer.startsWith('Learnt as **'))
      wrong.push(`${x.say}: without ${lost.join(', ')}: ${JSON.stringify(held)} ${answer}`);
    const shown = plain(`${JSON.stringify(task)} ${answer}`);
    const own = [...Object.values(held).flat(), task.when].filter((w) => !plain(x.say).includes(plain(w)));
    const added = Object.values(x.adds ?? {}).flat() as string[];
    for (const w of [...own, ...added.filter((a) => shown.includes(plain(a)))])
      invented.push(`${x.say}: ${w}`);
  }
  const slowest = Math.max(...times);
  t.diagnostic(`${30 - wrong.length} of 30 right; the slowest answer took ${slowest.toFixed(1)} seconds`);
  assert.deepEqual(invented, []);
  assert.ok(wrong.length <= 3, wrong.join('\n'));
  assert.ok(slowest <= SECONDS * SLOW, `${slowest} seconds`);
  // Two requests of the turn that runs anyway for each that code handed over, and none for the others.
  t.diagnostic(`${dictations.length - d.chats().length / 2} by code alone`);
  assert.ok(d.chats().length <= 2 * dictations.length);
});

test('dictations-kept: a place that only stands in a step, and an input that is on no card, are missed (BO-36)', () => {
  const x = dictations.find((one) => one.inputs !== undefined && one.places !== undefined);
  assert.ok(x !== undefined && dictations.filter((one) => one.inputs !== undefined).length >= 5);
  const { task } = made([typed(x.say)]);
  const inWords: TaskJson = {
    ...{ ...task, when: x.when, sources: [], inputs: [] },
    steps: [{ n: 1, text: x.say, from: [] }],
  };
  assert.deepEqual(lostOf(x, inWords, 'Learnt as **Flight search**: all of it.'), [
    ...(x.places ?? []),
    ...Object.keys(x.inputs ?? {}),
    x.asks,
  ]);
});

test('draft.openers: what only leads up to a teaching names no task and is no place, without a writer as well', () => {
  const of = (words: string) => {
    const { task, notSure } = made([typed(words)]);
    assert.deepEqual(notSure, [], words);
    return [task.title, task.when, task.sources.map((s) => s.label), task.steps.map((s) => s.text)];
  };
  assert.deepEqual(
    of(
      'hey I want you to whenever I ask you to log into point.me check the award seats and tell me the cheapest',
    ),
    [
      ...['Point.me', 'whenever I ask you to log into point.me', ['point.me']],
      ['check the award seats', 'tell me the cheapest'],
    ],
  );
  assert.deepEqual(of('Teach yourself this: for my expenses, open the ledger, then add up the month.'), [
    ...['Expenses', 'for my expenses', [], ['open the ledger', 'add up the month']],
  ]);
  assert.deepEqual(of('um so whenever I ask you to compare rental cars look at Rondo and Kestrel'), [
    ...['Rental cars', 'whenever I ask you to compare rental cars', ['Rondo', 'Kestrel']],
    ['look at Rondo and Kestrel'],
  ]);
  assert.deepEqual(of('Learn this: whenever I ask about food and wine, open Stablebook.'), [
    ...['Food and wine', 'whenever I ask about food and wine', ['Stablebook'], ['open Stablebook']],
  ]);
});
