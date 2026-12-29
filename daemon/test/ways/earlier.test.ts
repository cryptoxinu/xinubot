import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchOf, putTombstone } from '../../src/memory/tombstones.ts';
import { keepUsed } from '../../src/ways/block.ts';
import { answeredIn } from '../../src/ways/earlier.ts';
import { type MarkState, mark, rulesOf, unmark } from '../../src/ways/known.ts';
import { type WaysLab, waysLab } from './support/lab.ts';

const SEAT = {
  prompt: 'Which seat do you want on the train to Lisbon?',
  options: ['Window', 'Aisle'],
  answer: 'Aisle',
};
const TRAIN = 'Book me a train to Lisbon on Friday';
const marked = (s: WaysLab, key: string, state: MarkState, fn: () => void): void => {
  s.store.tx((tx) => {
    mark(tx, { space: 'work', key, state }, 1);
  });
  fn();
  s.store.tx((tx) => {
    unmark(tx, { space: 'work', key, state });
  });
};

test('ways.earlier: an everyday answer is known to all bots of the space, with the labels of its card', (t) => {
  const s = waysLab(t);
  s.asked({ ...SEAT, sources: ['mail:acc_1'] });
  for (const bot of ['main', 'research']) {
    const { text, labels } = s.given(TRAIN, { bot });
    assert.match(text, /They answered: “Aisle”/, bot);
    assert.deepEqual(labels.privateSources, ['mail:acc_1', 'memory:work'], bot);
    assert.equal(labels.private, true);
  }
  assert.equal(s.given(TRAIN, { space: 'personal' }).text, '');
});

test('ways.earlier: a sensitive answer stays with the bot that was told, by its card or by its words', (t) => {
  const s = waysLab(t);
  s.asked({ ...SEAT, sources: ['memory:work:sensitive'] });
  s.asked({ prompt: 'Which medication shall I order at the pharmacy?', answer: 'Ramipril 5 mg' });
  for (const words of [TRAIN, 'Order my medication at the pharmacy']) {
    const mine = s.given(words);
    assert.match(mine.text, /They answered/, words);
    assert.ok(mine.labels.privateSources.includes('memory:work:sensitive'), words);
    assert.equal(s.given(words, { bot: 'research' }).text, '', words);
  }
});

test('ways.earlier: what they had forgotten comes neither with a task nor as a reason', async (t) => {
  const s = waysLab(t);
  const chat = s.chat();
  s.asked(SEAT);
  s.asked({ prompt: 'Which hotel shall I book in Porto?', answer: 'The Blue Anchor' });
  const put = s.writes("That's wrong, the hotel in Faro is always the Golden Lion", chat);
  const hotel = 'Book a hotel in Porto';
  const faro = 'Book a hotel in Faro';
  assert.match(s.given(hotel).text, /Blue Anchor/);
  assert.match(s.given(faro).text, /They put this right before: “[^”]*Golden Lion/);
  const { used } = s.given(hotel);
  s.store.tx((tx) => {
    keepUsed(tx, chat.runId, 'work', used, s.clock.now());
  });
  await s.clock.advance(1000);
  const forget = (refs: string[]): void => {
    s.store.tx((tx) => {
      putTombstone(tx, {
        ...{ id: s.newId('tmb'), kind: 'fact', match: matchOf(tx, refs), reason: 'forget it' },
        ...{ mode: 'suppress', at: s.clock.now() },
      });
    });
  };
  // By what a fact says that was made of the answer, and by the message itself.
  forget([s.keep({ predicate: 'favorite/hotel', value: 'The Blue Anchor' }).id]);
  forget([put]);
  assert.doesNotMatch(s.given(hotel).text, /Blue Anchor/);
  assert.doesNotMatch(s.given(faro).text, /Golden Lion/);
  const next = s.newId('run');
  s.put('runs', {
    ...{ id: next, root_id: next, thread_id: chat.threadId, bot: 'main', space: 'work', source: 'chat' },
    ...{
      origin: 'owner',
      mode: 'ask',
      attended: 1,
      state: 'succeeded',
      model: 'm',
      lane: 'native',
      inputs: [],
    },
  });
  assert.doesNotMatch(s.given('Why did you do that?', { runId: next }).text, /Blue Anchor/);
  assert.match(s.given(TRAIN).text, /Aisle/, 'and nothing else is gone');
});

test('ways.earlier: an area that is off, a way or an answer that was removed: no run hears of it', (t) => {
  const s = waysLab(t);
  s.asked({ prompt: 'Which train to Lisbon?', options: ['Slow, €19', 'Fast, €49'], answer: 'Slow, €19' });
  s.asked({ prompt: 'How early may the call with the bank begin?', answer: 'Not before nine' });
  const put = s.writes('Not like that. I said no calls with the bank on Mondays', s.chat());
  const bank = 'Set up a call with the bank';
  assert.match(s.given(TRAIN).text, /Slow/);
  assert.match(s.given(bank).text, /Not before nine[\s\S]*on Mondays/);
  marked(s, 'spending', 'off', () => {
    assert.doesNotMatch(s.given(TRAIN).text, /Slow/);
    assert.match(s.given(bank).text, /Not before nine/);
  });
  marked(s, 'scheduling', 'off', () => {
    assert.equal(s.given(bank).text, '');
  });
  marked(s, 'price', 'removed', () => {
    assert.doesNotMatch(s.given(TRAIN).text, /Slow/);
  });
  marked(s, 'start', 'removed', () => {
    assert.equal(s.given(bank).text, '');
  });
  marked(s, `put:${put}`, 'removed', () => {
    assert.doesNotMatch(s.given(bank).text, /Mondays/);
  });
  marked(s, 'asking', 'off', () => {
    assert.equal(s.given(bank).text, '');
  });
});

test('ways.earlier: the page has every answer that a run can get, the last one to a question, and one tap ends it', (t) => {
  const s = waysLab(t);
  s.asked({ ...SEAT, answer: 'Window', daysAgo: 9 });
  const last = s.asked(SEAT);
  const shown = (): [string, string][] =>
    s.look((r, { space, now }, nameOf) =>
      answeredIn(r, { space, now, rules: rulesOf(r, space), nameOf }, () => true).map((q) => [
        q.key,
        q.answer,
      ]),
    );
  assert.deepEqual(shown(), [[`asked:${last}`, 'Aisle']]);
  assert.doesNotMatch(s.given(TRAIN).text, /Window/);
  marked(s, `asked:${last}`, 'removed', () => {
    assert.equal(s.given(TRAIN).text, '', 'nor does the one before come back');
    assert.equal(shown().length, 1, 'it stays in sight, to be brought back');
  });
  assert.match(s.given(TRAIN).text, /Aisle/);
});
