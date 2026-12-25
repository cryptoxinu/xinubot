import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lint } from '../../src/voices/lint.ts';
import { mend } from '../../src/voices/mend.ts';
import type { Features } from '../../src/voices/types.ts';
import { type Around, check, inputOf, rulesOf, voice } from '../support/voices-lab.ts';

const mended = (text: string, o: Around = {}): string => mend(inputOf(text, o)).text;
const team = (f: Partial<Features>): Around => ({
  voice: voice('work-team', { sentenceWords: [1, 30], ...f }),
  length: 12,
});

test('mend.filler: what only a machine says goes, and what the message is for stays', () => {
  const cases: [text: string, better: string, brief?: string][] = [
    [
      "I hope this message finds you well! I wanted to reach out to let you know that I'm running late \u2014 I'll be there by eight.",
      "I'm running late. I'll be there by eight.",
      'running late, there by eight',
    ],
    ['The keys are in the box. Let me know if you have any questions.', 'The keys are in the box.'],
    ['Please note that the keys are in the box.', 'The keys are in the box.'],
    ["I'm writing to let you know that the keys are in the box.", 'The keys are in the box.'],
    ['Just checking in, are the keys in the box?', 'Are the keys in the box?'],
    ['The keys are in the box, if that makes sense.', 'The keys are in the box.'],
    ['We can utilize the old keys. Moreover, the box is open.', 'We can use the old keys. The box is open.'],
    [
      "I'm reaching out to you because we have the old keys. Please don't hesitate to reach out if you have any questions!",
      'We have the old keys.',
    ],
    [
      'I was wondering if perhaps you could bring the 2 old keys.',
      'Could you bring the 2 old keys?',
      '2 old keys',
    ],
    // A line of its own goes as a whole, and leaves no hole.
    ['I hope all is well.\n\nThe keys are in the box.\n\nHope this helps!', 'The keys are in the box.'],
  ];
  for (const [
    text,
    better,
    brief = 'the keys are in the box; there are old keys; the box is open',
  ] of cases) {
    const o = { ...team({ exclamations: 1 }), sources: { brief } };
    assert.equal(mended(text, o), better);
    assert.deepEqual(check(better, o).failures, [], better);
  }
});

test('mend.keeps: nothing goes that the owner asked for, that states a fact, or that is all there is', () => {
  const stays: [text: string, sources: Around['sources']][] = [
    // The answer is in the very sentence that begins like a machine.
    ["I'm delighted you asked, but I can't come.", { brief: 'no, I cannot come' }],
    [
      'Let me know if you have any questions about the 14 pumps. They came today.',
      { brief: '14 pumps came' },
    ],
    [
      'Happy to help with the garden. It is on Sunday.',
      { brief: 'say that I am happy to help with the garden on Sunday' },
    ],
    // It can be the answer itself.
    ['The keys are in the box. Happy to help!', { brief: 'yes' }],
    ['Just checking in', { brief: 'ask how it goes' }],
    // What is left would be no sentence.
    ['Let me know if you have any questions, or if the key does not fit.', { brief: 'ask if the key fits' }],
    ['Let me know if the key does not fit.', { brief: 'the key may not fit' }],
    ['The build is robust; it runs. So be it.', { verbatim: ['robust; it runs'] }],
  ];
  for (const [text, sources] of stays)
    assert.equal(
      mended(text, { ...team({ exclamations: 1 }), ...(sources === undefined ? {} : { sources }) }),
      text,
    );
});

test('mend.marks: marks, short forms and capitals become those of the card', () => {
  const cases: [text: string, features: Partial<Features>, better: string][] = [
    ['It is fine! We go! Bring the key!', { exclamations: 1 }, 'It is fine! We go. Bring the key.'],
    ['We go now!!', { exclamations: 1 }, 'We go now!'],
    ['We go now; bring the key.', { semicolons: false }, 'We go now. Bring the key.'],
    ['The key \u2014 the old one \u2014 is in the box.', {}, 'The key, the old one, is in the box.'],
    ['Open 10\u201312, and then we go \u2014 all of us.', {}, 'Open 10\u201312, and then we go, all of us.'],
    ['We go now\u2026', { ellipses: false }, 'We go now.'],
    ['On my way.', { endStop: 'never' }, 'On my way'],
    ['On my way', { endStop: 'always' }, 'On my way.'],
    ['on my way. meet you there.', { capitals: 'standard' }, 'On my way. Meet you there.'],
    ['On my way. I am late. See Mira there.', { capitals: 'lower' }, 'on my way. I am late. see Mira there.'],
    ['See you there \u{1f642} soon \u{1f642}', { emoji: 'none' }, 'See you there soon'],
    [
      'I am late and it is dark. Do not wait.',
      { contractions: 'always' },
      "I'm late and it's dark. Don't wait.",
    ],
    [
      "I'm late and it's been dark. We won't wait.",
      { contractions: 'never' },
      'I am late and it has been dark. We will not wait.',
    ],
    ['## The key\nThe **old** key is in the `box`.', {}, 'The key\nThe old key is in the box.'],
    ['Subject: the key\nThe old key is in the box.', {}, 'The old key is in the box.'],
  ];
  for (const [text, features, better] of cases) {
    const o = {
      ...team({ contractions: 'mixed', ...features }),
      sources: { brief: '10 to 12', names: ['Mira Holt'] },
    };
    assert.equal(mended(text, o), better);
    assert.deepEqual(rulesOf(check(better, o).failures), [], better);
  }
});

test('mend.keeps: a link, a number and the words to keep are not touched', () => {
  const link = 'https://acorn.example/a--b__c__d;e';
  const o = { ...team({}), sources: { brief: link, verbatim: ['Ship it! Now; all of it'] } };
  assert.equal(
    mended(`Look at ${link} \u2014 the old one. Ship it! Now; all of it!`, o),
    `Look at ${link}, the old one. Ship it! Now; all of it.`,
  );
});

test('mend.ends: a reply loses a greeting and an end that the owner does not write there', () => {
  const mirror = { opens: ['', ''], closes: ['', ''], words: [8, 8] };
  const o = { ...team({}), mirror };
  assert.equal(
    mended('Hi Mira,\n\nThe keys are in the old box.\n\nBest regards,\nSam', o),
    'The keys are in the old box.',
  );
  assert.equal(mended('Hey Mira, the keys are in the old box.', o), 'The keys are in the old box.');
});

test('mend.subject: a subject is written as a sentence is', () => {
  const o = { ...team({}), subject: 'Your New Keys Are Ready!', sources: { brief: 'the keys', names: [] } };
  const { text, subject } = mend(inputOf('The keys are in the box.', o));
  assert.deepEqual([text, subject], ['The keys are in the box.', 'Your new keys are ready']);
  assert.equal(
    mend(inputOf('The keys are in the box.', { ...o, subject: 'Mira and the keys' })).subject,
    'Mira and the keys',
  );
});

test('mend.never_worse: a text that is fine stays, and one that code cannot help keeps its words', () => {
  const fine = "The keys are in the box. I'll be there at eight.";
  const o = { ...team({}), sources: { brief: 'there at eight' } };
  assert.equal(mended(fine, o), fine);
  // Made up by the model: code does not know what is true, so it stays and is named.
  const made = 'The keys are in the box on Tuesday at 14:30.';
  assert.equal(mended(made, o), made);
  assert.deepEqual(rulesOf(lint(inputOf(made, o)).failures), ['LN-11']);
});
