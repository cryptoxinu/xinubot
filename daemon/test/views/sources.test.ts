import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject, Labels, View } from '@xinu/proto';
import { type SourceAnswer, type Sources, readSources } from '../../src/views/read-sources.ts';
import { viewsModule } from '../../src/views/module.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { pathIn, then } from '../documents/support/talk.ts';
import { automationApp } from '../support/automation-app.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { trackerDay } from '../trackers/support/day.ts';
import { FROM_OUTSIDE, PIPELINE, type TrackerLab, eur, trackerLab } from '../trackers/support/lab.ts';
import { sends, textAt } from './lab.ts';

const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const RUNS = `
fields:
  - { name: day, type: date }
  - { name: shoe, type: text }
  - { name: km, type: number }
  - { name: cost, type: money }
key: [day]
writers: [primary]
`;
const CSV = 'Shop,Paid (EUR)\nBakery,11.40\nMarket,30\nTotal,41.40\n';

const viewIn = async (d: Awaited<ReturnType<typeof trackerDay>>): Promise<View> => {
  const [row] = d.rows('SELECT id FROM views ORDER BY id DESC');
  assert.ok(row, d.lines.slice(-8).join(''));
  const { view } = (await d.phone.call('GET', `/views/${String(row['id'])}`)) as unknown as { view: View };
  return view;
};
const rowsAt = (v: View, i: number): JsonObject[] => (v.blocks[i] as unknown as { rows: JsonObject[] }).rows;
const resultAt = (v: View, i: number): Json | undefined => {
  const b = v.blocks[i];
  return b?.type === 'stat' && typeof b.value === 'object' ? b.value.result : undefined;
};

test('view.sources: a view shows a tracker, a table file and the reminders, and the bot typed none of the rows', async (t) => {
  const d = await trackerDay(t, [
    then((all) =>
      sends('view', {
        view: {
          title: 'This month',
          sources: [
            { id: 'runs', name: 'tracker', query: { tracker: 'runs', sort: '-day' } },
            { id: 'shops', name: 'file', query: { file: pathIn(all) } },
            { id: 'soon', name: 'reminders', query: { days: 30 } },
          ],
          blocks: [
            { type: 'list', id: 'last', source: 'runs', rows: [] },
            {
              ...{ type: 'stat', id: 'km', label: 'Run', unit: 'km' },
              value: { rule: 'sum', of: { source: 'runs', field: 'km' } },
            },
            {
              ...{ type: 'table', id: 'paid', source: 'shops', rows: [] },
              columns: [
                { key: 'Shop', title: 'Shop' },
                { key: 'Paid (EUR)', title: 'Paid' },
              ],
            },
            { type: 'list', id: 'to_do', source: 'soon', rows: [] },
          ],
        },
      }),
    ),
    says('Here it is.'),
    then((all) => {
      const id = /"viewId":"(vw_\w+)"/.exec(all)?.[1] ?? assert.fail(all.slice(-500));
      return sends('change', { change: { id, rev: 1, ops: [{ op: 'title', title: 'March' }] } });
    }),
    says('It has a new name.'),
  ]);
  assert.equal(await d.host.need('scheduler'), 'ready');
  d.tracker('runs', RUNS);
  for (const values of [
    { day: '2027-03-02', shoe: 'Red', km: 5.5, cost: eur(250) },
    { day: '2027-03-09', shoe: 'Blue', km: 8 },
  ])
    await d.phone.change('POST', '/trackers/personal/runs/records', { op: { type: 'upsert', values } });
  await automationApp(d.phone).remind({ text: 'Water the plants', at: '20m' });
  // One of a private talk is on no view of a shared one.
  const own = await d.thread();
  d.store.tx((tx) => {
    tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, own]);
    d.host.port('reminders').make(
      tx,
      { space: 'personal', text: 'Buy the ring', when: { at: '10m' } },
      {
        ...{ bot: 'primary', by: 'bot', provenance: 'user', given: [], threadId: own },
        labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
      },
    );
  });
  const thread = await d.thread();
  await d.gives(thread, 'Show me the month.', 'shops.csv', Buffer.from(CSV));

  const view = await viewIn(d);
  assert.deepEqual(
    rowsAt(view, 0).map((r) => [r['title'], r['at'], (r['cells'] as JsonObject)['km']]),
    [
      ['Blue', '2027-03-09', 8],
      ['Red', '2027-03-02', 5.5],
    ],
  );
  assert.deepEqual(
    rowsAt(view, 0).map((r) => r['end'] ?? null),
    [null, '2.50 EUR'],
    'what nobody has written down is empty',
  );
  assert.equal(resultAt(view, 1), 13.5);
  assert.deepEqual(
    rowsAt(view, 2).map((r) => r['cells']),
    [
      { Shop: 'Bakery', 'Paid (EUR)': '11.40 EUR' },
      { Shop: 'Market', 'Paid (EUR)': '30 EUR' },
    ],
    'the total of the file is none of its rows',
  );
  const [plants, ...others] = rowsAt(view, 3);
  assert.deepEqual(others, []);
  assert.equal(plants?.['title'], 'Water the plants');
  assert.match(textAt(plants, 'at'), /^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
  // What the view has read, its card and its conversation have read too.
  const [row] = d.rows('SELECT labels FROM views');
  const labels = JSON.parse(String(row?.['labels'])) as Labels;
  assert.deepEqual([labels.private, labels.spaces.includes('personal')], [true, true]);
  assert.ok(labels.privateSources.includes('tool:schedule'));
  assert.ok(d.host.port('labels').read(thread).labels.privateSources.includes('tool:schedule'));

  // The apps hear of a new row within a second, and what they read then has it, with no request to a model.
  const began = performance.now();
  const values = { day: '2027-03-10', shoe: 'Green', km: 3 };
  await d.phone.change('POST', '/trackers/personal/runs/records', { op: { type: 'upsert', values } });
  const told = (): JsonObject[] =>
    d
      .rows("SELECT payload FROM events WHERE type = 'view.changed' ORDER BY seq")
      .map((e) => JSON.parse(String(e['payload'])) as JsonObject);
  while (told().length === 0 && performance.now() - began < 1_000)
    await new Promise((done) => setImmediate(done));
  assert.deepEqual(told(), [{ viewId: view.id, rev: 2, blocks: ['last', 'km'], data: true }]);
  const asked = d.script.seen.length;
  const live = await viewIn(d);
  assert.deepEqual([live.rev, resultAt(live, 1), d.script.seen.length], [2, 16.5, asked]);

  // A change of the bot reads them too, and the bot has sent no row.
  assert.equal(await d.ask(thread, 'Call it March.'), 'succeeded', d.lines.slice(-8).join(''));
  d.script.check();
  const next = await viewIn(d);
  assert.deepEqual([next.title, next.rev, resultAt(next, 1)], ['March', 3, 16.5]);
  assert.deepEqual(
    rowsAt(next, 0).map((r) => r['title']),
    ['Green', 'Blue', 'Red'],
  );
});

const LEAD = { collection: 'pipeline', key: { firm: 'Birch' }, values: { stage: 'lead', amount: eur(5000) } };
/** What the bot of a chat gets for one source of its view. */
async function reads(
  x: TrackerLab,
  threadId: string,
  query: JsonObject,
  name = 'tracker',
): Promise<{ answer: SourceAnswer | undefined; labels: Sources['labels'] }> {
  const [run] = x.store.readTx((r) =>
    r.prepare('SELECT id, bot, space FROM runs WHERE thread_id = ? ORDER BY id DESC').all([threadId]),
  );
  const { id: runId, bot, space } = run ?? {};
  const call = { runId, threadId, bot, space, clock: x.clock } as unknown as ToolContext;
  const got = await readSources(x.h, { sources: [{ id: 'h', name, query }] }, call);
  return { answer: got.answers.get('h'), labels: got.labels };
}
const refusal = (a: SourceAnswer | undefined): string =>
  a !== null && a !== undefined && 'refused' in a ? a.refused : assert.fail(JSON.stringify(a));
const titles = (a: SourceAnswer | undefined): string[] =>
  a !== null && a !== undefined && 'rows' in a ? a.rows.map((r) => r.title) : assert.fail(JSON.stringify(a));

test('view.sources: the walls of a tracker hold for a view: its space, its privacy and what a child was given', async (t) => {
  const x = await trackerLab(t, { modules: [viewsModule()] });
  assert.equal(await x.h.need('views'), 'ready', x.f.lines.slice(-5).join('\n'));
  for (const bot of ['ada', 'cleo']) x.bot(bot);
  x.tracker('pipeline');
  x.tracker('health', `${PIPELINE.replace('[primary]', '[ada]')}private: true\n`);
  x.tracker(
    'plants',
    'fields: [{ name: plant, type: text }]\nkey: [plant]\nwriters: [primary]\n',
    'personal',
  );
  const chat = async (bot: string): Promise<string> => {
    const thread = x.chat({ bot });
    await x.tell(thread, 'Hello.');
    return thread;
  };
  const [ada, first, cleo] = [await chat('ada'), await chat('primary'), await chat('cleo')];
  await x.use(first, 'upsert', LEAD);
  await x.use(ada, 'upsert', { ...LEAD, collection: 'health' });

  const { answer } = await reads(x, cleo, { tracker: 'pipeline' });
  assert.deepEqual(titles(answer), ['Birch']);
  assert.ok(answer !== null && answer !== undefined && 'rows' in answer);
  assert.deepEqual([answer.rows[0]?.end, answer.writes], ['50 EUR', false]);
  assert.deepEqual(titles((await reads(x, ada, { tracker: 'health' })).answer), ['Birch']);

  // Word for word what is said of one that nobody has made.
  const none = refusal((await reads(x, cleo, { tracker: 'nothing' })).answer);
  for (const tracker of ['health', 'plants'])
    assert.equal(refusal((await reads(x, cleo, { tracker })).answer), none.replaceAll('nothing', tracker));
  for (const more of [{ space: 'personal' }, { bot: 'ada' }, { sql: 'SELECT * FROM records' }])
    assert.match(refusal((await reads(x, cleo, { tracker: 'pipeline', ...more })).answer), /Its fields/);
  assert.equal((await reads(x, cleo, {}, 'calendar')).answer, null, 'nobody has built it yet');

  // A child has the tools that it was given, whatever it shows.
  const child = (tools: string): void =>
    x.tx((tx) => {
      tx.prepare("UPDATE runs SET link = 'spawn', link_tools = ? WHERE thread_id = ?").run([tools, first]);
    });
  child('["web_search"]');
  assert.match(
    refusal((await reads(x, first, { tracker: 'pipeline' })).answer),
    /tracker\.query is not among/,
  );
  child('["tracker.query"]');
  assert.deepEqual(titles((await reads(x, first, { tracker: 'pipeline' })).answer), ['Birch']);
});

test('view.sources: rows from outside mark the view that shows them', async (t) => {
  const x = await trackerLab(t, { modules: [viewsModule()] });
  assert.equal(await x.h.need('views'), 'ready');
  x.tracker('pipeline');
  const [mail, clean] = [x.chat({ labels: FROM_OUTSIDE }), x.chat()];
  for (const thread of [mail, clean]) await x.tell(thread, 'Hello.');
  await x.use(mail, 'upsert', LEAD);
  const { answer, labels } = await reads(x, clean, { tracker: 'pipeline' });
  assert.deepEqual([titles(answer), labels.untrusted], [['Birch'], true]);
});
