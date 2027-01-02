import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { validateView } from '@xinu/proto/validators';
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
  const lab = await comparison(t);
  const { id, x } = lab;
  const read = await lab.change({ id, blocks: ['whole'] });
  assert.equal(read.isError, false);
  assert.deepEqual(
    read.facts['blocks'],
    (await lab.get(id)).view.blocks.filter((b) => b.id === 'whole'),
  );
  assert.equal((await lab.change({ id }, x.thread())).isError, true);
  assert.equal((await lab.change({ id, rev: 1, title: 'Changed' })).isError, true);
  assert.equal((await lab.get(id)).view.rev, 1);
});

test('view.keep: a comparison stays read-only by name and id after its card goes', async (t) => {
  const lab = await comparison(t);
  const { id, x, thread } = lab;
  await lab.keepWithoutCard();
  const later = x.thread();
  const read = await lab.change({ id: 'Travel' }, later);
  assert.deepEqual(
    [read.isError, read.facts['viewId'], x.labels.read(later).labels.untrusted],
    [false, id, true],
  );
  const ops = [{ op: 'title', title: 'Changed' }];
  const refused = await lab.change({ id: 'Travel', rev: 1, ops }, later);
  assert.equal(refused.isError, true);
  assert.equal((refused.facts['faults'] as JsonObject[])[0]?.['path'], 'id');
  assert.equal((await lab.change({ id, rev: 1, ops })).isError, true);
  assert.equal((await lab.get(id)).view.rev, 1);
  assert.deepEqual(x.events('view.changed'), []);
  x.tx((tx) => tx.prepare("UPDATE threads SET private_to = 'dev_1' WHERE id = ?").run([thread]));
  assert.equal((await lab.change({ id }, later)).isError, true);
});

test('view.keep: removing and restoring a cardless comparison preserves its creator', async (t) => {
  const lab = await comparison(t);
  const { id, x } = lab;
  await lab.keepWithoutCard();
  await x.route('DELETE /views/{id}', { id }, { clientOpId: 'remove-it' });
  await x.route('POST /views/{id}/restore', { id }, { clientOpId: 'restore-it' });
  assert.equal((await lab.change({ id })).isError, false);
  assert.equal((await lab.change({ id, rev: 1, title: 'Changed' })).isError, true);
  assert.equal(
    x.store.readTx((r) => isOfCode(r, id)),
    true,
  );
});

test('view.keep: the maker survives owner changes, pruning and redraws, even when a tool wrote the first version', async (t) => {
  const lab = await viewLab(t, []);
  const { x, thread } = lab;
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
      const bodies = (): unknown[] =>
        tx
          .prepare(
            `SELECT 0 AS current, body FROM view_revs WHERE view_id = ?
                     UNION ALL SELECT 1, body FROM views WHERE id = ? ORDER BY current`,
          )
          .all([id, id])
          .map((r) => JSON.parse(String(r['body'])) as unknown);
      assert.deepEqual(bodies(), [whole, whole]);
      const view = readView(tx, id);
      assert.ok(view);
      kept.keep(tx, view);
      openOf(tx).db.prepare('DELETE FROM cards WHERE id = ?').run([cardId]);
      kept.next(tx, view, { ...whole, simple: true });
      const versions = bodies();
      assert.equal(versions.length, 3);
      assert.ok(versions.every((body) => validateView(body)));
      rows.prune(tx, id, 1);
      const latest = readView(tx, id);
      assert.ok(latest);
      rows.redraw(tx, latest, { ...latest.whole, rev: 3 }, latest);
      assert.equal(isOfCode(tx, id), createdBy === 'engine');
      assert.deepEqual(bodies(), [
        { ...whole, simple: true, rev: 2 },
        { ...whole, simple: true, rev: 3 },
      ]);
    });
    assert.deepEqual((await lab.get(id)).view, { ...whole, simple: true, rev: 3 });
  }
});
