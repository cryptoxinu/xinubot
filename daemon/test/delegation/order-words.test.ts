import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Named, heldBack, holdsBack, orderIn } from '../../src/bots/delegation/order-words.ts';
import { HELD, NOT_ON_THEIR_WORD, NO_ORDER, ON_THEIR_WORD, ORDER } from './order-sentences.ts';

const RESEARCH = ['research', 'Research'];
const BOTS: Named[] = ['Research', 'Post', 'Planner'].map((name) => ({
  slug: name.toLowerCase(),
  names: [name.toLowerCase(), name],
}));
const isYes = (text: string): boolean => orderIn(text, RESEARCH) !== null && !holdsBack(text, RESEARCH);
/** Whom it keeps something from in every chat. */
const everywhere = (text: string): (string | null)[] =>
  heldBack(text, BOTS).flatMap((h) => (h.everywhere ? [h.bot] : []));

test('order.yes: only an order to that bot is one, and no sentence that refuses it, asks or only speaks of both', () => {
  assert.deepEqual(Object.values(NO_ORDER).flat().filter(isYes), []);
  assert.deepEqual(
    Object.values(ORDER)
      .flat()
      .filter((text) => !isYes(text)),
    [],
  );
});

test('order.on_their_word: what holds only once the owner says so is no order, wherever that stands', () => {
  assert.deepEqual(ON_THEIR_WORD.filter(isYes), []);
  assert.deepEqual(
    NOT_ON_THEIR_WORD.filter((text) => !isYes(text)),
    [],
  );
});

test('order.yes: what stands in another sentence of an order counts, and what only asks or tells of the bot does not', () => {
  assert.equal(
    orderIn('I am ill. Have Research find a doctor.', RESEARCH),
    'I am ill. Have Research find a doctor.',
  );
  assert.equal(
    orderIn('Should I ask Research about my knee? Have Research find trains.', RESEARCH),
    'Have Research find trains.',
  );
});

test('order.held: whom a refusal of the owner names, and whether it goes beyond its chat', () => {
  for (const text of HELD.bot) assert.ok(everywhere(text).includes('research'), text);
  for (const text of HELD.all) assert.ok(everywhere(text).includes(null), text);
  for (const text of HELD.chat) assert.deepEqual(everywhere(text), [], text);
  for (const text of HELD.nothing) assert.deepEqual(heldBack(text, BOTS), [], text);
  // The others are not meant.
  assert.deepEqual(everywhere("Don't tell Research about my back."), ['research']);
  assert.deepEqual(everywhere('Keep Research out of it.'), ['research']);
  assert.ok(everywhere('Keep Research out of it, this is private.').includes(null));
  assert.deepEqual(everywhere('Have Post, instead of Research, look into it.'), ['research']);
});

test('order.long: a very long message is read in a moment', () => {
  for (const part of ['and please ', 'keep my ', 'We asked for a room. ', 'do not please tell ', '"']) {
    const text = part.repeat(100_000 / part.length);
    const began = process.cpuUsage();
    heldBack(text, BOTS);
    orderIn(text, RESEARCH);
    const { user } = process.cpuUsage(began);
    assert.ok(user < 5_000_000, `${part}: ${user / 1000} ms`);
  }
});
