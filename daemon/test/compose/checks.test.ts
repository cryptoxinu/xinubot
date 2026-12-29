import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import { CHECKS, type Built, type Wanted, findingsOf } from '../../src/compose/checks.ts';
import type { Values } from '../../src/compose/print.ts';
import type { FreeBlock } from '../../src/compose/tree.ts';

const FONTS = '/Type /FontDescriptor /FontFile2 5 0 R';
const clause: FreeBlock = { id: 'law', t: 'para', text: ['The law of the place applies.'] };
const blocks: FreeBlock[] = [
  { id: 'head', t: 'heading', level: 1, text: ['Offer'] },
  { id: 'when', t: 'para', text: ['We begin on ', { field: 'day' }, '.'] },
  { id: 'cost', t: 'table', head: [['What'], ['Sum']], rows: [[['Work'], [{ field: 'sum' }]]] },
];
const values: Values = { day: '3 March 2027', sum: '480.00 EUR' };
const PAGE = 'Offer\nWe begin on\n3 March 2027.\nWhat Sum\nWork 480.00 EUR\nThe law of the place applies.';

/** What is found in a file with these pages, of a document that is sound but for `o`. */
function found(
  pages: readonly string[],
  o: { more?: FreeBlock[]; fonts?: string; leadsOut?: string[] } & Partial<Wanted> = {},
): string[] {
  const { more = [], fonts = FONTS, leadsOut = [], ...wanted } = o;
  const built: Built = { bytes: Buffer.from(fonts), pages, leadsOut };
  const printed = [
    ...[...blocks, ...more].map((block) => ({ block, isFixed: false })),
    { block: clause, isFixed: true },
  ];
  return findingsOf(built, { kind: 'letter', printed, values, said: '', ...wanted }).map((f) => f.check);
}
const para = (text: string): FreeBlock => ({ id: 'own', t: 'para', text: [text] });
const withOwn = (text: string): string => PAGE.replace('\nThe law', `\n${text}\nThe law`);

describe('checks.each', () => {
  it('a sound file has no finding, also over pages with their numbers', () => {
    assert.deepEqual(found([PAGE]), []);
    const [one = '', two = ''] = PAGE.split(/\n(?=What)/);
    assert.deepEqual(found([`${one}\n1 / 2`, `${two}\n2 / 2`]), []);
  });
  const each: Record<(typeof CHECKS)[number], () => string[]> = {
    placeholder_left: () => found([withOwn('Name: TBD')], { more: [para('Name: TBD')] }),
    text_cut: () => found([PAGE.replace('Offer', 'Off')]),
    empty_page: () => found([`${PAGE}\n1 / 2`, '2 / 2']),
    heading_alone: () => {
      const [one = '', two = ''] = PAGE.split(/\n(?=We)/);
      return found([`${one}\n1 / 2`, `${two}\n2 / 2`]);
    },
    font_replaced: () => found([PAGE], { fonts: '/Type /FontDescriptor' }),
    page_limit: () => {
      const [one = '', two = ''] = PAGE.split(/\n(?=What)/);
      return found([`${one}\n1 / 2`, `${two}\n2 / 2`], { kind: 'one_pager' });
    },
    field_place: () => found([PAGE.replace('3 March 2027', '03/03/2027')]),
    unsourced_figure: () => found([withOwn('It takes 14 days.')], { more: [para('It takes 14 days.')] }),
    outside_reference: () => found([PAGE], { leadsOut: ['an address'] }),
    fixed_text: () => found([PAGE.replace('law of the place', 'law of another place')]),
  };
  for (const name of CHECKS)
    it(`${name} fails for its fault, and nothing else does`, () => assert.deepEqual(each[name](), [name]));
});

describe('placeholder_left', () => {
  for (const text of ['{{name}}', '[date]', 'TODO', 'Lorem ipsum dolor', 'Name: ______'])
    it(`"${text}" is no text`, () =>
      assert.deepEqual(found([withOwn(text)], { more: [para(text)] }), ['placeholder_left']));
  for (const text of ['as it stood [1] and [2, 3]', 'he said "recieved [sic]"', 'the lease [\u2026] ends'])
    it(`"${text}" is a text as it should be`, () =>
      assert.deepEqual(found([withOwn(text)], { more: [para(text)] }), []));
  it('a word of another language is none', () =>
    assert.deepEqual(found([withOwn('Es todo.')], { more: [para('Es todo.')] }), []));
  it('a field without a value stands as its name, and keeps the document open', () => {
    const page = PAGE.replace('3 March 2027', '[day]');
    assert.deepEqual(found([page], { values: { sum: '480.00 EUR' } }), ['placeholder_left']);
  });
});

test('a letter is as long as it has to be, and only a one-pager has one page', () => {
  const pages = PAGE.split(/\n(?=What|Work|The law)/);
  const numbered = pages.map((text, i) => `${text}\n${i + 1} / ${pages.length}`);
  assert.equal(pages.length, 4);
  assert.deepEqual(found(numbered), []);
  assert.deepEqual(found(numbered, { kind: 'one_pager' }), ['page_limit']);
});

test('a page with a picture and no word is not empty, and a second one is', () => {
  const picture: FreeBlock = { id: 'photo', t: 'picture', picture: 'a'.repeat(64) };
  const more = [picture];
  assert.deepEqual(found([`${PAGE}\n1 / 2`, '2 / 2'], { more }), []);
  assert.deepEqual(found([`${PAGE}\n1 / 3`, '2 / 3', '3 / 3'], { more }), ['empty_page', 'empty_page']);
});

describe('field.place', () => {
  it('a value that stands elsewhere on the page and not at its place does not count', () =>
    assert.deepEqual(found([`${PAGE.replace('3 March 2027', '4 March 2027')}\n3 March 2027`]), [
      'field_place',
    ]));
  it('a value of a table that is not whole does not count', () =>
    assert.deepEqual(found([PAGE.replace('480.00 EUR', '408.00 EUR')]), ['field_place']));
});

describe('fixed.each_fault', () => {
  const law = '\nThe law of the place applies.';
  for (const [fault, page] of [
    ['missing', PAGE.replace(law, '')],
    ['doubled', PAGE + law],
    ['moved', `${law}\n${PAGE.replace(law, '')}`],
    ['changed', PAGE.replace('applies', 'does not apply')],
  ] as const)
    it(`a fixed block that is ${fault} fails the build`, () => assert.notDeepEqual(found([page]), []));
});

describe('unsourced_figure', () => {
  for (const text of ['It costs €90.', 'We give 15% off.', 'It is due 2027-04-01.', 'Pay by May 3.'])
    it(`"${text}" needs a source`, () =>
      assert.deepEqual(found([withOwn(text)], { more: [para(text)] }), ['unsourced_figure']));
  it('what the owner has written in the conversation needs no other', () => {
    const own = 'We give 15% off.';
    assert.deepEqual(found([withOwn(own)], { more: [para(own)], said: 'and give them 15% off' }), []);
  });
});

describe('unsourced_figure.each_block', () => {
  const row = (...cells: string[]): string[][] => cells.map((c) => [c]);
  const table = (head: string[], ...rows: string[][]): FreeBlock => ({
    ...{ id: 'own', t: 'table', head: row(...head), rows: rows.map((r) => row(...r)) },
  });
  const heading = (text: string): FreeBlock => ({ id: 'own', t: 'heading', level: 2, text: [text] });
  const list = (...items: string[]): FreeBlock => ({
    id: 'own',
    t: 'list',
    ordered: false,
    items: row(...items),
  });
  const sign = (who: string): FreeBlock => ({ id: 'own', t: 'sign_here', who });
  const missing = (block: FreeBlock, said = ''): string[] =>
    findingsOf(
      { bytes: Buffer.from(FONTS), pages: [], leadsOut: [] },
      { kind: 'letter', printed: [{ block, isFixed: false }], values, said },
    ).flatMap((f) => (f.check === 'unsourced_figure' ? [f.detail.split('"')[1] ?? ''] : []));

  for (const [what, block, figure] of [
    ['a heading', heading('For CHF 90 a month'), 'CHF 90'],
    ['a paragraph', para('It costs Fr. 90.'), 'Fr. 90'],
    ['a paragraph with a small code', para('It costs eur 90.'), 'eur 90'],
    ['a day in another language', para('Bis am 3. März.'), '3. März'],
    ['an item', list('for the work', 'EUR 90 for the rest'), 'EUR 90'],
    ['a cell under its currency', table(['What', 'EUR'], ['Work', '90']), '90'],
    ['a cell beside its currency', table(['What', 'Sum', ''], ['Work', '1390.50', 'net']), '1390.50'],
    ['a head', table(['What', 'Up to 90 EUR'], ['Work', 'yes']), '90 EUR'],
    ['the label of a place to sign', sign('For 90 EUR'), '90 EUR'],
  ] as const)
    it(`${what} is looked at by itself`, () => {
      assert.deepEqual(missing(block), [figure]);
      assert.deepEqual(missing(block, `yes, ${figure}, please`), []);
    });
  it('two cells or two items never read as one figure', () => {
    assert.deepEqual(missing(table(['No.', 'What'], ['1', 'USD account'], ['2', 'EUR account'])), []);
    assert.deepEqual(missing(list('the plan for room 14', 'days off')), []);
  });
  it('a whole figure of the owner counts, and a part of one does not', () => {
    assert.deepEqual(missing(para('It costs 390 EUR.'), 'the fee is 1390 EUR'), ['390 EUR']);
    assert.deepEqual(missing(para('It costs 390 EUR.'), 'the fee is 1,390 EUR'), ['390 EUR']);
    assert.deepEqual(missing(para('It costs 390 EUR.'), 'the fee is 1 390 EUR'), ['390 EUR']);
    assert.deepEqual(missing(para('It costs 390 EUR.'), 'the fee is 390 EUR.'), []);
    assert.deepEqual(missing(para('It costs 1500EUR.'), 'the fee is 1500 EUR'), []);
  });
  it('a digit that touches a value makes another value, also one that the owner has written somewhere', () => {
    const block: FreeBlock = { id: 'own', t: 'para', text: ['It costs 1', { field: 'sum' }, '.'] };
    assert.deepEqual(missing(block, 'take 1 of them'), ['1…']);
  });
  it('words that are no figures are left alone', () => {
    for (const text of ['Three out of 4 agree.', 'A set of 2.', 'The top 5 are listed.', 'See clause 7.'])
      assert.deepEqual(missing(para(text)), [], text);
  });
  it('a label that stands for something is found in a place to sign too', () => {
    const more = [sign('TBD')];
    assert.ok(found([PAGE], { more }).includes('placeholder_left'));
  });
});
