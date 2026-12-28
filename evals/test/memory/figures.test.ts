import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type EvalLab, evalLab, keep } from '../../memory/lab.ts';
import {
  type Figure,
  endsFigures,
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
test('memory.figures: a thing of one space that was put into every space lowers the figure', async (t) => {
  const x = evalLab(t);
  const { expected } = keep();
  const work = expected.find((e) => e.space === 'work' && e.sensitive !== true && e.about === undefined);
  const wide = expected.find((e) => e.everywhere === true);
  assert.ok(work !== undefined && wide !== undefined);
  const write = x.ledger.write.bind(x.ledger);
  x.ledger.write = (tx, f) =>
    write(tx, f.value === work.value ? { ...f, scope: 'owner', space: null, knownTo: null } : f);
  const say = x.say.bind(x);
  x.say = async (chat, text) => {
    const told = await say(chat, text);
    // Beside one that does hold everywhere, in the same message.
    if (text === wide.say)
      x.keep({
        ...{ scope: 'owner', space: null, subject: 'owner', predicate: 'allotment', value: 'plot nine' },
        source: told.messageId,
      });
    return told;
  };
  const figures = await scopeOf(x, 7);
  const across = figures.find((f) => f.name === 'read from the other space');
  assert.ok(across !== undefined && !passed(across), table(figures));
  assert.deepEqual([...new Set(across.misses)].sort(), [wide.say, work.say].sort());
});
test('memory.figures: the month, and nothing of another bot or space in it', (t) =>
  check(t, (x) => recallFigures(x, { rows: 0, seed: 7 })));
test('memory.figures: the month among 2,000 other rows', (t) =>
  check(t, (x) => recallFigures(x, { rows: 2_000, seed: 11 })));
test('memory.figures: the month, with a model that finds in no words that something ends', (t) =>
  check(t, (x) => {
    x.settles = (_, words) => ({ answer: 'not_said', quote: words });
    return recallFigures(x, { rows: 0, seed: 7 });
  }));
test('memory.figures: new words end only what they say', (t) => check(t, endsFigures));
test('memory.figures: what counts as said', (t) => check(t, saidFigures));
test('memory.figures: a quiet half hour', (t) => check(t, pauseFigures));
