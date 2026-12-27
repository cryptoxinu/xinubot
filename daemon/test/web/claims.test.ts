import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  around,
  numberIn,
  passagesInOutline,
  passagesOf,
  quoteIn,
  unprovedNumber,
} from '../../src/tools/web/claims.ts';

const PAGE = passagesOf(
  [
    '# Tents of the year',
    'The Fjell weighs **1,200 g** and costs [$349](https://shop.example.com/fjell) — it isn’t\nsugar-free, of course.',
    'It is not safe for children under 3. Revenue rose by 12% to €4.5 million in 2024-25.',
    '- Poles: 2\n- Pegs: 14, of steel\n  and light',
    '| Tent | Weight |\n| Fjell | 1200 g |\n| Dal | 900g |',
    'Between 10 - 20 people came at 10:30, about 1 300 in all, and 2**10 of B12.',
  ].join('\n\n'),
);
const has = (quote: string): boolean => quoteIn(PAGE, quote) !== null;
const number = (n: string): string => {
  const found = numberIn(PAGE, n);
  return typeof found === 'string' ? found : 'found';
};

test('claims.quote: the words of one passage are found, however the page draws them', () => {
  for (const quote of [
    'The Fjell weighs 1,200 g and costs $349',
    '"The Fjell weighs 1,200 g"',
    "it isn't sugar-free, of course.",
    'it isn’t\n sugar-free',
    'Pegs: 14, of steel and light',
    '- Pegs: 14, of steel',
    'Fjell | 1200 g',
    'Tents of the year',
    'not safe for children under 3',
  ])
    assert.ok(has(quote), quote);
});

test('claims.quote: changed digits, changed words and joined pieces are not found', () => {
  for (const quote of [
    ...['The Fjell weighs 1,300 g', 'The Fjell weighs 1200 g', 'the fjell weighs 1,200 g'],
    // Two passages, two cells and two places of one passage.
    ...['Poles: 2 Pegs: 14', 'Poles: 2\n- Pegs: 14', 'Fjell 1200 g', 'Tents of the year The Fjell weighs'],
    ...['The Fjell weighs 1,200 g ... sugar-free', 'The Fjell weighs 1,200 g it isn’t sugar-free'],
    '',
  ])
    assert.ok(!has(quote), quote);
});

test('claims.quote: a word or a number that is cut in two is another one', () => {
  for (const quote of [
    ...['The Fjell weighs 1', 'The Fjell weighs 1,2', '200 g and costs', '349 - it isn', 'it isn’t sugar'],
    ...[
      'Revenue rose by 12',
      'to €4.5',
      '4.5 million in 2024',
      'million in 2024',
      'en under 3',
      '20 people came',
    ],
    ...['Between 10', 'came at 10', '10 of B12', 'and 2**10 of B1'],
  ])
    assert.ok(!has(quote), quote);
  for (const quote of ['Revenue rose by 12%', 'to €4.5 million', 'in 2024-25', 'Between 10 - 20 people'])
    assert.ok(has(quote), quote);
});

test('claims.quote: where no space stands between words, a quote begins and ends anywhere', () => {
  const page = passagesOf('このテントの重さは900グラムです。');
  assert.ok(quoteIn(page, 'テントの重さは900グラム') !== null);
  assert.equal(quoteIn(page, 'テントの重さは90'), null);
  assert.ok(typeof numberIn(page, '900') === 'object');
  assert.equal(numberIn(passagesOf('人口は5万人です。'), '5'), 'as_part');
});

test('claims.number: a number is found as a number of its own, with the unit that it has', () => {
  for (const n of [
    '1,200 g',
    '1200 g',
    '1200',
    '$349',
    '12%',
    '12 percent',
    '€4.5 million',
    '14',
    '900g',
    '1300',
    'about 1300',
  ])
    assert.equal(number(n), 'found', n);
  for (const n of [
    '349',
    '€349',
    '12',
    '4.5',
    '€4.5',
    '€4.5 billion',
    '900',
    '-14',
    '10',
    '20',
    '2024',
    '14 of iron',
    'under 1300',
  ])
    assert.equal(number(n), 'as_part', n);
  for (const n of ['1,201 g', '120', '34', '23', '210', '1.200', '45']) assert.equal(number(n), 'absent', n);
  for (const n of ['many', '10-20', '3 May 2026']) assert.equal(number(n), 'not_one', n);
});

test('claims.number: each number of a claim stands in its proof', () => {
  const proof = 'Revenue rose by 12% to €4.5 million in 2024';
  for (const claim of [
    'It rose by 12 percent',
    'In 2024 it was 4.5 million',
    'It rose [s3]',
    'It was €4.5 mn',
  ])
    assert.equal(unprovedNumber(claim, proof), null, claim);
  assert.equal(unprovedNumber('It rose by 21% to €4.5 million', proof), '21%');
  assert.equal(unprovedNumber('It was $4.5 million', proof), '$4.5 million');
  assert.equal(unprovedNumber('It was €4.5 billion', proof), '€4.5 billion');
  assert.equal(unprovedNumber('It rose by 12', proof), '12');
});

test('claims.around: what stands before and after is shown on one line, and a long quote with its ends', () => {
  const spot = quoteIn(PAGE, 'safe for children');
  assert.ok(spot !== null);
  assert.match(around(spot), /^It is not safe for children under 3\. Revenue/);
  const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
  const [long, all] = [words.slice(words.indexOf('word40'), words.indexOf(' word160')), passagesOf(words)];
  const shown = around(quoteIn(all, long) ?? assert.fail('it stands there'));
  assert.ok(shown.length < 400 && shown.includes('word40') && shown.includes('word159'), shown);
  assert.doesNotMatch(shown, /\n/);
});

test('claims.outline: names and texts of a page count, and what a field holds does not', () => {
  const said = passagesInOutline(
    [
      'title: Light tents',
      'heading "The \\"Fjell\\"" [level=1]',
      'link "Weighs 900 g" [ref=e3] <https://example.com/a>',
      '  text: Costs $349: no more',
      'textbox "Search" [ref=e4]: It weighs 100 g',
    ].join('\n'),
  );
  assert.deepEqual(said, ['Light tents', 'The "Fjell"', 'Weighs 900 g', 'Costs $349: no more', 'Search']);
});

test('claims.linear: a page that is made to be slow is not', () => {
  for (const text of [
    '['.repeat(48_000),
    '1,'.repeat(24_000),
    '`'.repeat(48_000),
    '1 234'.repeat(9_000),
    'aa-'.repeat(16_000),
  ]) {
    const began = performance.now();
    const page = passagesOf(text);
    quoteIn(page, 'aa-aa-aa-aa');
    numberIn(page, '7');
    const took = performance.now() - began;
    assert.ok(took < 2_000, `${text.slice(0, 6)}: ${took} ms`);
  }
});
