import assert from 'node:assert/strict';
import { test } from 'node:test';
import { profileOf } from '../../src/voices/lint.ts';
import type { Features } from '../../src/voices/types.ts';
import { check, exemplar, rulesOf, voice } from '../support/voices-lab.ts';

const team = (f: Partial<Features>) => ({ voice: voice('work-team', f) });
const rules = (...a: Parameters<typeof check>): string[] => rulesOf(check(...a).failures);

test('lint.features: a text outside the ranges of its card is flagged, and one inside is not', () => {
  const cases: [text: string, features: Partial<Features>, rule: string | null][] = [
    ['The plan is fine. We can go.', { sentenceWords: [3, 8] }, null],
    ['Fine. Go.', { sentenceWords: [3, 8] }, 'LN-03'],
    [
      'The plan is fine for all of us in the house. We can go on with it now that he has said so.',
      { sentenceWords: [3, 8] },
      'LN-03',
    ],
    [
      'The plan is fine now. We can go on Monday. The rest is up to you. Ask her for the key. He has it in his bag.',
      {},
      'LN-03',
    ],
    [
      'The plan is fine. We can all go on Monday if you want. It is up to you. Ask her for the key before that.',
      {},
      null,
    ],
    ["I'm sure it's fine.", { contractions: 'never' }, 'LN-04'],
    ['I am sure it is fine.', { contractions: 'never' }, null],
    ['I am sure that it is fine.', { contractions: 'always' }, 'LN-04'],
    ['I am sure that it is fine.', { contractions: 'mixed' }, null],
    ['On my way.', { endStop: 'never', sentenceWords: [1, 9] }, 'LN-05'],
    ['On my way', { endStop: 'never', sentenceWords: [1, 9] }, null],
    ['On my way', { endStop: 'always', sentenceWords: [1, 9] }, 'LN-05'],
    ['On my way?', { endStop: 'always', sentenceWords: [1, 9] }, null],
    ['On my way now. Be there soon, I think.', { endStop: 'never', sentenceWords: [1, 9] }, null],
    ['on my way. see you there soon.', { capitals: 'lower', sentenceWords: [1, 9] }, null],
    ['On my way. See you there soon.', { capitals: 'lower', sentenceWords: [1, 9] }, 'LN-05'],
    ['on my way. See you there soon.', { sentenceWords: [1, 9] }, 'LN-05'],
    ['Hey Tom, are you in? See you there soon.', { sentenceWords: [1, 9] }, null],
    ['iPhone is here. See you there soon.', { sentenceWords: [1, 9] }, null],
    ['Great to hear! See you there soon.', { exclamations: 1, sentenceWords: [1, 9] }, null],
    ['Great to hear! See you there soon!', { exclamations: 1, sentenceWords: [1, 9] }, 'LN-05'],
    ['Open 10\u201312 and 14 \u2013 16 on both days.', {}, null],
    ['We leave at 10 \u2014 be there then please.', {}, 'LN-05'],
    ['We need these:\n- a hammer\n- some nails', { lists: false, sentenceWords: [2, 9] }, 'LN-09'],
    ['We need these:\n- a hammer\n- some nails', { lists: true, sentenceWords: [2, 9] }, null],
    ['See you there soon 🙂', { emoji: 'rare', sentenceWords: [1, 9] }, null],
    ['See you there soon 🙂', { emoji: 'none', sentenceWords: [1, 9] }, 'LN-07'],
  ];
  for (const [text, features, rule] of cases) {
    const sources = { brief: '10, 12, 14, 16, Monday' };
    assert.deepEqual(rules(text, { ...team(features), sources }), rule === null ? [] : [rule], text);
  }
});

test('lint.features: what the owner writes himself, or gave to be kept, is never wrong', () => {
  const text = 'The build is robust now.';
  assert.deepEqual(rules(text), ['LN-01']);
  assert.deepEqual(rules(text, { sources: { verbatim: ['robust'] } }), []);
  assert.deepEqual(rules(text, { ownLast: ['It has to be robust, that is all.'] }), []);
  assert.deepEqual(rules(text, { exemplars: [exemplar('Make it robust please, and then we ship.')] }), []);
  const bot = exemplar('Make it robust please, and then we ship.', { source: 'owner_approved' });
  assert.deepEqual(rules(text, { exemplars: [bot] }), ['LN-01']);
  // A thread that uses the word does not make it the owner's.
  assert.deepEqual(rules(text, { sources: { thread: 'we want it robust' } }), ['LN-01']);
});

test('lint.features: a first message has the forms of the card, and a reply those of the owner', () => {
  const partner = { voice: voice('work-partner'), opensThread: true };
  const body = 'The delivery moves to the week after, because one part did not come.';
  assert.deepEqual(rules(`Hi Mira,\n\n${body}\n\nThanks,\nSam`, partner), []);
  assert.deepEqual(rules(`Hello Mira,\n\n${body}\n\nThanks,\nSam`, partner), ['LN-06']);
  assert.deepEqual(rules(body, partner), ['LN-06']);
  const mirror = { opens: ['{first}', '{first}'], closes: ['', ''], words: [12, 9] };
  assert.deepEqual(rules(`Mira,\n\n${body}`, { mirror, length: 14, voice: voice('work-partner') }), []);
  assert.deepEqual(rules(`Hi Mira,\n\n${body}`, { mirror, length: 14, voice: voice('work-partner') }), [
    'LN-06',
  ]);
  assert.deepEqual(
    rules(`Mira,\n\n${body}\n\nThanks`, { mirror, length: 14, voice: voice('work-partner') }),
    ['LN-06'],
  );
});

test('lint.routine: copying the last report into the brief does not excuse copying it into the draft', () => {
  const text = 'The report says every lamp was sold this week.';
  const last = { earlier: [text], sources: { brief: text } };
  assert.deepEqual(rules(text, { ...last, isRoutine: true }), ['LN-10']);
  assert.deepEqual(rules(text, last), [], 'the owner can supply the sentence');
  assert.deepEqual(rules(text, { ...last, isRoutine: true, sources: { verbatim: [text] } }), []);
  const fresh = text.replace('lamp', 'chair');
  assert.deepEqual(rules(fresh, { ...last, isRoutine: true, sources: { brief: fresh } }), []);
});

test('lint.sources: what no source says, and what belongs to an earlier message, is found', () => {
  const old = exemplar('We met Rosalind at the old harbour and paid 7,310 for the boat that afternoon.');
  const facts = {
    brief: 'The boat costs 5,000 and is ready on 3 March',
    points: ['pay half of it by Friday'],
  };
  const good = 'The boat costs 5,000 and is ready on 3 March. Half of it is due by Friday.';
  const see = (text: string, more: Parameters<typeof check>[1] = {}): string[] =>
    rules(text, { voice: voice('work-neutral'), exemplars: [old], sources: facts, ...more });
  assert.deepEqual(see(good), []);
  assert.deepEqual(see(good.replace('5,000', 'five thousand').replace('3 March', 'March 3rd')), []);
  assert.deepEqual(see(`${good} It was agreed on 14 February.`), ['LN-11']);
  assert.deepEqual(see(`${good} Rosalind has the only key to the house by the lake.`), ['LN-12']);
  assert.deepEqual(see(good.replace('5,000', '7,310')), ['LN-12']);
  assert.deepEqual(see(good.replace('by Friday', 'soon')), ['LN-13']);
  assert.deepEqual(see(good, { sources: { ...facts, verbatim: ['the blue one'] } }), ['LN-13']);
  assert.deepEqual(see(`${good} We met her at the old harbour and paid for the boat that afternoon.`), []);
  assert.deepEqual(see(`${good} They paid 5,000 for the boat that afternoon.`), []);
  const copied = 'It was as when we met somebody at the old harbour and paid for it.';
  assert.deepEqual(see(`${good} ${copied}`, { ownLast: [copied] }), ['LN-10']);
  const answers = 'Can you tell me when the boat will be ready for us?';
  assert.deepEqual(
    see(`You asked when the boat will be ready for us. ${good}`, { sources: { ...facts, answers } }),
    ['LN-14'],
  );
  assert.deepEqual(see(good, { sources: { ...facts, answers } }), []);
});

test('lint.sources: an approved figure as a table has it is the one that a person writes', () => {
  const sources = {
    brief: 'say what the revenue was',
    points: ['revenue 3.9 EUR m, as of 30 November 2026'],
  };
  const see = (figure: string): string[] =>
    rules(`Our revenue was ${figure} as of 30 November 2026.`, { sources });
  for (const good of ['€3.9m', '3.9 EUR m', '3.9 million euros', '3,900,000 euros'])
    assert.deepEqual(see(good), [], good);
  for (const bad of ['€3.9', '€3.9bn', '€4.1m']) assert.ok(see(bad).includes('LN-11'), bad);
});

test('lint.sources: "May we" asks for something, and "in May" is a month', () => {
  const sources = { brief: 'ask whether we can print the map' };
  assert.deepEqual(rules('We like your map of the old town. May we print it?', { sources }), []);
  assert.deepEqual(rules('We like your map of the old town. Can we print it in May?', { sources }), [
    'LN-11',
  ]);
});

test('lint.sources: a subject is one short line as a person writes it', () => {
  const see = (subject: string): string[] =>
    rules('The boat is ready and waits for you there.', { subject, sources: { brief: 'Acorn Works' } });
  for (const good of ['the boat is ready', 'Boat ready for Acorn Works', 'Acorn Works'])
    assert.deepEqual(see(good), [], good);
  for (const bad of [
    'The Boat Is Ready',
    'Boat: ready now',
    'Boat - ready',
    'Boat is ready.',
    'the boat that you wanted to have is now ready',
    '',
  ])
    assert.deepEqual(see(bad), ['LN-15'], bad);
});

test('lint.features: another language has no English rules, and with nothing to measure against none of the card', () => {
  const text =
    'Hola Marta, mañana no puedo ir porque tengo que trabajar. ¿Te va bien el jueves por la tarde en tu casa?';
  assert.deepEqual(rules(text, { language: 'es', voice: voice('personal-friend') }), []);
});

test('lint.features: the measure of a text', () => {
  const p = profileOf("Hi Tom,\n\nIt's here. I'm on my way; wait for me!\n\nBest,\nSam");
  assert.deepEqual(
    [p.sentences, p.contractions, p.fullForms, p.exclamations, p.semicolons, p.opening, p.closing, p.lower],
    [2, 2, 0, 1, 1, 'hi {first}', 'best\n{owner}', false],
  );
});
