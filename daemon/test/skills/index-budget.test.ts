import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PART_FIGURES } from '../../src/prompt/assemble.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import { type IndexEntry, indexText, isLine, readIndex } from '../../src/skills/index-text.ts';

const entry = (name: string, o: Partial<IndexEntry> = {}): IndexEntry => ({
  ...{ name, line: `What ${name} is for, in a line of usual length, with some words more.` },
  ...{ uses: 0, builtin: false, ...o },
});
const size = (text: string): number => textTokens(`\n\n# Skills\n\n${text}`);

test('index-budget: 60 skills have a line each, and a line that is cut is still that line', () => {
  const line =
    'Looks through the offers of the week and says which of them are worth a visit, and what they cost.';
  const all = Array.from({ length: 60 }, (_, i) => entry(`skill-number-${i}`, { line }));
  const text = indexText(all);
  const { lines, names, more } = readIndex(text);
  assert.deepEqual([lines.size, names.size, more], [60, 60, false]);
  assert.ok(size(text) <= PART_FIGURES.skills, `${size(text)} tokens`);
  const shown = lines.get('skill-number-7') ?? '';
  assert.ok(shown.length >= 40 && shown.length < line.length, shown);
  assert.ok(isLine(shown, line) && !isLine(shown, 'Looks after the garden.'));
  assert.equal(
    readIndex(indexText(all.slice(0, 20))).lines.get('skill-number-7'),
    line,
    'whole when there is room',
  );
  for (const n of [6, 18, 36, 60])
    console.log(`index of ${n} skills: ${size(indexText(all.slice(0, n)))} tokens`);
});

test('index-budget: 200 skills in 1,500 tokens, whatever their order and their words', () => {
  const all = Array.from({ length: 200 }, (_, i) => entry(`skill-number-${i}`));
  const text = indexText(all);
  assert.ok(size(text) <= PART_FIGURES.skills, `${size(text)} tokens`);
  assert.equal(indexText([...all].reverse()), text);
  const { lines, names } = readIndex(text);
  assert.ok(lines.size < names.size || names.size < all.length, 'they do not all fit');
  const wide = Array.from({ length: 100 }, (_, i) =>
    entry(`${'x'.repeat(60)}-${i}`, { line: '€'.repeat(200) }),
  );
  assert.ok(size(indexText(wide)) <= PART_FIGURES.skills);
  assert.equal(indexText([]), '');
});

test('index-budget: the owner’s first and then by name, however often one is used; use decides who keeps a line', () => {
  const few = [entry('b'), entry('a'), entry('ship', { builtin: true }), entry('used', { uses: 3 })];
  const order = (text: string): string[] => [...text.matchAll(/^([\w-]+): /gm)].map((m) => m[1] ?? '');
  assert.deepEqual(order(indexText(few)), ['a', 'b', 'used', 'ship']);
  assert.equal(indexText(few.map((e) => ({ ...e, uses: 9 - e.uses }))), indexText(few), 'the cache keeps it');
  const more = [...few, ...Array.from({ length: 140 }, (_, i) => entry(`more-${i + 100}`))];
  const text = indexText(more);
  assert.ok(order(text).includes('used') && !order(text).includes('ship'));
  assert.match(text, /\nAlso: .*\bship$/, 'each has its name when there is room for that');
});
