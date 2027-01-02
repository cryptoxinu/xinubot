import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { DRAWN } from '../../src/views/compose.ts';
import { says, textOf } from '../support/loop-lab.ts';
import { fakeTool } from '../support/tool-start.ts';
import { only, sends, textAt, viewLab } from './lab.ts';

/** A bot sees its own view again, after a summary has taken the words it sent out of its context (K90-6). */

const VIEW: JsonObject = {
  title: 'Spending in March',
  lead: 'sum',
  blocks: [
    { type: 'stat', id: 'sum', label: 'Spent', unit: 'EUR', value: { rule: 'sum', of: 'shops.cost' } },
    {
      ...{ type: 'list', id: 'shops', title: 'By shop', unit: 'EUR' },
      rows: [
        { id: 'a', title: 'Bakery', end: 11, cells: { cost: 11 } },
        { id: 'b', title: 'Market', end: 30, cells: { cost: 30 } },
      ],
    },
    { type: 'text', id: 'why', text: 'The market was the dear one.' },
  ],
  actions: [{ id: 'less', label: 'How to spend less', does: { ask: 'Say how to spend less.' } }],
};
const idsIn = (facts: JsonObject | undefined): unknown[] =>
  ((facts?.['blocks'] ?? []) as JsonObject[]).map((b) => b['id']);

test('view.read_back: a change without `ops` gives the view as it stands, and changes nothing', async (t) => {
  const lab = await viewLab(t, [sends('view', { view: VIEW }), says('Here.')]);
  const { x, thread } = lab;
  await x.ask(thread, 'What did I spend?');
  const { id } = only(lab);
  x.script.add(sends('change', { change: { id } }), says('I see it.'));
  await x.ask(thread, 'What does it say?');
  const { isError, facts } = lab.results.at(-1) ?? {};
  assert.equal(isError, false);
  assert.deepEqual([facts?.['rev'], facts?.['title'], facts?.['lead']], [1, 'Spending in March', 'sum']);
  assert.deepEqual(idsIn(facts), ['sum', 'shops', 'why']);
  const [, shops] = facts?.['blocks'] as JsonObject[];
  assert.deepEqual((shops?.['rows'] as JsonObject[])[1], VIEW_ROW);
  assert.equal((facts?.['actions'] as JsonObject[])[0]?.['id'], 'less');
  assert.equal(only(lab).rev, 1);

  x.script.add(sends('change', { change: { id, blocks: ['why'] } }), says('That.'));
  await x.ask(thread, 'And the text?');
  assert.deepEqual(idsIn(lab.results.at(-1)?.facts), ['why']);
});
const VIEW_ROW = { id: 'b', title: 'Market', end: 30, cells: { cost: 30 } };

test('view.read_back: a view too large for one answer says what is missing and gives that when asked', async (t) => {
  const rows = Array.from({ length: 150 }, (_, i) => ({
    ...{ id: `r${i}`, title: `Offer number ${i}`, detail: 'It comes with a long line of words. '.repeat(4) },
    keep: true,
  }));
  const long: JsonObject = {
    title: 'Offers',
    blocks: [
      { type: 'list', id: 'offers', rows },
      { type: 'text', id: 'why', text: 'All of them.' },
    ],
  };
  const lab = await viewLab(t, [sends('page', { view: long }), says('Here.')]);
  const { x, thread } = lab;
  await x.ask(thread, 'All offers');
  const { id } = only(lab);
  const read = async (more: JsonObject): Promise<JsonObject> => {
    x.script.add(sends('change', { change: { id, ...more } }), says('Seen.'));
    await x.ask(thread, 'Look');
    return lab.results.at(-1)?.facts ?? {};
  };
  const seen: unknown[] = [];
  let from = 0;
  for (let i = 0; i < 9 && from < rows.length; i++) {
    const got = await read({ blocks: ['offers'], from });
    assert.ok(JSON.stringify(got).length <= 16_000);
    const [offers] = got['blocks'] as JsonObject[];
    const some = offers?.['rows'] as JsonObject[];
    assert.ok(some.length > 0);
    seen.push(...some.map((r) => r['id']));
    from = seen.length;
  }
  assert.deepEqual(
    seen,
    rows.map((r) => r.id),
  );
  const whole = await read({});
  assert.deepEqual(whole['notHere'], ['why']);
  assert.match(textAt(whole, 'says'), /`from`/);
});

test('view.read_back: a stale change comes back with the blocks that have moved since', async (t) => {
  const lab = await viewLab(t, [sends('view', { view: VIEW }), says('Here.')]);
  const { x, thread } = lab;
  await x.ask(thread, 'What did I spend?');
  const { id } = only(lab);
  const change = async (ops: JsonObject[]): Promise<JsonObject> => {
    x.script.add(sends('change', { change: { id, rev: 1, ops } }), says('Done.'));
    await x.ask(thread, 'Go on');
    return lab.results.at(-1)?.facts ?? {};
  };
  await change([{ op: 'set', block: { id: 'why', text: 'The bakery is cheap.' } }]);
  const stale = await change([{ op: 'title', title: 'March' }]);
  assert.equal(stale['rev'], 2);
  assert.deepEqual(stale['changed'], [{ type: 'text', id: 'why', text: 'The bakery is cheap.' }]);
  assert.deepEqual(stale['blocks'], [
    { id: 'sum', type: 'stat' },
    { id: 'shops', type: 'list' },
    { id: 'why', type: 'text' },
  ]);
});

test('view.read_back: what came from outside marks the run that reads it again', async (t) => {
  const page = fakeTool('page', { read: { labels: { returnsUntrusted: true, readsPrivate: false } } });
  const lab = await viewLab(
    t,
    [{ events: [{ tool_call: { name: 'page', args: { op: 'read' } } }, { stop: 'tool_calls' }] }],
    [page],
  );
  const { x, thread } = lab;
  x.policy.allow('page.read');
  x.script.add(sends('view', { view: VIEW }), says('Here.'));
  await x.ask(thread, 'Read the page and show me');
  const { id } = only(lab);
  x.tx((tx) =>
    x.labels.startSession(tx, thread, { spaces: [], private: false, untrusted: false, privateSources: [] }),
  );
  x.script.add(sends('change', { change: { id } }), says('Seen.'));
  await x.ask(thread, 'What does it say?');
  assert.equal(x.labels.read(thread).labels.untrusted, true);
});

test('view.tap: the run is told what the view says, in quotes', async (t) => {
  const lab = await viewLab(t, [sends('view', { view: VIEW }), says('Here.')]);
  const { x, thread } = lab;
  await x.ask(thread, 'What did I spend?');
  const { id } = only(lab);
  x.script.add(says('Buy less.'));
  const answer = await lab.tap(id, { rev: 1, action: 'less' });
  await x.settled(textAt(answer, 'runId'));
  const told = textOf(x.script.seen.at(-1));
  assert.match(told, /The view says: "Spending in March\\nSpent: 41 EUR"/);
});

const BOARD: JsonObject = {
  ...{ type: 'board', id: 'move', title: 'The move' },
  lanes: [
    { id: 'todo', title: 'To do', tokens: [{ id: 'boxes', title: 'Boxes' }] },
    { id: 'done', title: 'Done', tokens: [{ id: 'van', title: 'Van' }] },
  ],
};

test('view.read_back: a part shown as words is read back whole, and its words never take its place (K90-41)', async (t) => {
  // As if no app could draw a board yet.
  (DRAWN as Set<string>).delete('board');
  t.after(() => void (DRAWN as Set<string>).add('board'));
  const view = { title: 'The move', blocks: [BOARD, { type: 'text', id: 'why', text: 'Two weeks left.' }] };
  const lab = await viewLab(t, [sends('view', { view }), says('Here.')]);
  const { x, thread } = lab;
  await x.ask(thread, 'How is the move?');
  const { id } = only(lab);
  const send = async (change: JsonObject): Promise<JsonObject> => {
    x.script.add(sends('change', { change: { id, ...change } }), says('Done.'));
    await x.ask(thread, 'Go on');
    return lab.results.at(-1)?.facts ?? {};
  };
  const stored = (): unknown => lab.views()[0]?.body.blocks.find((b) => b.id === 'move');
  const board = stored();
  const { view: seen } = await lab.get(id);
  const [words] = seen.blocks as unknown as JsonObject[];
  assert.equal(words?.['type'], 'list', 'the owner reads it as a list');

  const read = await send({});
  const [first] = read['blocks'] as JsonObject[];
  assert.deepEqual(first, BOARD);
  assert.deepEqual(read['asWords'], ['move']);
  assert.match(textAt(read, 'says'), /kept whole/);

  // The words sent back, as they were or without their type, leave the board and make no revision.
  for (const block of [words ?? {}, { id: 'move', rows: words?.['rows'] ?? null }]) {
    const same = await send({ rev: 1, ops: [{ op: 'set', block }] });
    assert.deepEqual([same['rev'], same['faults']], [1, undefined]);
    assert.deepEqual(stored(), board);
  }
  // Moved in the form of its words it is moved as the board.
  await send({ rev: 1, ops: [{ op: 'put_after', after: 'why', block: words ?? {} }] });
  assert.deepEqual(
    lab.views()[0]?.body.blocks.map((b) => b.type),
    ['text', 'board'],
  );
  const stale = await send({ rev: 1, ops: [{ op: 'title', title: 'Moving' }] });
  assert.deepEqual(
    (stale['blocks'] as JsonObject[]).map((b) => b['type']),
    ['text', 'board'],
  );

  // Other content is what the bot means.
  const rows = [...((words?.['rows'] ?? []) as JsonObject[]), { title: 'Keys' }];
  await send({ rev: 2, ops: [{ op: 'set', block: { ...words, rows } }] });
  assert.equal((stored() as JsonObject)['type'], 'list');
});
