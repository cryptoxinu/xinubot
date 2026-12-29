import assert from 'node:assert/strict';
import { test } from 'node:test';
import { comparer, pageOf, speaksOf, wordsOfSubject } from '../../src/news/stories.ts';

type Pair = [a: string, b: string, summaryA?: string, summaryB?: string];
/** One thing, told by two papers. */
const SAME: readonly Pair[] = [
  ['Norvik recalls 40,000 heaters after fires', 'Norvik recalls 40000 heaters over fire risk'],
  [
    'Heater maker Norvik calls back 40,000 units',
    'Norvik recalls 40,000 heaters after three fires',
    'Norvik recalls 40,000 heaters sold since spring after three fires in kitchens.',
    'The heater maker Norvik calls back 40,000 units of its kitchen line.',
  ],
  ['Leeds opens its first tram line', 'First tram line opens in Leeds'],
  [
    'Marta Lindqvist wins the Harbour Prize',
    'Harbour Prize goes to novelist Marta Lindqvist',
    'The novelist Marta Lindqvist wins the Harbour Prize for her third book.',
    'Marta Lindqvist wins this year with her third book.',
  ],
  [
    'Ferry to Skerry Island cancelled until Friday',
    'Skerry Island ferry is cancelled until Friday, operator says',
  ],
  ['Zenrath 2.1 released', 'Zenrath 2.1 is released with faster search'],
];
/** Two things on one subject. */
const OTHER: readonly Pair[] = [
  ['Norvik opens a plant in Leeds', 'Norvik closes its plant in Leeds'],
  ['Zenrath 2.1 released with faster search', 'Zenrath 2.2 released with faster search'],
  ['Norvik reports profit for 2025', 'Norvik reports profit for 2024'],
  ['Ferry to Skerry Island cancelled until Friday', 'Ferry to Skerry Island gets a new captain'],
  ['Leeds opens its first tram line', 'Leeds plans a second tram line'],
  [
    'Norvik recalls 40,000 heaters after fires',
    'Norvik names a new head of design',
    'The maker of heaters recalls 40,000 of them.',
    'Norvik, which recalled heaters after fires this week, names a new head of design.',
  ],
  ['Morning briefing', 'Evening briefing'],
];
const pairOf = ([a, b, x = '', y = '']: Pair) =>
  [
    { title: a, summary: x },
    { title: b, summary: y },
  ] as const;

test('stories.alike: one thing told by two papers is one, and two things on one subject are two', () => {
  const { isAlike } = comparer();
  const missed = SAME.filter((p) => !isAlike(...pairOf(p))).map(([a, b]) => `${a} | ${b}`);
  const joined = OTHER.filter((p) => isAlike(...pairOf(p))).map(([a, b]) => `${a} | ${b}`);
  console.log(
    `stories: ${SAME.length - missed.length} of ${SAME.length} joined, ${joined.length} of ${OTHER.length} joined wrongly`,
  );
  assert.deepEqual({ missed, joined }, { missed: [], joined: [] });
});

test('stories.alike: the words of the subject say nothing of which story it is', () => {
  const [a, b] = pairOf(['Electric cars in Oslo get lanes', 'Electric cars in Oslo get chargers']);
  assert.equal(comparer().isAlike(a, b), false);
  const [c, d] = pairOf(['Electric cars Oslo: tax', 'Electric cars Oslo: tolls']);
  assert.equal(comparer(wordsOfSubject(['electric cars in Oslo'])).isAlike(c, d), false);
});

test('stories.same: an address counts without what a site adds to count its visitors', () => {
  assert.equal(pageOf('https://www.example.org/a/?utm_source=x&id=3'), pageOf('http://example.org/a?id=3'));
  assert.notEqual(pageOf('https://example.org/a?id=3'), pageOf('https://example.org/a?id=4'));
  const one = { title: 'Morning briefing', summary: '', feed: 'https://example.org/f' };
  const url = 'https://example.org/monday';
  const { isSame } = comparer();
  assert.equal(isSame({ ...one, url }, { ...one, url: 'https://example.org/tuesday' }), false);
  assert.equal(isSame({ ...one, url }, { ...one, url: `${url}?ref=x` }), true);
});

test('stories.subject: a phrase is found in any of its forms, and not inside another word', () => {
  assert.ok(speaksOf('Two new Heat Pumps tested', ['heat pump']));
  assert.ok(!speaksOf('The heat broke the pump', ['heat pump']));
  assert.ok(speaksOf('Die neue Wärmepumpenverordnung', ['Wärmepumpe']));
  assert.ok(!speaksOf('Careful with scars', ['car']));
  assert.ok(!speaksOf('Anything', ['!!']));
});
