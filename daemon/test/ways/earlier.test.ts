import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchOf, putTombstone } from '../../src/memory/tombstones.ts';
import { keepUsed } from '../../src/ways/block.ts';
import { answeredIn } from '../../src/ways/earlier.ts';
import { dueAnswers, keepRead } from '../../src/ways/everyday.ts';
import { staysWithOne } from '../../src/memory/files.ts';
import { type MarkState, mark, rulesOf, unmark } from '../../src/ways/known.ts';
import { PHONE, type WaysLab, waysLab } from './support/lab.ts';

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
    assert.deepEqual(labels.privateSources, ['mail:acc_1', 'memory:work', 'memory:work:owner'], bot);
    assert.equal(labels.private, true);
  }
  assert.equal(s.given(TRAIN, { space: 'personal' }).text, '');
});

/** The reading beside a message of the owner has these answers before it, and says of each whether it is everyday. */
const read = (s: WaysLab, card: string, isEveryday: boolean): string[] => {
  const threadId = s.store.readTx((r) =>
    String(r.prepare('SELECT thread_id FROM cards WHERE id = ?').get([card])?.['thread_id']),
  );
  return s.store.tx((tx) => {
    const now = s.clock.now();
    const due = dueAnswers(tx, { threadId, now, staysWithOne: staysWithOne(tx) });
    keepRead(tx, due, new Set(isEveryday ? due.map((a) => a.id) : []), now);
    return due.map((a) => a.answer);
  });
};
const PORTO = 'Which hotel shall I book in Porto?';
const HOTEL = 'Book a hotel in Porto';

test('ways.earlier: their own words reach the other bots only when the reading found them everyday', (t) => {
  const s = waysLab(t);
  const card = s.asked({
    prompt: PORTO,
    options: ['The Harbour House', 'The Mill'],
    answer: 'The Blue Anchor',
  });
  const other = (): string => s.given(HOTEL, { bot: 'research' }).text;
  assert.match(s.given(HOTEL).text, /The Blue Anchor/);
  assert.equal(other(), '', 'nobody has read it yet');
  assert.deepEqual(read(s, card, true), ['The Blue Anchor']);
  assert.match(other(), /They answered: “The Blue Anchor”/);
  assert.deepEqual(read(s, card, false), [], 'and it is read once');
});

test('ways.earlier: a reason that is private stays with the bot that asked, though no list knows its words', (t) => {
  const s = waysLab(t);
  const training = 'Set up the training with Ilse';
  const card = s.asked({
    prompt: 'Why shall I move the training with Ilse?',
    answer: 'I have chemotherapy that week',
  });
  const both = (): string[] => ['main', 'research'].map((bot) => s.given(training, { bot }).text);
  for (const when of ['before the reading', 'after it']) {
    const [mine = '', other] = both();
    assert.match(mine, /chemotherapy/, when);
    assert.equal(other, '', when);
    read(s, card, false);
  }
  assert.ok(s.given(training).labels.privateSources.includes('memory:work:owner'));
});

test('ways.earlier: what they said for one bot alone wins over an option and over the reading', (t) => {
  const s = waysLab(t);
  const alone = 'The Blue Anchor, but only you should know';
  const kept = (answer: string, options: string[]): void => {
    const card = s.asked({ prompt: PORTO, options, answer });
    assert.deepEqual(read(s, card, true), [], 'no reading is even asked');
    assert.match(s.given(HOTEL).text, new RegExp(answer));
    assert.equal(s.given(HOTEL, { bot: 'research' }).text, '', answer);
    assert.ok(s.given(HOTEL).labels.privateSources.includes('memory:work:sensitive'), answer);
  };
  kept(alone, []);
  kept(alone, [alone, 'The Mill']);
  s.keep({ predicate: 'surprise', value: 'The Golden Lion', knownTo: ['main'] });
  kept('The Golden Lion', ['The Golden Lion', 'The Mill']);
  kept('Take the Golden Lion again', []);
  // So does a correction, which goes to no other bot anyway: its label says the same.
  const chat = s.chat();
  s.writes("That's wrong, the dinner in Faro is at the Golden Lion", chat);
  const { text, labels } = s.given('Plan the dinner in Faro');
  assert.match(text, /They put this right before/);
  assert.ok(labels.privateSources.includes('memory:work:sensitive'));
});

test('ways.earlier: the last answer to a question holds, also when it may not be told', (t) => {
  const s = waysLab(t);
  s.asked({ ...SEAT, answer: 'Window', daysAgo: 9 });
  const last = s.asked({ ...SEAT, answer: 'Next to Ilse, as I faint easily' });
  assert.equal(s.given(TRAIN, { bot: 'research' }).text, '', 'the other bot is not told the old one');
  s.store.tx((tx) => {
    putTombstone(tx, {
      ...{ id: s.newId('tmb'), kind: 'fact', match: matchOf(tx, [last]), reason: 'forget it' },
      ...{ mode: 'suppress', at: s.clock.now() },
    });
  });
  assert.equal(s.given(TRAIN).text, '', 'nor does it come back once the last one is forgotten');
});

test('ways.earlier: what was answered on an old phone stays, and nothing of one that was lost', (t) => {
  const s = waysLab(t);
  s.asked(SEAT);
  s.sql("UPDATE devices SET state = 'revoked' WHERE id = ?", PHONE);
  assert.match(s.given(TRAIN).text, /Aisle/);
  s.sql('UPDATE devices SET lost = 1 WHERE id = ?', PHONE);
  assert.equal(s.given(TRAIN).text, '');
});

test('ways.earlier: a question of months ago is found beside hundreds of others', (t) => {
  const s = waysLab(t);
  s.asked({ ...SEAT, daysAgo: 150 });
  for (let i = 0; i < 400; i += 1)
    s.asked({ prompt: `Shall I sort folder ${i}?`, answer: 'Yes', daysAgo: 1 });
  assert.match(s.given(TRAIN).text, /Aisle/);
});

test('ways.earlier: a sensitive answer stays with the bot that was told, by its card or by its words', (t) => {
  const s = waysLab(t);
  s.asked({ ...SEAT, sources: ['memory:work:sensitive'] });
  s.asked({
    prompt: 'Which medication shall I order at the pharmacy?',
    ...{ options: ['Ramipril 5 mg', 'None'], answer: 'Ramipril 5 mg' },
  });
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
  // No word of the question speaks of money, and what it says does.
  s.asked({ prompt: 'Shall I get the blue kettle for €40?', options: ['Yes', 'No'], answer: 'Yes' });
  const kettle = 'Get me the blue kettle';
  assert.match(s.given(kettle).text, /€40/);
  marked(s, 'spending', 'off', () => {
    assert.equal(s.given(kettle).text, '');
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
      answeredIn(r, { space, now, rules: rulesOf(r, space), nameOf }).map((q) => [q.key, q.answer]),
    );
  assert.deepEqual(shown(), [[`asked:${last}`, 'Aisle']]);
  assert.doesNotMatch(s.given(TRAIN).text, /Window/);
  marked(s, `asked:${last}`, 'removed', () => {
    assert.equal(s.given(TRAIN).text, '', 'nor does the one before come back');
    assert.equal(shown().length, 1, 'it stays in sight, to be brought back');
  });
  assert.match(s.given(TRAIN).text, /Aisle/);
});
