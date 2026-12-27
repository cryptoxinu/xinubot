import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, View } from '@xinu/proto';
import type { DaemonModule } from '../../src/host.ts';
import { says } from '../support/loop-lab.ts';
import { codeIs, typed } from '../support/temp-store.ts';
import { type ViewLab, only, sends, textAt, viewLab } from './lab.ts';

const shop = (id: string, title: string, cost: number): JsonObject => ({
  ...{ id, title, end: cost },
  cells: { cost },
});
const VIEW: JsonObject = {
  title: 'Spending in March',
  lead: 'sum',
  blocks: [
    {
      ...{ type: 'stat', id: 'sum', label: 'Spent', unit: 'EUR' },
      value: { rule: 'sum', of: { block: 'shops', field: 'cost' } },
    },
    {
      ...{ type: 'list', id: 'shops', title: 'By shop', unit: 'EUR' },
      rows: [shop('a', 'Bakery', 11), shop('b', 'Market', 30)],
    },
    { type: 'text', id: 'why', text: 'The market was the dear one.' },
  ],
};
const twelve: JsonObject = { op: 'set', block: { id: 'shops', rows: [shop('a', 'Bakery', 12)] } };

interface Changes extends ViewLab {
  id: string;
  /** One run of the bot that sends this change. */
  change(ops: JsonObject[], rev: number, id?: string): Promise<ViewLab['results'][number] | undefined>;
}
async function started(t: TestContext): Promise<Changes> {
  const lab = await viewLab(t, [sends('view', { view: VIEW }), says('Here.')]);
  await lab.x.ask(lab.thread, 'What did I spend?');
  const { id } = only(lab);
  return {
    ...{ ...lab, id },
    async change(ops, rev, of = id) {
      lab.x.script.add(sends('change', { change: { id: of, rev, ops } }), says('Done.'));
      await lab.x.ask(lab.thread, 'Go on');
      return lab.results.at(-1);
    },
  };
}
const stat = (v: View): unknown => {
  const [b] = v.blocks;
  return b?.type === 'stat' && typeof b.value === 'object' ? b.value.result : undefined;
};

test('view.learn: the first wish of a run stays first when the clock is set back', async (t) => {
  const lab = await viewLab(t, [sends('view', { view: VIEW }), says('Here.')]);
  const { x, thread } = lab;
  const run = await x.ask(thread, 'What did I spend?');
  x.clock.set(-1_000);
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO messages (id, thread_id, role, source, blocks, run_id, origin, created_at)
         VALUES (?, ?, 'owner', 'owner', ?, ?, 'owner', ?)`,
      )
      .run([x.e.newId('msg'), thread, JSON.stringify(typed('Only March')), run, x.clock.now()]),
  );
  await x.route('POST /views/{id}/keep', { id: only(lab).id }, { clientOpId: 'keep' });
  assert.deepEqual(lab.rows('SELECT wish FROM view_examples'), [{ wish: 'What did I spend?' }]);
});

test('view.change: a bot changes its view in place, and an open app is told which blocks moved', async (t) => {
  const lab = await started(t);
  const { x, id } = lab;
  const [card] = lab.rows('SELECT id, kind, created_by, body, fallback FROM cards');
  assert.deepEqual([card?.['kind'], card?.['created_by']], ['view', 'bot']);
  const body = JSON.parse(String(card?.['body'])) as JsonObject;
  assert.equal(card?.['fallback'], 'Spending in March\nSpent: 41 EUR');
  assert.equal(body['page'], undefined);
  assert.deepEqual(lab.results[0]?.facts, {
    viewId: id,
    rev: 1,
    cardId: card?.['id'],
    mended: [],
    leftOut: [],
  });

  const sent = x.clock.now();
  await x.clock.advance(60_000);
  const answer = await lab.change([twelve], 1);
  assert.deepEqual([answer?.isError, answer?.facts['rev']], [false, 2]);
  const got = await lab.get(id);
  assert.equal(stat(got.view), 12, 'code counts again');
  assert.equal(got.view.rev, 2);
  assert.equal((got['changed'] as JsonObject)['line'], 'Changed: “Spent”, “By shop”.');
  const [event] = x.events('view.changed');
  assert.deepEqual(event, { viewId: id, rev: 2, blocks: ['sum', 'shops'] });
  // The stat names its rule and was not sent again, yet it is as new as the rows that it counts.
  assert.ok((got.view.asOf ?? 0) > sent);
  const [next] = lab.rows('SELECT body, fallback FROM cards');
  const now = JSON.parse(String(next?.['body'])) as JsonObject;
  assert.deepEqual([now['rev'], next?.['fallback']], [2, 'Spending in March\nSpent: 12 EUR']);

  // A change that leaves the data alone leaves its age alone too.
  await x.clock.advance(60_000);
  await lab.change([{ op: 'title', title: 'March' }], 2);
  const third = await lab.get(id);
  assert.deepEqual([third.view.title, third.view.asOf], ['March', got.view.asOf]);
  assert.equal((await lab.get(id, 1)).view.title, 'Spending in March');
  // One that changes nothing makes no revision.
  const same = await lab.change([{ op: 'title', title: 'March' }], 3);
  assert.equal(same?.facts['rev'], 3);
  assert.equal(only(lab).rev, 3);
});

test('view.change: a stale base is refused with the revision and the blocks that stand', async (t) => {
  const lab = await started(t);
  await lab.change([twelve], 1);
  const stale = await lab.change([twelve], 1);
  assert.equal(stale?.isError, true);
  const { faults, rev, blocks } = stale.facts as { faults: JsonObject[]; rev: number; blocks: JsonObject[] };
  assert.deepEqual([faults[0]?.['code'], rev], ['stale', 2]);
  assert.deepEqual(blocks[1], { id: 'shops', type: 'list' });
  assert.equal(only(lab).rev, 2);
  const nowhere = await lab.change([twelve], 1, 'vw_01JZ0000000000000000000009');
  const [why] = nowhere?.facts['faults'] as JsonObject[];
  assert.match(textAt(why, 'says'), new RegExp(`newest is ${lab.id}`));
});

test('view.change: a change at fault leaves the view that stands, however often it is sent', async (t) => {
  const lab = await started(t);
  const wrong = { op: 'set', block: { id: 'sum', value: { rule: 'sum', of: 'shops.price' } } };
  lab.x.script.add(
    sends('change', { change: { id: lab.id, rev: 1, ops: [wrong] } }),
    sends('change', { change: { id: lab.id, rev: 1, ops: [wrong] } }),
    says('It could not be done.'),
  );
  await lab.x.ask(lab.thread, 'By price');
  const [, first, second] = lab.results;
  assert.match(first?.more ?? '', /send the change once more/);
  assert.match(second?.more ?? '', /stands as it was/);
  assert.equal(only(lab).rev, 1);
  assert.equal(stat((await lab.get(lab.id)).view), 41);
});

test('view.change: another bot, another conversation and the engine keep theirs', async (t) => {
  const lab = await started(t);
  const { x, id } = lab;
  const other = x.thread();
  x.script.add(sends('change', { change: { id, rev: 1, ops: [twelve] } }), says('No.'));
  await x.ask(other, 'Change it');
  assert.equal(lab.results.at(-1)?.isError, true);
  x.tx((tx) => tx.prepare("UPDATE views SET bot = 'another' WHERE id = ?").run([id]));
  assert.equal((await lab.change([twelve], 1))?.isError, true);
  assert.equal(only(lab).rev, 1);
});

test('view.change: ten revisions are kept', async (t) => {
  const lab = await started(t);
  for (let rev = 1; rev <= 11; rev++) await lab.change([{ op: 'title', title: `Take ${rev}` }], rev);
  const kept = lab.rows('SELECT rev FROM view_revs ORDER BY rev').map((r) => r['rev']);
  assert.deepEqual(kept, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  await assert.rejects(lab.get(lab.id, 2), codeIs('not_found'));
});

test('view.again: at fault twice, the card stands with what is right, and its bot is told to say the rest', async (t) => {
  const bad: JsonObject = {
    title: 'Steps',
    blocks: [
      { type: 'text', id: 'why', text: 'Walk a little more.' },
      { type: 'chart', id: 'c', kind: 'bars', x: ['Mon'], series: [{ name: 'Steps', values: [1, 2] }] },
      { type: 'list', id: 'pots', rows: [{ title: 'Basil', soil: 'sandy' }] },
    ],
  };
  const lab = await viewLab(t, [sends('view', { view: bad }), sends('view', { view: bad }), says('Here.')]);
  await lab.x.ask(lab.thread, 'My steps');
  const [first, second] = lab.results;
  // Both faults come at once, though the form of a row is read before the sums are.
  assert.deepEqual(
    (first?.facts['faults'] as JsonObject[]).map((f) => f['code']),
    ['unknown_field', 'uneven'],
  );
  assert.equal(second?.isError, false);
  assert.deepEqual(second.facts['leftOut'], ['c']);
  assert.match(textAt(second.facts, 'say'), /Say in your answer what they were to say/);
  assert.match(JSON.stringify(lab.views().at(-1)?.body.blocks), /Soil sandy/);
});

test('view.page: what a card of the same answer warns of stands on its page too', async (t) => {
  const warning = { type: 'text', id: 'w', kind: 'warning', text: 'Do not eat this one raw.' };
  const list = { type: 'list', id: 'l', title: 'Found', rows: [{ title: 'Morel' }, { title: 'Penny bun' }] };
  const page = (blocks: object[]): JsonObject => ({ view: { title: 'Mushrooms', blocks } as JsonObject });
  const lab = await viewLab(t, [
    sends('view', page([list, warning])),
    sends('page', page([list, { type: 'text', id: 'w', text: 'More on each.' }])),
    sends('page', page([list, { type: 'text', id: 'own', text: 'Do not eat this one raw. Cook it.' }])),
    says('Here.'),
  ]);
  await lab.x.ask(lab.thread, 'What did I find?');
  const [, first, second] = lab.views();
  const kinds = (v: View | undefined): unknown[] | undefined =>
    v?.blocks.map((b) => (b.type === 'text' ? [b.kind ?? 'text', b.text] : b.type));
  assert.deepEqual(kinds(first?.body), [
    'list',
    ['text', 'More on each.'],
    ['warning', 'Do not eat this one raw.'],
  ]);
  assert.deepEqual(lab.results[1]?.facts['mended'], [{ path: 'blocks', code: 'warned' }]);
  assert.equal(second?.body.blocks.length, 2, 'said already');
  // Another answer begins without it.
  lab.x.script.add(sends('page', page([list])), says('Here.'));
  await lab.x.ask(lab.thread, 'Only the list');
  assert.equal(lab.views().at(-1)?.body.blocks.length, 1);
});

test('view.sources: a mark of a source is the name of its site, as a view draws no links', async (t) => {
  const web: DaemonModule = {
    ...{ name: 'sources', core: false, requires: [] },
    wire: (h) =>
      h.provide('citations', {
        load: () => Promise.resolve(),
        render: (_: string, text: string) => text,
        named: (_: string, text: string) => text.replace('[s1]', '(tents.example)'),
      } as never),
  };
  const view = { title: 'Tents', blocks: [{ type: 'text', id: 'a', text: 'Two people fit [s1].' }] };
  const lab = await viewLab(t, [sends('view', { view }), says('Here.')], [], [web]);
  await lab.x.ask(lab.thread, 'Which tent?');
  const block = lab.views()[0]?.body.blocks[0];
  assert.equal(block?.type === 'text' && block.text, 'Two people fit (tents.example).');
});
