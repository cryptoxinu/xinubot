import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type EvalLab, evalLab } from '../../memory/lab.ts';
import {
  type Figure,
  keepFigures,
  passed,
  pauseFigures,
  recallFigures,
  saidFigures,
  scopeOf,
  storyFigures,
  table,
} from '../../memory/measures.ts';

/** What the code owes for a good writer. How near two texts are is for a real model file to show, in `run.ts`. */
const check = async (t: TestContext, measure: (x: EvalLab) => Promise<Figure[]>): Promise<void> => {
  const figures = (await measure(evalLab(t))).filter((f) => f.needs !== 'model file');
  assert.ok(figures.length > 0 && figures.every((f) => f.of > 0 || 'max' in f.bar), table(figures));
  assert.ok(figures.every(passed), `\n${table(figures)}`);
};

for (const seed of [7, 11, 23]) {
  test(`memory.figures: what is kept by itself, seed ${seed}`, (t) => check(t, (x) => keepFigures(x, seed)));
  test(`memory.figures: who knows what, seed ${seed}`, (t) => check(t, (x) => scopeOf(x, seed)));
  test(`memory.figures: four weeks of the story, seed ${seed}`, (t) =>
    check(t, (x) => storyFigures(x, { weeks: 4, seed })));
}
test('memory.figures: the month, and nothing of another bot or space in it', (t) =>
  check(t, (x) => recallFigures(x, { rows: 0, seed: 7 })));
test('memory.figures: the month among 2,000 other rows', (t) =>
  check(t, (x) => recallFigures(x, { rows: 2_000, seed: 11 })));
test('memory.figures: what counts as said', (t) => check(t, saidFigures));
test('memory.figures: a quiet half hour', (t) => check(t, pauseFigures));
