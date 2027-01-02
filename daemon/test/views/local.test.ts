import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChoiceBlock, Json, View } from '@xinu/proto';
import { cardBlocks, cutRows } from '../../src/views/cut.ts';
import { answered, quizOf, sayAge, shuffled, tapped, thinned } from '../../src/views/local.ts';
import { type State, countedRows, stateOf } from '../../src/views/rows.ts';
import { fixture, read, viewOf } from './support.ts';
import { FILE, buildVectors } from './vectors.ts';

const line = (view: View, id: string, o = {}): (string | null)[] => {
  const block = view.blocks.find((b) => b.id === id);
  assert.ok(block);
  return cutRows(view, block, o).map((g) => g.line);
};
const rows = (n: number, more: (i: number) => object = () => ({})): object[] =>
  Array.from({ length: n }, (_, i) => ({ id: `r${i}`, title: `Row ${i}`, ...more(i) }));

test('view.derive: the shared vectors are what this code gives', () => {
  assert.deepEqual(read(FILE), JSON.parse(JSON.stringify(buildVectors())) as Json);
});

test('view.check: a cut says how many it hides, and what they are', () => {
  const lines = (list: object[], more: object = {}): (string | null)[] =>
    line(viewOf([{ type: 'list', rows: list, ...more }]), 'list');
  assert.deepEqual(lines(rows(3)), [null]);
  assert.deepEqual(lines(rows(4)), ['1 more: Row 3']);
  assert.deepEqual(lines(rows(5)), ['2 more: Row 3, Row 4']);
  assert.deepEqual(lines(rows(9)), ['6 more: Row 3, Row 4 and 4 others']);
  assert.deepEqual(
    lines(
      rows(6, (i) => ({ end: 240 + i })),
      { unit: 'EUR' },
    ),
    ['3 more, from 243 to 245 EUR'],
  );
  assert.deepEqual(
    lines(
      rows(6, (i) => ({ end: i === 5 ? 'free' : 240 + i })),
      { unit: 'EUR' },
    ),
    ['3 more, 2 of them from 243 to 244 EUR'],
  );
  assert.deepEqual(line(fixture('02').view, 'day', { now: '2027-03-11T09:41' }), [
    '2 more: Lunch with Noor at 13:00, Pick up the print at 18:00',
  ]);
});

test('view.check: a total that a card hides above the last one is named, and is none of the rows', () => {
  const lines = (n: number, ...totals: string[]): (string | null)[] =>
    line(
      viewOf([
        { type: 'list', rows: [...rows(n), ...totals.map((title) => ({ title, end: 1, isTotal: true }))] },
      ]),
      'list',
    );
  assert.deepEqual(lines(5, 'Total'), ['2 more: Row 3, Row 4']);
  assert.deepEqual(lines(5, 'Net', 'VAT', 'Total'), ['2 more: Row 3, Row 4; also Net, VAT']);
  assert.deepEqual(lines(2, 'Net', 'VAT', 'Total'), ['Also Net, VAT']);
  assert.deepEqual(lines(2, 'Net', 'VAT', 'Tip', 'Total'), ['Also Net, VAT and 1 other']);
});

test('view.check: what was not checked and what is picked is never cut', () => {
  const view = viewOf([
    {
      type: 'list',
      rows: rows(12, (i) =>
        i === 9 ? { keep: true } : i === 10 ? { state: 'not_checked' } : i === 11 ? { pick: true } : {},
      ),
    },
  ]);
  const [group] = cutRows(view, view.blocks[0] as never);
  assert.deepEqual(group?.rows, [9, 10, 11]);
  assert.equal(group?.more?.count, 9);
});

test('view.check: each group is cut by itself, and a filter hides nothing it does not say', () => {
  const view = fixture('10b').view;
  assert.deepEqual(line(view, 'rows'), [
    '6 more, from 279 to 421 EUR',
    '2 more: Rondo, estate; Wayline, estate',
  ]);
  const block = view.blocks.find((b) => b.id === 'not_checked');
  assert.ok(block);
  assert.deepEqual(cutRows(view, block, { limit: 0 })[0]?.rows, [0]);
});

test('view.check: the card has the lead, three more blocks and two controls, and every warning', () => {
  assert.deepEqual(cardBlocks(fixture('01').view), ['worth', 'why', 'since', 'five']);
  assert.deepEqual(cardBlocks(fixture('08').view), ['best', 'pumps', 'facts']);
  const many = viewOf(
    [
      ...['a', 'b', 'c', 'd', 'e'].map((id) => ({ type: 'text', id, text: id })),
      ...['s1', 's2', 's3'].map((id) => ({ type: 'slider', id, label: id, min: 0, max: 1, value: 0 })),
      ...['w1', 'w2', 'w3', 'w4'].map((id) => ({ type: 'text', id, text: id, kind: 'warning' })),
    ],
    { lead: 'c' },
  );
  assert.deepEqual(cardBlocks(many), ['c', 'w1', 'w2', 'w3', 'w4']);
});

test('view.tap: a quiz brings back what was missed and counts once', () => {
  const { view } = fixture('09b');
  const quiz = view.blocks[0] as ChoiceBlock;
  let state: State = {};
  const answer = (right: boolean): void => {
    const { question } = quizOf(quiz, state);
    const q = quiz.questions?.[question ?? 0];
    state = answered(quiz, state, q?.options.findIndex((o) => (o === q.right) === right) ?? 0);
    assert.equal(quizOf(quiz, state).question, question);
    state = tapped(view, state, { op: 'next', block: 'ask' });
  };
  for (const right of [true, true, false, true, true]) answer(right);
  assert.deepEqual(quizOf(quiz, state), {
    question: 2,
    chosen: null,
    place: 5,
    of: 5,
    right: 4,
    toRepeat: 1,
  });
  answer(false);
  answer(true);
  assert.deepEqual(quizOf(quiz, state), {
    question: null,
    chosen: null,
    place: 5,
    of: 5,
    right: 5,
    toRepeat: 0,
  });
});

test('view.tap: a shuffle keeps every one and is the same for the same seed', () => {
  const ids = Array.from({ length: 30 }, (_, i) => `r${i}`);
  assert.deepEqual(shuffled(ids, 5), shuffled(ids, 5));
  assert.notDeepEqual(shuffled(ids, 5), shuffled(ids, 6));
  assert.deepEqual(shuffled(ids, 5).toSorted(), ids.toSorted());
});

test('view.derive: a long line keeps its ends and its extremes at 400 points', () => {
  const values = Array.from({ length: 2000 }, (_, i) => Math.sin(i / 40) * i);
  values[777] = 9_999;
  values[1200] = -9_999;
  const kept = thinned(values);
  assert.ok(kept.length <= 400 && kept.length > 300);
  for (const i of [0, 777, 1200, 1999]) assert.ok(kept.includes(i), String(i));
  assert.deepEqual(thinned([1, 2, 3]), [0, 1, 2]);
});

test('view.owner_words: the age is the clock minus the stamp that the head shows', () => {
  const at = Date.UTC(2027, 2, 11, 9, 12);
  assert.equal(sayAge(Date.UTC(2027, 2, 11, 9, 41), at), '29 minutes old');
  assert.equal(sayAge(Date.UTC(2027, 2, 11, 10, 41), at), '1 hour old');
  // Read at 9:12:50 and shown as 9:12, so at 9:13:10 it is a minute old.
  assert.equal(sayAge(at + 70_000, at + 50_000), '1 minute old');
});

test('view.choice: a button sets a choice as a finger does, and the list beside it follows', () => {
  const view = viewOf([
    {
      type: 'choice',
      id: 'way',
      options: [
        { id: 'train', title: 'Train' },
        { id: 'car', title: 'Car' },
      ],
      value: ['train'],
    },
    {
      ...{ type: 'list', id: 'trips', where: { field: 'way', control: 'way' } },
      rows: [
        { title: 'Slow line', cells: { way: 'train' } },
        { title: 'Ring road', cells: { way: 'car' } },
      ],
    },
  ]);
  const set = (to: string): State => tapped(view, {}, { op: 'set', block: 'way', to });
  assert.deepEqual(set('car'), { way: ['car'] });
  assert.deepEqual(set(''), { way: [] });
  const [, trips] = view.blocks;
  assert.ok(trips);
  assert.deepEqual(
    countedRows(view, trips, { ...stateOf(view), ...set('car') })?.map((r) => r['title']),
    ['Ring road'],
  );
});
