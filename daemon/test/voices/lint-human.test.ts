import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Voice } from '../../src/voices/types.ts';
import { check, voice } from '../support/voices-lab.ts';

const FREE: Partial<Voice['features']> = { sentenceWords: [1, 40], endStop: 'mixed' };
const found = (slug: string, text: string, brief: string, more: Parameters<typeof check>[1] = {}): string[] =>
  check(text, {
    ...{ voice: voice(slug, FREE), ...more },
    sources: { brief, ...more.sources },
  }).failures.map((f) => `${f.rule} ${f.found}`);

test('lint.human: what one writes to a friend is no fault, with or without a brief that says it', () => {
  for (const text of [
    'Can you unlock the back door for the plumber?',
    "I'm excited to see you!",
    'Give my regards to your mum.',
    'Happy to help. Which box is it?',
    "To be honest I'm not sure about the colour.",
    "Hope you're well and see you on the boat.",
    'We saw a huge tapestry in the old church.',
    'See you on the boat - bring the wine',
    'ok',
    'ok thanks',
  ])
    assert.deepEqual(found('personal-friend', text, ''), [], text);
  // What no person writes to a friend is still found.
  for (const text of [
    'I hope this message finds you well.',
    'Please advise on the colour of the boat.',
    'I wanted to reach out about the boat.',
    'It keeps the boat seamless for all of us.',
    'See you on the boat \u2014 bring the wine',
  ])
    assert.equal(found('personal-friend', text, '').length, 1, text);
  // To an investor it is another matter.
  assert.equal(found('work-investor', 'Happy to help. Which box is it?', '').length, 1);
});

test('lint.brief: what the brief itself says stands, in the rule of words and in that of sentences', () => {
  const cases: [slug: string, brief: string, text: string][] = [
    ['personal-friend', 'elevate the leg at night', 'Elevate it at night, that helped me.'],
    ['personal-friend', 'the pump is crucial', 'The pump is crucial for the boat.'],
    ['work-investor', 'the leverage of the fund is 2', 'The leverage of the fund is 2.'],
    ['work-investor', 'they want a robust answer', 'They want a robust answer from us.'],
    ['personal-friend', 'not Tuesday but Wednesday', "It's not Tuesday, it's Wednesday."],
    ['personal-friend', 'both the roof and the gutter leak', 'Not only the roof but also the gutter leaks.'],
    [
      'personal-family',
      'bring bread, milk and eggs; the cat needs food, water and litter',
      'Please bring bread, milk and eggs. The cat needs food, water and litter.',
    ],
  ];
  for (const [slug, brief, text] of cases) assert.deepEqual(found(slug, text, brief), [], text);
  // A brief that only names the thing does not ask for the figure of speech around it.
  assert.deepEqual(
    found('personal-friend', "It's not just a roof, it's a promise.", 'the roof is done').map((f) =>
      f.slice(0, 5),
    ),
    ['LN-02'],
  );
  assert.equal(found('work-investor', 'The leverage of the fund is 2.', 'the fund has 2').length, 1);
});

test('lint.brief: a sentence that was given so is never wrong, whatever the card says of its marks', () => {
  const brief = 'write: Iced coffee at 7; bring the blue one \u2014 not the red!!';
  const text = 'I bring the cups. Iced coffee at 7; bring the blue one \u2014 not the red!!';
  assert.deepEqual(found('work-team', text, brief), []);
  assert.ok(found('work-team', text, 'coffee at 7, and the blue one').length > 0);
  // A brief is a note, so its small letters say nothing of the message. Words to be kept are kept as they are.
  const small = 'late tonight, there by eight';
  assert.deepEqual(found('work-team', small, small), ['LN-05 late']);
  assert.deepEqual(found('work-team', small, small, { sources: { verbatim: [small] } }), []);
});

test('lint.taken: a word that the owner took out elsewhere is needed to answer one who uses it', () => {
  const more = { taken: ['dinner'] };
  assert.deepEqual(found('personal-friend', 'I come to dinner.', 'yes', more), ['LN-01 dinner']);
  const sources = { thread: 'tom: are you coming to dinner?', answers: 'are you coming to dinner?' };
  assert.deepEqual(found('personal-friend', 'I come to dinner.', 'yes', { ...more, sources }), []);
});

test('lint.german: a noun is no name, and a name still is one', () => {
  const last = 'Der Kuchen war gut und die Kinder haben die Rechnung und das Geld bei Rosalind vergessen.';
  const german = {
    ...{ language: 'de', ownLast: [last], people: ['Rosalind Holt', 'Kim'] },
    voice: voice('personal-family', FREE),
  };
  const text = 'Ich bringe den Kuchen mit, und die Kinder zahlen die Rechnung mit dem Geld.';
  assert.deepEqual(found('personal-family', text, 'Kuchen', german), []);
  assert.deepEqual(found('personal-family', `${text} Rosalind kommt auch.`, 'Kuchen', german), [
    'LN-12 Rosalind',
  ]);
  const greeted = { ...german, people: [], ownLast: [`Hallo Merle,\n\n${last}`] };
  assert.deepEqual(found('personal-family', `${text} Merle kommt auch.`, 'Kuchen', greeted), ['LN-12 Merle']);
  // In English a capital inside a sentence is a name.
  assert.deepEqual(
    found('personal-family', 'We go with Rosalind then.', '', { ownLast: ['I saw Rosalind there.'] }),
    ['LN-12 Rosalind'],
  );
});
