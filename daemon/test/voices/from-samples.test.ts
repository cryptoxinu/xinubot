import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Shown, hasOfSamples, samplesIn } from '../../src/voices/from-samples.ts';
import type { DraftContext } from '../../src/voices/types.ts';

const SAMPLES = [
  'Hi Rosa,\n\nThe hall is free on Monday, and nobody else has asked for it so far.\n\nBest,\nSam',
  'Dana wants 40 chairs by 3 March. Please ask Holger for the key, or write to desk@hall.example.',
  'Let me know if you have any questions. We start at nine, so please leave the side door open for us.',
];
const has = (text: string, o: Partial<Shown> & { subject?: string } = {}): boolean => {
  const { subject, ...rest } = o;
  const shown = {
    samples: SAMPLES,
    said: [],
    names: ['Mira Holt', 'Sam'],
    people: [],
    language: 'en',
    ...rest,
  };
  return hasOfSamples({ text, ...(subject === undefined ? {} : { subject }) }, shown);
};

test('own_voice.check: a name, a figure, an address or a run of words of a sample is found', () => {
  const found: [text: string, o?: Parameters<typeof has>[1]][] = [
    ['It is free on Monday.'],
    ['We need forty of them.'],
    ['It is due on the 3rd of March.'],
    ['Write to desk@hall.example for that.'],
    ['Come at 9 if you can.'],
    // In the middle of a sentence of the sample, at the start of one, and in a greeting.
    ['You can ask Holger about it.'],
    ["Holger's key works."],
    ['Dana has the list.'],
    ['It was Rosa who said so.'],
    // Of a voice that writes everything small.
    ['ask holger about it'],
    ['ask dana about it'],
    ['It was dana who said so.', { people: ['Dana Reed'] }],
    // Shorter than what the check of the draft calls a copy, and not the longest that they share.
    ['Please leave the side door open.'],
    ['Let me know if you have any questions, and please leave the side door open.'],
    ['It is all yours.', { subject: 'The hall is free on Tuesday' }],
    ['It is all yours.', { subject: 'Holger' }],
  ];
  for (const [text, o] of found) assert.equal(has(text, o), true, text);
});

test('own_voice.check: how somebody writes is nothing of what they wrote', () => {
  const free: [text: string, o?: Parameters<typeof has>[1]][] = [
    ['The plan comes tomorrow, and I will send it to you then.'],
    ['Hi Mira,\n\nThe plan comes tomorrow.\n\nBest,\nSam'],
    ['Let me know if you have any questions.'],
    ['Please send me the one that you like.'],
    ['Nobody has found the second list yet.', { subject: 'The list' }],
  ];
  for (const [text, o] of free) assert.equal(has(text, o), false, text);
});

test('own_voice.check: what the request says itself is not from a sample', () => {
  const said: [text: string, said: string][] = [
    ['It is free on Monday.', 'tell her that Monday is fine'],
    ['It is due on 3 March.', 'due 2027-03-03'],
    ['You can ask Holger about it.', 'send her to Holger'],
    ['Please leave the side door open.', 'she should leave the side door open'],
  ];
  for (const [text, from] of said) {
    assert.equal(has(text), true, text);
    assert.equal(has(text, { said: [from] }), false, text);
  }
});

test('own_voice.check: where it cannot tell it says that there is something, and without a sample nothing', () => {
  const plain = 'The plan comes tomorrow.';
  assert.equal(has(plain, { language: 'fi' }), true);
  assert.equal(has('The plan (план) comes tomorrow.'), true);
  assert.equal(has(plain, { language: 'fi', samples: [] }), false);
  // Each noun of German has a capital, so one that a sample has too may be a name.
  const german = { language: 'de', samples: ['Der Termin ist frei.'] };
  assert.equal(has('Der Plan kommt morgen.', german), false);
  assert.equal(has('Ein Termin kommt morgen.', german), true);
});

test('own_voice.kept: a draft that ever quoted a sample keeps that, whatever takes its place', () => {
  const voice = { slug: 'work-partner' };
  const before = (o: Partial<DraftContext>, slug = voice.slug) => ({
    voice: slug,
    context: o as DraftContext,
  });
  assert.deepEqual(samplesIn({ isFree: true, voice }, null), { freeOf: 'work-partner' });
  assert.deepEqual(samplesIn({ isFree: false, voice }, null), { quoted: true });
  const clean = before({ freeOf: 'work-partner' });
  assert.deepEqual(samplesIn({ isFree: true, voice }, clean), { freeOf: 'work-partner' });
  assert.deepEqual(samplesIn({ isFree: false, voice }, clean), { quoted: true });
  // It quoted, it was written before anybody looked, or in a voice that it is not free of.
  const doubtful = [
    before({ quoted: true, freeOf: 'work-partner' }),
    before({}),
    before({ freeOf: 'x' }, 'y'),
  ];
  for (const old of doubtful)
    assert.deepEqual(samplesIn({ isFree: true, voice }, old), { freeOf: 'work-partner', quoted: true });
});

test('own_voice.short: a telling word or short clause from a sample needs a look', () => {
  for (const [sample, text, language] of [
    [
      'My mother has cancer, so I am away for the week.',
      'The plan comes tomorrow, because my mother has cancer.',
      'en',
    ],
    ['I am pregnant.', 'I am pregnant.', 'en'],
    ['We talked about the divorce last week.', 'It is about the divorce.', 'en'],
    ['Yesterday my sister called.', 'It was my sister.', 'en'],
    ['We need to discuss the mortgage.', 'It is the mortgage.', 'en'],
    ['We meet on Thursday.', 'I can come Thursday.', 'en'],
    ['We meet in Lisbon.', 'I went to Lisbon.', 'en'],
    ['I left it at the embassy yesterday.', 'Ask at the embassy.', 'en'],
    ['Please wait, blue envelope, no stamp.', 'Blue envelope.', 'en'],
    ['Sie ist schwanger.', 'Ich bin schwanger.', 'de'],
    ['Mi madre está enferma.', 'Es mi madre.', 'es'],
  ] as const) {
    assert.equal(has(text, { language, samples: [sample], said: ['the plan comes tomorrow'] }), true, text);
    assert.equal(has(text, { language, samples: [sample], said: [text] }), false, text);
  }
});

test('own_voice.year: a request for the same day in a different year does not supply a sample date', () => {
  const text = 'It is due on 2028-03-03.';
  const samples = ['We meet on 2028-03-03.'];
  assert.ok(has(text, { samples, said: ['due 2027-03-03'] }));
  assert.ok(has(text, { samples, said: ['due March 3'] }));
  assert.ok(!has(text, { samples, said: ['due 2028-03-03'] }));
});
