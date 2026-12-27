import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { cardOf as opinion } from '../../src/second-opinion/card.ts';
import { openOf } from '../../src/store/index.ts';
import { NONE } from '../../src/tools/labels.ts';
import { KeptViews } from '../../src/views/keep.ts';
import { ViewRows, cardOf, isOfCode, readView } from '../../src/views/store.ts';
import { says } from '../support/loop-lab.ts';
import { type ViewLab, only, sends, viewLab } from './lab.ts';
import { viewOf } from './support.ts';

interface Comparison extends ViewLab {
  id: string;
  change(request: JsonObject, here?: string): Promise<ViewLab['results'][number]>;
  keepWithoutCard(): Promise<void>;
}

async function comparison(t: TestContext): Promise<Comparison> {
  const lab = await viewLab(t, []);
  const { x, thread } = lab;
  const made = opinion({
    first: { name: 'One', answer: 'Take the train.' },
    second: { name: 'Two', answer: 'Take the bus.' },
    compared: null,
    files: 0,
    untrusted: true,
  });
  const cardId = x.tx((tx) =>
    x.h.port('viewCards').put(tx, {
      ...made,
      bot: 'primary',
      space: 'work',
      threadId: thread,
      runId: x.e.newId('run'),
      labels: { ...NONE, untrusted: true },
    }),
  );
  const { id } = only(lab);
  const change: Comparison['change'] = async (request, here = thread) => {
    const index = lab.results.length;
    x.script.add(sends('change', { change: request }), says('Done.'));
    await x.ask(here, 'Go on');
    return lab.results[index] ?? assert.fail('no answer');
  };
  const keepWithoutCard = async (): Promise<void> => {
    await x.route('POST /views/{id}/keep', { id }, { clientOpId: 'keep-it', name: 'Travel' });
    x.tx((tx) => openOf(tx).db.prepare('DELETE FROM cards WHERE id = ?').run([cardId]));
  };
  return { ...lab, id, change, keepWithoutCard };
}

test('view.change: the bot can read a comparison in its conversation but cannot rewrite it', async (t) => {
  const { id, change, x, get } = await comparison(t);
  const read = await change({ id, blocks: ['whole'] });
  assert.equal(read.isError, false);
  assert.deepEqual(
    read.facts['blocks'],
    (await get(id)).view.blocks.filter((b) => b.id === 'whole'),
  );
  assert.equal((await change({ id }, x.thread())).isError, true);
  assert.equal((await change({ id, rev: 1, title: 'Changed' })).isError, true);
  assert.equal((await get(id)).view.rev, 1);
});

test('view.keep: a comparison stays read-only by name and id after its card goes', async (t) => {
  const { id, change, x, thread, get, keepWithoutCard } = await comparison(t);
  await keepWithoutCard();
  const later = x.thread();
  const read = await change({ id: 'Travel' }, later);
  assert.deepEqual(
    [read.isError, read.facts['viewId'], x.labels.read(later).labels.untrusted],
    [false, id, true],
  );
  const ops = [{ op: 'title', title: 'Changed' }];
  const refused = await change({ id: 'Travel', rev: 1, ops }, later);
  assert.equal(refused.isError, true);
  assert.equal((refused.facts['faults'] as JsonObject[])[0]?.['path'], 'id');
  assert.equal((await change({ id, rev: 1, ops })).isError, true);
  assert.equal((await get(id)).view.rev, 1);
  assert.deepEqual(x.events('view.changed'), []);
  x.tx((tx) => tx.prepare("UPDATE threads SET private_to = 'dev_1' WHERE id = ?").run([thread]));
  assert.equal((await change({ id }, later)).isError, true);
});

test('view.keep: an older comparison without its card still has its code revision', async (t) => {
  const { id, change, x, keepWithoutCard } = await comparison(t);
  await keepWithoutCard();
  x.tx((tx) =>
    tx.prepare("UPDATE view_revs SET body = json_remove(body, '$.createdBy') WHERE view_id = ?").run([id]),
  );
  assert.equal((await change({ id })).isError, false);
  assert.equal((await change({ id, rev: 1, title: 'Changed' })).isError, true);
  assert.equal(
    x.store.readTx((r) => isOfCode(r, id)),
    true,
  );
});

test('view.keep: the maker survives owner changes, pruning and redraws, even when a tool wrote the first version', async (t) => {
  const { x, thread, get } = await viewLab(t, []);
  const rows = new ViewRows({ clock: x.clock, blobs: () => x.h.port('blobs') });
  const kept = new KeptViews({ clock: x.clock, rows: () => rows });
  for (const createdBy of ['bot', 'engine'] as const) {
    const whole = viewOf([{ type: 'text', text: 'Take the train.' }], { id: rows.newId() });
    const { id } = whole;
    x.tx((tx) => {
      const cardId = tx.putCard({
        kind: 'view',
        threadId: thread,
        createdBy,
        labels: NONE,
        ...cardOf(whole, false),
      });
      const row = { bot: 'primary', space: 'work', threadId: thread, cardId, whole, untrusted: false };
      rows.add(tx, row, { by: 'code', labels: NONE });
      const view = readView(tx, id);
      assert.ok(view);
      kept.keep(tx, view);
      openOf(tx).db.prepare('DELETE FROM cards WHERE id = ?').run([cardId]);
      kept.next(tx, view, { ...whole, simple: true });
      rows.prune(tx, id, 1);
      const latest = readView(tx, id);
      assert.ok(latest);
      rows.redraw(tx, latest, { ...latest.whole, rev: 3 }, latest);
      assert.equal(isOfCode(tx, id), createdBy === 'engine');
    });
    assert.deepEqual((await get(id)).view, { ...whole, simple: true, rev: 3 });
  }
});
