import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject, View } from '@xinu/proto';
import { changed } from '../../src/views/change.ts';
import { type ViewCheck, checkView } from '../../src/views/check.ts';
import { rowsIn } from '../../src/views/one-row.ts';
import { Report } from '../../src/views/report.ts';
import { says, textOf } from '../support/loop-lab.ts';
import { codeIs } from '../support/temp-store.ts';
import { only, sends, textAt, viewLab } from './lab.ts';
import { context, viewOf } from './support.ts';

const bill = (block: string, title: string, rows: object[], more: object = {}): object => ({
  ...{ type: 'table', id: block, title },
  columns: [
    { key: 'what', title: 'Month' },
    { key: 'cost', title: 'Cost', unit: 'EUR' },
  ],
  rows: rows.map((r) => ({ action: 'why', ...r })),
  ...more,
});
const january = (cost: number, id?: string): object => ({
  ...(id === undefined ? {} : { id }),
  cells: { what: 'January', cost },
});
const WHY = { id: 'why', label: 'Why so much?', does: { ask: 'Why is this bill so high?' } };
const check = (blocks: object[]): ViewCheck =>
  checkView(JSON.parse(JSON.stringify({ title: 'Bills', blocks, actions: [WHY] })) as Json, context());
const idsOf = (v: View | undefined): unknown[] =>
  (v?.blocks ?? []).flatMap((b) => rowsIn(b).map((r) => r['id']));

test('view.row_ids: an id that code gives carries the one of its block', () => {
  const found = check([
    bill('power', 'Power', [january(80), january(90)]),
    bill('water', 'Water', [january(30)]),
  ]);
  assert.deepEqual([found.faults, found.mended], [[], []]);
  assert.deepEqual(idsOf(found.view), ['power_r1', 'power_r2', 'water_r1']);
});

test('view.row_ids: two rows of one id are told apart, what names them follows, and the bot is told', () => {
  const found = check([
    bill('power', 'Power', [january(80, 'jan')]),
    bill('water', 'Water', [january(30, 'jan'), january(31, 'jan')]),
    {
      type: 'stat',
      id: 'gap',
      label: 'Gap',
      value: { rule: 'left', a: 'power.jan.cost', b: 'water.jan.cost' },
    },
    {
      ...{ type: 'stat', id: 'one', label: 'Water in January' },
      value: { rule: 'sum', of: 'water.cost', where: { field: 'id', is: 'jan' } },
    },
  ]);
  assert.deepEqual(found.faults, []);
  assert.deepEqual(idsOf(found.view), ['jan', 'water_jan', 'water_jan_2']);
  assert.deepEqual(found.mended, [
    { path: 'blocks.water.rows', code: 'told_apart', now: 'jan is water_jan, jan is water_jan_2' },
  ]);
  const [gap] = (found.view?.blocks ?? []).filter((b) => b.id === 'gap');
  assert.ok(gap?.type === 'stat' && typeof gap.value === 'object');
  assert.deepEqual([gap.value.b, gap.value.result], ['water.water_jan.cost', 50]);
});

test('view.row_ids: the longest ids of a block and of a row stay within their limit', () => {
  const [block, row] = ['b'.repeat(40), 'r'.repeat(60)];
  const { view } = check([
    bill('a', 'A', [january(1, row)]),
    bill(block, 'B', [january(2, row), january(3)]),
  ]);
  const ids = idsOf(view).map(String);
  assert.equal(new Set(ids).size, 3);
  assert.ok(
    ids.every((id) => id.length <= 60),
    ids.join(),
  );
});

test('view.row_ids: a tap in the second table names the row of the second table', async (t) => {
  const view = {
    ...{ title: 'Bills', actions: [WHY] },
    blocks: [
      bill('power', 'Power', [{ cells: { what: 'Power January', cost: 80 } }]),
      bill('gas', 'Gas', [{ cells: { what: 'Gas January', cost: 30 } }]),
    ],
  };
  const lab = await viewLab(t, [
    sends('view', { view: view as unknown as JsonObject }),
    says('Here.'),
    says('A new tariff.'),
  ]);
  const { x } = lab;
  await x.ask(lab.thread, 'My bills');
  const { id } = only(lab);
  const answer = await lab.tap(id, { rev: 1, action: 'why', row: 'gas_r1' });
  await x.settled(textAt(answer, 'runId'));
  assert.match(textOf(x.script.seen.at(-1)), /in the row "Gas January" \(id "gas_r1"\)/);

  // A view from before: both rows have one id, and a guess would act on the wrong bill.
  x.tx((tx) => {
    const old = JSON.parse(
      String(tx.prepare('SELECT body FROM views WHERE id = ?').get([id])?.['body']),
    ) as View;
    const same = JSON.stringify(old).replaceAll('power_r1', 'r1').replaceAll('gas_r1', 'r1');
    tx.prepare('UPDATE views SET body = ? WHERE id = ?').run([same, id]);
  });
  await assert.rejects(lab.tap(id, { rev: 1, action: 'why', row: 'r1' }), codeIs('conflict'));
});

const PEOPLE = viewOf([
  {
    ...{ type: 'list', id: 'who', title: 'Who comes' },
    rows: [
      { id: 'v1', title: 'Vera', detail: 'Bread' },
      { id: 'v2', title: 'Vera', detail: 'Wine' },
      { id: 't', title: 'Tom' },
    ],
  },
]);
const change = (row: Json, stands = false): { report: Report; view: JsonObject | undefined } => {
  const report = new Report(() => stands);
  const now = changed(PEOPLE, [{ op: 'row', block: 'who', row }], report);
  return { report, view: now?.view };
};

test('view.row_ids: a change by a name that two rows have asks which one', () => {
  const { report, view } = change({ title: 'Vera', done: true });
  assert.equal(view, undefined);
  assert.equal(report.faults[0]?.code, 'same_name');
  assert.match(report.faults[0]?.says ?? '', /v1 \(Vera\) in place 1 and v2 \(Vera\) in place 2/);
  assert.equal(change({ id: 'v2', done: true }).report.count, 0);
  const gone = new Report();
  assert.equal(changed(PEOPLE, [{ op: 'remove', block: 'who', row: 'Vera' }], gone), undefined);
});

test('view.row_ids: a new id with the name of a row is asked about once, and then is a new row', () => {
  const row = { id: 'tom', title: 'Tom', done: true };
  const first = change(row);
  assert.equal(first.report.faults[0]?.code, 'same_name');
  assert.match(first.report.faults[0]?.says ?? '', /no row "tom", and it has t \(Tom\)/);
  const second = change(row, true);
  assert.equal(second.report.count, 0);
  assert.equal(JSON.stringify(second.view).match(/"Tom"/g)?.length, 2);
});

test('view.row_ids: a row is found by the id that the bot gave it before code told it apart', () => {
  const base = check([
    bill('power', 'Power', [january(80, 'jan')]),
    bill('water', 'Water', [january(30, 'jan')]),
  ]).whole;
  assert.ok(base);
  const report = new Report();
  const now = changed(base, [{ op: 'row', block: 'water', row: { id: 'jan', cells: { cost: 35 } } }], report);
  assert.equal(report.count, 0);
  assert.deepEqual(idsOf(now?.view as unknown as View), ['jan', 'water_jan']);
  assert.match(JSON.stringify(now?.view), /"cost":35/);
});

test('view.row_ids: a former id that two rows may have had changes and removes nothing, and both are named', () => {
  const march = { id: 'water_jan', cells: { what: 'March', cost: 40 } };
  for (const [first, name] of [
    [march, 'March'],
    [january(31, 'jan'), 'January'],
  ] as const) {
    const base = check([
      bill('power', 'Power', [january(80, 'jan')]),
      bill('water', 'Water', [first, january(30, 'jan')]),
    ]).whole;
    assert.ok(base);
    assert.deepEqual(idsOf(base), ['jan', 'water_jan', 'water_jan_2']);
    for (const op of [
      { op: 'row', block: 'water', row: { id: 'jan', cells: { cost: 35 } } },
      { op: 'remove', block: 'water', row: 'jan' },
    ]) {
      const report = new Report();
      assert.equal(changed(base, [op], report), undefined, `${op.op} beside ${name}`);
      assert.deepEqual(
        report.faults.map((f) => f.code),
        ['same_name'],
      );
      const [{ says: told = '' } = {}] = report.faults;
      assert.ok(told.includes(`water_jan (${name}) in place 1 and water_jan_2 (January) in place 2`), told);
    }
    // By the name it has now, each of them is found.
    const own = { op: 'row', block: 'water', row: { id: 'water_jan', cells: { cost: 41 } } };
    const now = changed(base, [own], new Report())?.view as unknown as View;
    const costs = now.blocks.flatMap((b) => (b.type === 'table' ? b.rows.map((r) => r.cells['cost']) : []));
    assert.deepEqual(costs, [80, 41, 30]);
  }
});

test('view.row_ids: a tap that filters or changes a row follows its new name (K90-42)', () => {
  const only = { op: 'filter', block: 'water', where: { field: 'id', is: 'jan' } };
  const found = checkView(
    JSON.parse(
      JSON.stringify({
        title: 'Bills',
        blocks: [bill('power', 'Power', [january(80, 'jan')]), bill('water', 'Water', [january(30, 'jan')])],
        actions: [
          WHY,
          { id: 'only', label: 'Only January', does: { local: only } },
          { id: 'first', label: 'Power in January', does: { local: { ...only, block: 'power' } } },
        ],
      }),
    ) as Json,
    context(),
  );
  assert.deepEqual(found.faults, []);
  const names = (found.view?.actions ?? []).flatMap(({ does: { local } }) => local?.where?.is ?? []);
  assert.deepEqual(names, ['water_jan', 'jan']);
});
