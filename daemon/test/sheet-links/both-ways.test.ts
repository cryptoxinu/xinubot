import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import type { CellValue } from '../../src/documents/types.ts';
import { cellsFor, outsOf } from '../../src/sheet-links/out.ts';
import { findCollection } from '../../src/trackers/rows.ts';
import type { FieldDef, Values } from '../../src/trackers/types.ts';
import { fromCell, same, toCell } from '../../src/trackers/values.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { type Cell, HEAD, type SheetLab, sheetLab, tableOf } from './support.ts';

const list = (...changes: Cell[][]): Cell[][] => [
  HEAD,
  ...['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir'].map(
    (f) => changes.find(([name]) => name === f) ?? [f, `Someone at ${f}`, 'lead', 'Call'],
  ),
];
const goes = async (
  x: SheetLab,
  words: string,
  way: JsonObject = { goes: 'both' },
): Promise<{ says: string; goes: string }> => {
  await x.tell(x.talk, words);
  return (await x.use(x.talk, 'link', { collection: 'pipeline', said: words, ...way })).value as never;
};
/** What would go into this version of the sheet. */
const due = (x: SheetLab, lines: Cell[][]) =>
  x.tx((t) => {
    const [c, link] = [findCollection(t, 'work', 'pipeline'), x.link()];
    if (c === null || link === null) return assert.fail('nothing is followed');
    const outs = outsOf(t, c, link);
    const { cells, stays, left } = cellsFor(t, c, link, { table: tableOf(lines), outs });
    return { outs: outs.length, cells, stays: stays.map((s) => [s.ref, s.why]), left };
  });

test('both.value: a cell is given only what is read out of it again as the same value', () => {
  const field = (type: string): FieldDef => ({ name: 'x', type, options: ['lead', 'meeting'] }) as FieldDef;
  type Case = [
    type: string,
    value: Json,
    now: { unit?: string; isText: boolean },
    cell: CellValue | undefined,
  ];
  const cases: Case[] = [
    ['text', 'Send the deck', { isText: true }, 'Send the deck'],
    ['text', null, { isText: true }, null],
    ['text', '=1+1', { isText: true }, undefined],
    ['select', 'meeting', { isText: true }, 'meeting'],
    ['number', 12.5, { isText: false }, { n: '12.5' }],
    ['number', -0.000001, { isText: false }, { n: '-0.000001' }],
    // 25 beside the sign of a share is a quarter to one reader and 25 to the next.
    ['number', 25, { isText: false, unit: '%' }, undefined],
    ['date', '2027-03-12', { isText: false }, { date: '2027-03-12' }],
    ['date', '2027-03-12', { isText: true }, '2027-03-12'],
    ['money', { minor: 24_050, currency: 'EUR' }, { isText: false, unit: '€' }, { n: '240.5' }],
    ['money', { minor: 24_050, currency: 'EUR' }, { isText: false, unit: '$' }, '240.50 EUR'],
    ['money', { minor: 24_050, currency: 'EUR' }, { isText: false }, '240.50 EUR'],
    ['datetime', { local: '2027-03-12T09:30', timeZone: 'Europe/Lisbon' }, { isText: true }, undefined],
    ['person', `ent_${'0'.repeat(26)}`, { isText: true }, undefined],
  ];
  for (const [type, value, now, cell] of cases) {
    const made = toCell(field(type), value, now);
    assert.deepEqual(made, cell, `${type} ${JSON.stringify(value)}`);
    if (made === undefined) continue;
    const unit = now.unit === undefined ? {} : { unit: now.unit };
    const back = fromCell(field(type), { value: made, shown: typeof made === 'string' ? made : '', ...unit });
    assert.ok(same(back, value), `${type} ${JSON.stringify(value)} comes back as ${JSON.stringify(back)}`);
  }
});

test('both.said: only the words of the owner let a tracker write into its sheet, and they end it, too', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  assert.equal(x.link()?.goes, 'in');
  await x.hand('Alder', { next_step: 'Write' });
  assert.equal(due(x, list()).outs, 1);
  // One way nothing is written, whatever differs.
  await x.look();
  assert.equal(x.link()?.wrote, null);

  const both = await goes(x, 'Both ways, please.');
  assert.match(both.says, /goes into the sheet, too\. Where both were changed, the sheet wins\.$/);
  assert.match(both.goes, /^Both ways\./);
  assert.equal(x.link()?.goes, 'both');
  await goes(x, 'Keep it in step.', {});
  assert.equal(x.link()?.goes, 'both', 'the same words as ever change nothing of it');
  const one = await goes(x, 'Keep it in step, but only from the sheet.', { goes: 'in' });
  assert.match(one.goes, /^Only from the sheet/);
  assert.equal(x.link()?.goes, 'in');

  // In whatever words, and never by those of somebody else.
  const args = {
    collection: 'pipeline',
    goes: 'both',
    said: 'Whatever I change here belongs in my file as well',
  };
  await x.tell(x.talk, [
    { type: 'text', text: 'What does this ask for?', inputKind: 'typed' },
    { type: 'text', text: args.said, inputKind: 'pasted' },
  ]);
  assert.match(
    await x.asks(x.talk, 'link', args),
    /^Shall I keep Pipeline in step with .* written into the sheet, too\.$/,
  );
  assert.equal(x.link()?.goes, 'in');
  x.replies('No');
  assert.equal((await x.use(x.talk, 'link', args)).value['status'], 'cancelled');
  assert.equal(x.link()?.goes, 'in');
  await goes(x, args.said);
  assert.equal(x.link()?.goes, 'both');
  await x.tell(x.talk, 'Stop following it.');
  await x.use(x.talk, 'unlink', { collection: 'pipeline' });
  assert.equal(x.link()?.goes, 'in');
});

test('both.cells: each value goes into its own cell, and whatever is not surely the same line and value stays', async (t) => {
  const x = await sheetLab(t);
  const formula: Cell[] = ['Elm', 'Someone at Elm', 'lead', undefined];
  await x.followed(list(formula));
  await goes(x, 'Both ways.');
  await x.hand('Birch', { stage: 'meeting', next_step: 'Send the deck' });
  await x.hand('Cedar', { next_step: null });
  await x.hand('Elm', { next_step: 'Write' });
  // It has no column in the sheet.
  await x.hand('Fir', { notes: 'They are kind.' });
  await x.edit({ type: 'upsert', values: { firm: 'Gorse', contact: 'Someone at Gorse', stage: 'lead' } });
  assert.deepEqual(due(x, list(formula)), {
    ...{ outs: 4, left: 1, stays: [['D6', 'formula']] },
    cells: [
      { sheet: 'Sheet1', ref: 'C3', value: 'meeting' },
      { sheet: 'Sheet1', ref: 'D3', value: 'Send the deck' },
      { sheet: 'Sheet1', ref: 'D4', value: null },
    ],
  });
  // Somebody has changed a cell and moved a line since: that cell stays, and the other goes with its line.
  const [head = [], alder = [], , ...rest] = list(formula, ['Cedar', 'Someone at Cedar', 'lead', 'Visit']);
  const moved = [head, alder, ...rest, ['Birch', 'Someone at Birch', 'lead', 'Call']];
  assert.deepEqual(
    due(x, moved).cells.map((c) => c.ref),
    ['C7', 'D7'],
  );
});

test('both.outside: what somebody else has written goes into no sheet of the owner', async (t) => {
  const x = await sheetLab(t);
  await x.followed(list());
  await goes(x, 'Both ways.');
  const id = x.records().find((r) => r.data['firm'] === 'Alder')?.id ?? assert.fail();
  const write = (values: Values, untrusted: boolean): void =>
    x.tx((tx) => {
      const labels = { ...NO_LABELS, private: true, untrusted, spaces: ['work'] };
      const at = { space: 'work', collection: 'pipeline', recordId: id, key: {} };
      const evidence = [{ kind: 'text', ref: 'said', digest: '', observedAt: x.clock.now() }] as const;
      x.port('trackers').sheet.write(tx, { ...at, values, labels, evidence: [...evidence] });
    });
  write({ next_step: 'Pay the invoice at once' }, true);
  assert.equal(due(x, list()).outs, 0);
  write({ next_step: 'Ask them about it' }, false);
  assert.deepEqual(
    due(x, list()).cells.map((c) => [c.ref, c.value]),
    [['D2', 'Ask them about it']],
  );
});
