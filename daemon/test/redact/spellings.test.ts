import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isMarked, placesIn } from '../../src/redact/spellings.ts';

const found = (text: string, words: string): string[] =>
  placesIn(text, words).map(({ start, end }) => text.slice(start, end));

test('spellings.same: a value is found as another hand writes it', () => {
  for (const [words, text, stands] of [
    ['marigold', 'Marigold it is, I will remember.', ['Marigold']],
    ['four four seven one', 'Got it, 4471 and then hash.', ['4471']],
    ['4471', 'So it is four four seven one, right?', ['four four seven one']],
    ['4471', 'double four seven one', ['double four seven one']],
    ['88 30', 'Noted: 8830.', ['8830']],
    ['8830', 'Noted: 88-30, or 8 8 3 0.', ['88-30', '8 8 3 0']],
    ['eighty eight thirty', 'Noted: 8830.', ['8830']],
    ['vier vier sieben eins', 'Alles klar, 4471.', ['4471']],
    ['cuatro cuatro siete uno', 'Vale, 4471.', ['4471']],
    ['Blue-Door-77', 'blue door 77 is noted', ['blue door 77']],
    ['correct horse', 'I kept "correct\nhorse" for you', ['correct\nhorse']],
    ['blue dash door dash 77', 'It is blue-door-77.', ['blue-door-77']],
  ] as const)
    assert.deepEqual(found(text, words), stands, `${words} in ${text}`);
});

test('spellings.other: what only looks like it stays', () => {
  for (const [words, text] of [
    ['4471', 'order 44718 and 14471'],
    ['4471', 'at 4:47, 1 of them'],
    ['4471', '44.71 euros'],
    ['marigold', 'the marigolds are out'],
    ['summer', 'midsummer is near'],
    ['rose garden', 'the rosegarden and a rose'],
    ['12', 'one two, and 1 2'],
  ] as const)
    assert.deepEqual(found(text, words), [], `${words} in ${text}`);
});

test('spellings.marked: a word, a name or a small number can stand anywhere by chance', () => {
  for (const s of ['4471', 'four four seven one', '88 30', 'Kiwi!88', 'sunFlower', 'tiger.lily'])
    assert.ok(isMarked(s), s);
  for (const s of [
    'summer',
    'Marigold',
    'mother-in-law',
    'correct horse battery staple',
    '12',
    'four',
    'the dog, of course',
  ])
    assert.ok(!isMarked(s), s);
});
