import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PART_FIGURES } from '../../src/prompt/assemble.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import { type IndexEntry, indexText } from '../../src/skills/index-text.ts';

const entry = (name: string, o: Partial<IndexEntry> = {}): IndexEntry => ({
  ...{ name, line: `What ${name} is for, in a line of usual length, with some words more.` },
  ...{ uses: 0, builtin: false, ...o },
});
const size = (text: string): number => textTokens(`\n\n# Skills\n\n${text}`);

test('index-budget: 100 skills in 400 tokens, whatever their order and their words', () => {
  const all = Array.from({ length: 100 }, (_, i) => entry(`skill-number-${i}`));
  const text = indexText(all);
  assert.ok(size(text) <= PART_FIGURES.skills, `${size(text)} tokens`);
  assert.equal(indexText([...all].reverse()), text);
  assert.match(text, /And \d+ more\.$/);
  const wide = Array.from({ length: 100 }, (_, i) =>
    entry(`${'x'.repeat(60)}-${i}`, { line: '€'.repeat(200) }),
  );
  assert.ok(size(indexText(wide)) <= PART_FIGURES.skills);
  assert.equal(indexText([]), '');
});

test('index-budget: the used ones first, then those of the owner; names before lines, and a number at the end', () => {
  const few = [entry('b'), entry('a'), entry('ship', { builtin: true }), entry('used', { uses: 3 })];
  const order = (text: string): string[] => [...text.matchAll(/^([\w-]+): /gm)].map((m) => m[1] ?? '');
  assert.deepEqual(order(indexText(few)), ['used', 'a', 'b', 'ship']);
  const more = [...few, ...Array.from({ length: 16 }, (_, i) => entry(`more-${i + 10}`))];
  const text = indexText(more);
  assert.equal(order(text)[0], 'used');
  assert.match(text, /\nAlso: .*\bship$/, 'each has its name when there is room for that');
});
