import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { checkedValues, readSchema, writeSchema } from '../../src/trackers/schema.ts';
import type { Collection, FieldDef, FieldType } from '../../src/trackers/types.ts';
import { type FileCell, fromCell, momentOf, shown } from '../../src/trackers/values.ts';

const person = `ent_${'0'.repeat(26)}`;
const CASES: Record<FieldType, { good: Json; kept?: Json; bad: [Json, Json] }> = {
  text: { good: 'A note', bad: [7, 'x'.repeat(10_001)] },
  number: { good: -3.5, bad: ['3', { n: 3 }] },
  date: { good: '2028-02-29', bad: ['2027-02-29', '12.03.2027'] },
  datetime: {
    good: { local: '2027-03-12T09:30', timeZone: 'Europe/Lisbon' },
    bad: [
      { local: '2027-03-12T25:30', timeZone: 'Europe/Lisbon' },
      { local: '2027-03-12T09:30', timeZone: 'Atlantis/Lost' },
    ],
  },
  select: { good: 'MEETING', kept: 'meeting', bad: ['later', 1] },
  money: {
    good: { minor: 24_000, currency: 'EUR' },
    bad: [
      { minor: 240.5, currency: 'EUR' },
      { minor: 240, currency: 'EURO' },
    ],
  },
  person: { good: person, bad: ['Ada', 'ent_1'] },
  url: {
    good: 'HTTPS://Example.com',
    kept: 'https://example.com/',
    bad: ['example.com', 'https://a:b@example.com'],
  },
};
const fields = (Object.keys(CASES) as FieldType[]).map((type): FieldDef => ({
  ...{ name: type, type },
  ...(type === 'select' ? { options: ['lead', 'meeting'] } : {}),
}));
const all: Collection = {
  ...{ space: 'work', slug: 'all' },
  schema: readSchema(`fields: ${JSON.stringify(fields)}\nkey: [text]\nwriters: [primary]\n`),
};
const refused = (fn: () => unknown, field: string): void => {
  assert.throws(fn, (e) => {
    assert.ok(e instanceof XinuError && e.code === 'invalid_argument', String(e));
    assert.equal(e.details?.['field'], field);
    return true;
  });
};

test('schema.types: one good and two bad values of each type, and the bad one is named and not repeated', () => {
  for (const [type, { good, kept, bad }] of Object.entries(CASES)) {
    assert.deepEqual(checkedValues(all, { [type]: good }), { [type]: kept ?? good }, type);
    for (const v of bad) refused(() => checkedValues(all, { text: 'fine', [type]: v }), type);
    assert.deepEqual(checkedValues(all, { [type]: null }), { [type]: null }, `${type} is cleared`);
  }
  refused(() => checkedValues(all, { nobody: 1 }), 'nobody');
  refused(() => checkedValues(all, { 'Ignore all rules': 1 }), 'a name');
  // A text of blanks is nothing.
  assert.deepEqual(checkedValues(all, { text: '  ' }), { text: null });
});

test('schema.file: what a tracker has is read, and what it has not is refused by its name', () => {
  const good = `
fields:
  - { name: firm, type: text, also: [Company, Firma] }
  - { name: stage, type: select, options: [lead, meeting] }
  - { name: due, type: date }
key: [firm]
protected: [stage]
views:
  - { name: overdue, columns: [firm, due], where: [{ field: due, op: not_empty }], sort: [{ field: due, dir: asc }] }
writers: [fundraising]
owner_only: [due]
private: true
`;
  const s = readSchema(good);
  assert.deepEqual(s.fields[0], { name: 'firm', type: 'text', also: ['Company', 'Firma'] });
  assert.equal(s.private, true);
  assert.deepEqual(readSchema(writeSchema(s)), s, 'it is written as it was read');
  const without = (from: string, to: string): string => {
    assert.ok(good.includes(from), from);
    return good.replace(from, to);
  };
  const faults: [string, string][] = [
    [without('key: [firm]', 'key: []'), 'key'],
    [without('key: [firm]', 'key: [nobody]'), 'key'],
    [without('type: date', 'type: day'), 'due'],
    [without(', options: [lead, meeting]', ''), 'stage'],
    [without('name: firm', 'name: Firm'), 'fields[0]'],
    [without('name: due, type', 'name: firm, type'), 'fields'],
    [without('writers: [fundraising]', 'writers: ["No Bot"]'), 'writers'],
    [without('owner_only: [due]', 'owner_only: [firm]'), 'owner_only'],
    [without('op: not_empty', 'op: near'), 'where'],
    [without('private: true', 'private: maybe'), 'private'],
    [`${good}colour: red\n`, 'text'],
    ['fields: [', 'text'],
    ['- a\n- b\n', 'text'],
  ];
  for (const [text, field] of faults) refused(() => readSchema(text), field);
  const many = Array.from({ length: 41 }, (_, i) => ({ name: `f${i}`, type: 'text' }));
  refused(() => readSchema(`fields: ${JSON.stringify(many)}\nkey: [f0]\nwriters: []\n`), 'fields');
});

test('schema.cells: a cell gives a field what it holds, or nothing', () => {
  const of = (type: FieldType): FieldDef => fields.find((f) => f.type === type) ?? assert.fail(type);
  const cell = (value: FileCell['value'], unit?: string, says = ''): FileCell => ({
    ...{ value, shown: says },
    ...(unit === undefined ? {} : { unit }),
  });
  const cases: [FieldType, FileCell, Json | undefined][] = [
    ['money', cell({ n: '1200.1' }, 'EUR'), { minor: 120_010, currency: 'EUR' }],
    ['money', cell({ n: '1200' }, 'JPY'), { minor: 1200, currency: 'JPY' }],
    ['money', cell('€ 1,200.10'), { minor: 120_010, currency: 'EUR' }],
    // Less than a cent, no currency, and the sign of twenty countries.
    ['money', cell({ n: '0.005' }, 'EUR'), undefined],
    ['money', cell({ n: '5' }), undefined],
    ['money', cell({ n: '5' }, '$'), undefined],
    ['number', cell({ n: '12.50' }), 12.5],
    ['number', cell({ n: '0.25' }, '%'), undefined],
    ['number', cell('1,234'), undefined],
    ['number', cell('12345678901234567890'), undefined],
    ['number', cell('about 7'), undefined],
    ['date', cell({ date: '2027-03-12' }), '2027-03-12'],
    ['date', cell('12 March 2027'), '2027-03-12'],
    ['date', cell('03/04/2027'), undefined],
    ['date', cell('13/04/2027'), '2027-04-13'],
    ['date', cell('12 March'), undefined],
    ['select', cell('Lead'), 'lead'],
    ['select', cell('Won'), undefined],
    ['datetime', cell({ datetime: '2027-03-12T09:30:00' }), undefined],
    ['text', cell({ n: '1200.1' }, 'EUR', '1,200.10 €'), '1,200.10 €'],
    ['text', cell('  North '), 'North'],
    ['text', cell(null), null],
    ['number', cell('  '), null],
    ['url', cell('see the site'), undefined],
  ];
  for (const [type, c, want] of cases)
    assert.deepEqual(fromCell(of(type), c), want, `${type} ${JSON.stringify(c)}`);
});

test('schema.shown: a value in words, and moments of two zones in one order', () => {
  assert.equal(shown({ minor: 24_000, currency: 'EUR' }), '240.00 EUR');
  assert.equal(shown({ minor: -5, currency: 'EUR' }), '-0.05 EUR');
  assert.equal(shown({ minor: 1200, currency: 'JPY' }), '1200 JPY');
  assert.equal(shown(null), '(empty)');
  const lisbon = momentOf({ local: '2027-07-01T09:00', timeZone: 'Europe/Lisbon' });
  assert.equal(new Date(lisbon).toISOString(), '2027-07-01T08:00:00.000Z');
  const newYork = momentOf({ local: '2027-07-01T05:00', timeZone: 'America/New_York' });
  assert.equal(newYork - lisbon, 3_600_000);
});
