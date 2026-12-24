import assert from 'node:assert/strict';
import { test } from 'node:test';
import { costFigures } from '../../memory/cost.ts';
import { passed, table } from '../../memory/measures.ts';

test('memory.cost: the passes of the scripted normal day cost at most 0.04 dollars', async (t) => {
  const figures = await costFigures(t, null);
  t.diagnostic(table(figures));
  assert.ok(figures.every(passed), `\n${table(figures)}`);
});
