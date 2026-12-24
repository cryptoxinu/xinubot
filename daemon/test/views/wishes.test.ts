import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { textTokens } from '../../src/prompt/estimate.ts';
import { type ViewCheck, checkView } from '../../src/views/check.ts';
import { DRAWN } from '../../src/views/compose.ts';
import { lessonOf } from '../../src/views/lesson.ts';
import { wordsOn } from './planted.ts';
import { context } from './support.ts';
import { WISHES } from './wishes.ts';

const sent = (v: JsonObject, last: boolean): ViewCheck =>
  checkView(JSON.parse(JSON.stringify(v)) as Json, context({ last, drawn: DRAWN }));
/** What of the answer is not there: words that are gone, and parts that code left out. A timer is only not drawn yet. */
const lost = ({ view, whole }: ViewCheck, says: readonly string[]): string[] => {
  const words = view === undefined ? '' : wordsOn(view);
  const out = whole?.blocks.flatMap((b) => (b.type === 'left_out' ? [`left out: ${b.id}`] : [])) ?? [];
  return [...says.filter((s) => !words.includes(s)), ...out];
};

test('view.wishes: most of what a middling model sends after the guide alone is drawn at once', () => {
  const tries = WISHES.map((x) => ({ x, found: sent(x.first, false) }));
  const back = tries.filter(({ found }) => !found.ok);
  const told = back.map(({ x, found }) => [x.wish, ...found.faults.map((f) => `${f.path}: ${f.code}`)]);
  assert.equal(WISHES.length, 25);
  assert.ok(back.length <= 10, JSON.stringify(told, null, 1));
  for (const { x, found } of tries)
    if (found.ok) assert.deepEqual([x.wish, lost(found, x.says)], [x.wish, []]);
});

test('view.wishes: after one lesson all but one are whole, and nothing of any answer is gone', () => {
  const poor: string[][] = [];
  for (const x of WISHES) {
    const first = sent(x.first, false);
    if (first.ok) continue;
    const { faults, ...rest } = lessonOf(first.faults, first.kinds);
    assert.ok(textTokens(JSON.stringify({ faults, ...rest })) <= 400, x.wish);
    const second = sent(x.then ?? x.first, true);
    const gone = lost(second, x.says);
    if (gone.length > 0 || second.faults.length > 0)
      poor.push([x.wish, ...gone, ...second.faults.map((f) => `${f.path}: ${f.code} ${f.says}`)]);
  }
  assert.ok(poor.length <= 1, JSON.stringify(poor, null, 1));
});

test('view.wishes: a bot that sends the same again loses no words of its answer', () => {
  for (const x of WISHES) {
    const { view, ok } = sent(x.first, true);
    assert.ok(ok && view, x.wish);
    const words = wordsOn(view);
    const gone = x.says.filter((s) => !words.includes(s));
    assert.deepEqual([x.wish, gone], [x.wish, []]);
  }
});
