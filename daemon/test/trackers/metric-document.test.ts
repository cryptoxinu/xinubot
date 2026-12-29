import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { codeIs } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { type Said, shippedTracker, type TrackerLab, trackerLab } from './support/lab.ts';

const collection = 'company-metrics';
const path = 'work/company-metrics';
const PERIOD = 'Q3 2026';
const FIGURES = [
  { metric: 'Turnover', value: 1403.5, unit: 'kEUR' },
  { metric: 'Staff', value: 61, unit: 'people' },
  { metric: 'Margin', value: 17, unit: '%' },
];
type Figure = (typeof FIGURES)[number];
/** A report of which page 7 says what is given, each time that it is read. */
const report = (says: { now: readonly Figure[]; name: string }) =>
  fakeTool('doc', {
    read: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () => {
        const lines = says.now.map((f) => `${f.metric} ${PERIOD} ${f.value} ${f.unit}`);
        const { content } = words(['[page 7]', ...lines].join('\n'));
        const facts = { type: 'text' as const, text: JSON.stringify({ path: says.name, pages: 9 }) };
        return { content: [facts, ...content], origin: 'untrusted' };
      },
    },
  });
const upsert = ({ metric, value, unit }: Figure): [string, JsonObject] => [
  'tracker',
  {
    ...{ op: 'upsert', collection, key: { metric, period: PERIOD }, source: '[page 7]' },
    values: { value, unit, source: '[page 7]' },
  },
];
async function lab(t: Parameters<typeof trackerLab>[0]) {
  const says = { now: FIGURES as readonly Figure[], name: '/reports/board.pdf' };
  const x = await trackerLab(t, { tools: [report(says)] });
  x.put(shippedTracker('work', collection));
  const reads = async (talk: string, figures: readonly Figure[] = says.now): Promise<Said[]> => {
    const all = figures.map(upsert);
    return (await x.does(talk, 'Take the figures out of the report.', ['doc', { op: 'read' }], ...all)).slice(
      1,
    );
  };
  return { x, says, reads };
}
interface Item {
  id: string;
  text: string;
}
const cards = (x: TrackerLab) =>
  x.openCards('proposal').map(({ id, body }) => ({
    id,
    proposal: body['proposalId'] as string,
    items: (body['items'] ?? []) as unknown as Item[],
  }));
const theCard = (x: TrackerLab) => {
  const [card, ...more] = cards(x);
  assert.deepEqual([more, x.proposals().map((p) => p.id)], [[], [card?.proposal]]);
  return card ?? assert.fail('nothing waits');
};
const rows = (x: TrackerLab) => x.records(collection).filter((r) => r.deletedAt === null);
const rowOf = (x: TrackerLab, metric: string) =>
  rows(x).find((r) => r.data['metric'] === metric) ?? assert.fail(metric);
const approved = (x: TrackerLab) =>
  x
    .port('metricClaims')
    .approved('work')
    .map((c) => [c.metric, c.value])
    .sort();

test('document.one_card: three figures of one file are one card, and one tap approves all of them', async (t) => {
  const { x, reads } = await lab(t);
  const got = await reads(x.chat());
  assert.equal(got.length, 3);
  const card = theCard(x);
  assert.deepEqual(got.at(-1)?.value.proposals, [card.proposal]);
  assert.deepEqual(card.items.map((i) => i.text).toSorted(), [
    'Margin, Q3 2026: 17 %, page 7',
    'Staff, Q3 2026: 61 people, page 7',
    'Turnover, Q3 2026: 1403.5 kEUR, page 7',
  ]);
  assert.equal(
    x.count("SELECT count(*) FROM cards WHERE kind = 'proposal'"),
    1,
    'it was one from the first on',
  );
  assert.deepEqual(approved(x), [], 'nothing holds before the tap');
  assert.ok(rows(x).every((r) => r.data['status'] !== 'approved'));

  await x.accept(card.proposal);
  assert.deepEqual(approved(x), [
    ['Margin', 17],
    ['Staff', 61],
    ['Turnover', 1403.5],
  ]);
  for (const r of rows(x)) {
    assert.deepEqual(
      [r.data['status'], r.data['source'], typeof r.data['as_of']],
      ['approved', '[page 7]', 'string'],
    );
    assert.ok(
      x
        .revisions(r.id)
        .at(-1)
        ?.evidence.some((e) => e.document?.page === 7),
    );
  }
  assert.deepEqual([cards(x), x.proposals()], [[], []]);
  // The same file read again says nothing new.
  await reads(x.chat());
  assert.deepEqual([cards(x), rows(x).length], [[], 3]);
});

test('document.left_out: a line that is left out goes, and is not asked again', async (t) => {
  const { x, reads } = await lab(t);
  const talk = x.chat();
  await reads(talk);
  const card = theCard(x);
  const staff = card.items.find((i) => i.text.startsWith('Staff')) ?? assert.fail();
  await x.accept(card.proposal, { drop: [staff.id] });
  assert.deepEqual(approved(x), [
    ['Margin', 17],
    ['Turnover', 1403.5],
  ]);
  assert.notEqual(x.row(staff.id).deletedAt, null);
  await reads(talk);
  assert.deepEqual([cards(x), rows(x).length], [[], 2]);
});

test('document.none: a no to the card approves nothing and leaves no draft behind', async (t) => {
  const { x, reads } = await lab(t);
  const talk = x.chat();
  await reads(talk);
  await x.reject(theCard(x).proposal);
  assert.deepEqual([approved(x), rows(x), cards(x)], [[], [], []]);
  await reads(talk);
  assert.deepEqual([rows(x), cards(x)], [[], []]);
});

test('document.again: a second read renews the card, and a tap on what stood there before does nothing', async (t) => {
  const { x, says, reads } = await lab(t);
  await reads(x.chat());
  const before = theCard(x);
  await reads(x.chat());
  assert.deepEqual(theCard(x), before, 'the same figures are the same card');

  says.now = FIGURES.map((f) => (f.metric === 'Staff' ? { ...f, value: 64 } : f));
  await reads(x.chat());
  const now = theCard(x);
  assert.equal(now.id, before.id);
  assert.notEqual(now.proposal, before.proposal);
  assert.ok(now.items.some((i) => i.text === 'Staff, Q3 2026: 64 people, page 7'));
  await assert.rejects(x.accept(before.proposal), codeIs('conflict'));
  await x.accept(now.proposal);
  assert.equal(rowOf(x, 'Staff').data['value'], 64);

  // Another value for one that is approved is a line that says what holds now.
  says.now = [
    { metric: 'Staff', value: 70, unit: 'people' },
    { metric: 'Margin', value: 19, unit: '%' },
  ];
  await reads(x.chat());
  const more = theCard(x);
  assert.deepEqual(more.items.map((i) => i.text).toSorted(), [
    'Margin, Q3 2026: 19 %, page 7, now approved: 17 %',
    'Staff, Q3 2026: 70 people, page 7, now approved: 64 people',
  ]);
  const margin = rowOf(x, 'Margin');
  await x.accept(more.proposal, { drop: [margin.id] });
  assert.deepEqual([rowOf(x, 'Staff').data['value'], rowOf(x, 'Margin').data['value']], [70, 17]);
});

test('document.selection: answering a correction by row cannot approve another figure on its card', async (t) => {
  const { x, says, reads } = await lab(t);
  const talk = x.chat();
  await reads(talk);
  await x.accept(theCard(x).proposal);
  says.now = [
    { metric: 'Staff', value: 70, unit: 'people' },
    { metric: 'Offices', value: 4, unit: 'sites' },
  ];
  await reads(talk);
  const card = theCard(x);
  assert.equal(card.items.length, 2);
  const staff = rowOf(x, 'Staff');
  await assert.rejects(x.accept(card.proposal, { records: [staff.id] }), codeIs('invalid_argument'));
  assert.deepEqual(theCard(x), card);

  // Once the owner fills in both protected fields, only Staff has pending fields. Both figures still need approval.
  const offices = rowOf(x, 'Offices');
  await x.edit(
    { type: 'upsert', recordId: offices.id, rev: offices.rev, values: { value: 5, unit: 'sites' } },
    path,
  );
  const edited = theCard(x);
  assert.deepEqual(edited.items.map((i) => i.id).sort(), [staff.id, offices.id].sort());
  assert.ok(edited.items.some((i) => i.text === 'Offices, Q3 2026: 5 sites, page 7'));
  await assert.rejects(x.accept(edited.proposal, { records: [staff.id] }), codeIs('invalid_argument'));
  assert.deepEqual(theCard(x), edited);
  assert.equal(rowOf(x, 'Staff').data['value'], 61);
  assert.notEqual(rowOf(x, 'Offices').data['status'], 'approved');
});

test('document.corrected: a figure that the owner puts right stands on the card as they wrote it', async (t) => {
  const { x, reads } = await lab(t);
  await reads(x.chat());
  const before = theCard(x);
  const row = rowOf(x, 'Turnover');
  await x.edit({ type: 'upsert', recordId: row.id, rev: row.rev, values: { value: 1500 } }, path);
  const card = theCard(x);
  assert.equal(card.id, before.id);
  assert.equal(card.items.length, 3);
  assert.ok(card.items.some((i) => i.text === 'Turnover, Q3 2026: 1500 kEUR, page 7'));
  assert.deepEqual(approved(x), []);
  await x.accept(card.proposal);
  assert.deepEqual(approved(x), [
    ['Margin', 17],
    ['Staff', 61],
    ['Turnover', 1500],
  ]);
});

test('document.said: one figure that they approve in the talk leaves the card, and the others wait', async (t) => {
  const { x, reads } = await lab(t);
  const talk = x.chat();
  await reads(talk);
  const said = 'The staff of 61 is right, approve it.';
  await x.tell(talk, said);
  const key = { metric: 'Staff', period: PERIOD };
  await x.use(talk, 'upsert', { collection, key, values: { status: 'approved' }, said });
  assert.deepEqual(approved(x), [['Staff', 61]]);
  assert.equal(theCard(x).items.length, 2);
});

test('document.kill: a stop between two figures leaves one card, and the next one joins it', async (t) => {
  const { x, reads } = await lab(t);
  const talk = x.chat();
  await reads(talk, FIGURES.slice(0, 2));
  const before = theCard(x);
  assert.equal(before.items.length, 2);
  await x.crash();
  await reads(talk, FIGURES.slice(2));
  const card = theCard(x);
  assert.deepEqual([card.id, card.items.length], [before.id, 3]);
  await x.accept(card.proposal);
  await x.crash();
  assert.deepEqual([approved(x).length, cards(x)], [3, []]);
});

test('document.purge: a figure that is deleted for good takes its line along, and the others keep their values', async (t) => {
  const { x, reads } = await lab(t);
  await reads(x.chat());
  const staff = rowOf(x, 'Staff');
  const purger = x.port('purger');
  const found = await purger.gather([staff.id]);
  await purger.written(x.tx((tx) => purger.begin(tx, found, false)));
  await purger.idle();
  const card = theCard(x);
  assert.deepEqual(card.items.map((i) => i.text).toSorted(), [
    'Margin, Q3 2026: 17 %, page 7',
    'Turnover, Q3 2026: 1403.5 kEUR, page 7',
  ]);
  for (const place of ['proposals WHERE diff', 'proposals WHERE change', 'cards WHERE body'])
    assert.equal(x.count(`SELECT count(*) FROM ${place} LIKE '%Staff%'`), 0, place);
  await x.accept(card.proposal);
  assert.deepEqual(approved(x), [
    ['Margin', 17],
    ['Turnover', 1403.5],
  ]);
});

test('document.other: a figure of another file has its own card', async (t) => {
  const { x, says, reads } = await lab(t);
  const talk = x.chat();
  await reads(talk, FIGURES.slice(0, 2));
  says.name = '/reports/plan.pdf';
  await reads(talk, FIGURES.slice(2));
  assert.deepEqual(
    cards(x)
      .map((c) => c.items.length)
      .sort(),
    [0, 2],
  );
});
