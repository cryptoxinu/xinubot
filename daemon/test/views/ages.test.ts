import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json, View } from '@xinu/proto';
import { checkView } from '../../src/views/check.ts';
import { wordsOn } from './planted.ts';
import { context, viewOf } from './support.ts';

/** 2027-03-11T09:38Z, which is the clock of `context`. */
const NOW = 1_804_757_880_000;
const at = (iso: string): number => Date.parse(iso);

function drawn(blocks: object[], more: object = {}): { view: View; codes: string[] } {
  const found = checkView(JSON.parse(JSON.stringify(viewOf(blocks, more))) as Json, context());
  assert.deepEqual(found.faults, []);
  assert.ok(found.view);
  return { view: found.view, codes: found.mended.map((m) => m.code) };
}

describe('view.honest_age: what a bot says of the age of its facts', () => {
  const rows = [
    { title: 'Front door', detail: 'updated 6 hours ago', end: 'locked' },
    { title: 'Smoke detector', detail: 'Checked 12 March 2024', endNote: 'as of 12 March 2024' },
    { title: 'Soup', endNote: '3 days old' },
  ];

  it('stays in rows, texts and warnings', () => {
    const { view, codes } = drawn([
      { type: 'list', id: 'home', title: 'Home', rows, means: 'Updated 2 days ago' },
      { type: 'text', id: 'a', text: 'The prices were checked 3 days ago. The visit is on Friday.' },
      { type: 'text', id: 'w', kind: 'warning', text: 'Prices were updated 9 days ago.' },
      { type: 'text', id: 'b', text: 'The bill of Mr Alder did not add up.' },
      {
        type: 'text',
        id: 'c',
        text: 'The validator of the bus ticket is broken. As of 9:12 it is still raining.',
      },
    ]);
    const words = wordsOn(view);
    for (const said of [
      ...[
        'updated 6 hours ago',
        'Checked 12 March 2024',
        'as of 12 March 2024',
        '3 days old',
        'Updated 2 days ago',
      ],
      ...['The prices were checked 3 days ago.', 'Prices were updated 9 days ago.'],
      ...[
        'The bill of Mr Alder did not add up.',
        'The validator of the bus ticket',
        'As of 9:12 it is still raining.',
      ],
    ])
      assert.ok(words.includes(said), said);
    assert.deepEqual(codes, []);
  });

  for (const [said, time] of [
    ['29 minutes old', '2027-03-11T09:09:00Z'],
    ['as of 9:12', '2027-03-11T09:12:00Z'],
    ['9:12', '2027-03-11T09:12:00Z'],
    ['Updated 5 minutes ago', '2027-03-11T09:33:00Z'],
    ['just now', '2027-03-11T09:38:00Z'],
    ['Prices are 2 hours old', '2027-03-11T07:38:00Z'],
    ['The prices were checked 3 days ago', '2027-03-08T09:38:00Z'],
    ['updated yesterday', '2027-03-10T00:00:00Z'],
    ['as of 9 March 2027', '2027-03-09T00:00:00Z'],
    ['as of 2027-03-09', '2027-03-09T00:00:00Z'],
    ['as of 23:10', '2027-03-10T23:10:00Z'],
  ] as const)
    it(`in the head of a view, "${said}" is the time of the view and no text`, () => {
      const { view, codes } = drawn([{ type: 'text', text: 'Two calls.' }], { aside: said });
      assert.equal(view.aside, undefined);
      assert.equal(new Date(view.asOf ?? 0).toISOString(), new Date(at(time)).toISOString());
      assert.deepEqual(codes, ['age']);
    });

  for (const said of ['as of the last meeting', '3 days in Lisbon', 'The bread is 2 days old', '11 March'])
    it(`leaves "${said}" in the head, as it says no age of the view`, () => {
      const { view, codes } = drawn([{ type: 'text', text: 'Two calls.' }], { aside: said });
      assert.equal(view.aside, said);
      assert.equal(view.asOf, NOW);
      assert.deepEqual(codes, []);
    });

  it('is typed as `readAt` of a row, and the oldest is the age of the view', () => {
    const { view } = drawn([
      {
        ...{ type: 'list', id: 'prices', title: 'Prices' },
        rows: [
          { title: 'Flour', end: '1.20 EUR', readAt: '2027-03-11T08:00' },
          { title: 'Butter', end: '2.90 EUR', readAt: '2027-03-09' },
        ],
      },
      { type: 'table', id: 't', columns: ['a'], rows: [{ readAt: '2027-03-10', cells: { a: 'x' } }] },
    ]);
    assert.equal(view.asOf, at('2027-03-09T00:00:00Z'));
  });

  it('is the time on the wall, also on the two days when the clocks change', () => {
    const zone = 'America/Los_Angeles';
    const asOf = (now: string, row: object, more: object = {}): string => {
      const raw = viewOf([{ type: 'list', id: 'prices', rows: [{ title: 'Flour', ...row }] }], more);
      const { view, faults } = checkView(raw, context({ now: at(now), today: now.slice(0, 10), zone }));
      assert.deepEqual(faults, []);
      return new Date(view?.asOf ?? 0).toISOString();
    };
    const [spring, autumn] = ['2027-03-14T18:00:00Z', '2027-11-07T19:00:00Z'];
    assert.equal(asOf(spring, { readAt: '2027-03-14T09:00' }), '2027-03-14T16:00:00.000Z');
    assert.equal(asOf(autumn, { readAt: '2027-11-07T09:00' }), '2027-11-07T17:00:00.000Z');
    assert.equal(asOf(spring, { readAt: '2027-03-14T09:00-07:00' }), '2027-03-14T16:00:00.000Z');
    // The evening before was in the other time.
    assert.equal(asOf(spring, {}, { aside: 'as of 23:10' }), '2027-03-14T07:10:00.000Z');
  });

  it('refuses a `readAt` that code cannot read', () => {
    const rows = [{ title: 'Flour', readAt: 'last week' }];
    const { faults } = checkView(viewOf([{ type: 'list', id: 'prices', rows }]), context());
    assert.deepEqual(
      faults.map((f) => [f.path, f.code]),
      [['blocks.prices.rows[0].readAt', 'bad_form']],
    );
  });
});

describe('view.owner_words: what only code says', () => {
  it('goes only where it is the sentence of code, letter for letter, or a code of the check', () => {
    const { view, codes } = drawn([
      {
        ...{ type: 'text', id: 'a' },
        text: 'Rent is paid. The split by shop didn’t add up. Ledger is checking it. The split didn’t add up, so Kim pays 4 EUR more. blocks[0].rows was wrong_number.',
      },
      { type: 'text', id: 'b', text: '“Sums” could not be shown here. Ask Ledger for it.' },
    ]);
    assert.equal(wordsOn(view).includes('checking it'), false);
    const [text, ...more] = view.blocks;
    assert.equal(more.length, 0);
    assert.equal(
      text?.type === 'text' && text.text,
      'Rent is paid. The split didn’t add up, so Kim pays 4 EUR more.',
    );
    assert.deepEqual(codes, ['fault_talk', 'fault_talk']);
  });
});
