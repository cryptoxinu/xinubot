import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutCheckpoint, parseCheckpoint, sentenceOf, showCheckpoint } from '../../src/runtime/checkpoint.ts';
import { checkpoint } from '../support/checkpoints.ts';

/** One that nobody has told the vault of yet, with spaces in it, so that a cut between two words cuts it too. */
const VALUE = 'four four seven one';
const read = (done: string, next?: string) =>
  parseCheckpoint(checkpoint(done, next)) ?? assert.fail('it has its five parts');
/** Whether a text holds only a part of the value, which nobody would find when they take the value out later. */
const hasHalf = (text: string): boolean => /four|seven/.test(text.replaceAll(VALUE, ''));

test('legs.no_half: the sentence for the owner holds a value whole or not at all, wherever in a line it stands', () => {
  let [whole, none] = [0, 0];
  for (let before = 0; before <= 400; before++) {
    const line = sentenceOf(read(`${'x '.repeat(before / 2)}${VALUE} and that is all of it.`));
    assert.equal(hasHalf(line), false, line);
    if (line.includes(VALUE)) whole++;
    else none++;
  }
  assert.ok(whole > 200 && none > 50, `${whole} whole, ${none} without`);
  assert.equal(sentenceOf(read('Six of nine. They Said So.')), 'Six of nine. They Said So.');
  assert.equal(sentenceOf(read('x'.repeat(301))), 'One more stretch of the work is over.');
});

test('legs.no_half: a line of a checkpoint that is too long goes as a whole, and the others stay', () => {
  for (let before = 0; before <= 2_000; before += 7) {
    const long = `${'x '.repeat(before / 2)}${VALUE}${' y'.repeat(600)}`;
    const cut = cutCheckpoint(read('Six letters are read.', `${long}\n- the seventh letter`));
    const text = showCheckpoint(cut).replace('the seventh letter', '');
    assert.equal(hasHalf(text), false, text);
    assert.deepEqual(cut.Done, ['- Six letters are read.']);
    assert.equal(cut.Next.at(-1), '- the seventh letter');
  }
});
