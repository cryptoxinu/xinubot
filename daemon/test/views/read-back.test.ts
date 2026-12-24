import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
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
