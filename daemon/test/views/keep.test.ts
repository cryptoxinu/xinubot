import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, KeptView, View } from '@xinu/proto';
import { openOf } from '../../src/store/index.ts';
import { KeptViews } from '../../src/views/keep.ts';
import { ViewRows, readView } from '../../src/views/store.ts';
import { says } from '../support/loop-lab.ts';
import { codeIs } from '../support/temp-store.ts';
import { type ViewLab, sends, textAt, viewLab } from './lab.ts';

/** What the owner keeps: its name, its places, its versions, and the way back of each (rules 31, 35 to 37 and 39). */

const DAY = 24 * 60 * 60_000;
const SEEN = 'What did I spend in March?';
const spending = (title = 'Spending in March', cost = 11): JsonObject => ({
  ...{ title, lead: 'sum' },
  blocks: [
    { type: 'stat', id: 'sum', label: 'Spent', unit: 'EUR', value: cost },
    { type: 'list', id: 'shops', title: 'By shop', rows: [{ id: 'a', title: 'Bakery' }] },
    { type: 'text', id: 'one', text: 'The bakery was dear.' },
    { type: 'text', id: 'two', text: 'It was cold.' },
    { type: 'text', id: 'three', text: 'The market was closed.' },
  ],
});

interface Kept extends ViewLab {
  /** A bot sends a view, asked for in these words; gives its id. */
  shows(view: JsonObject, words?: string, thread?: string): Promise<string>;
  /** The bot sends a change and the test gets its answer. */
  changes(change: JsonObject, thread?: string): Promise<ViewLab['results'][number]>;
  helps(words: string, thread?: string): Promise<string>;
  call(route: string, id?: string, more?: JsonObject): Promise<JsonObject>;
  keep(id: string, name?: string): Promise<KeptView>;
  list(query?: JsonObject): Promise<KeptView[]>;
  told(): JsonObject[];
}
async function started(t: TestContext): Promise<Kept> {
  const lab = await viewLab(t, []);
  const { x } = lab;
  let n = 0;
  const call: Kept['call'] = (route, id = '', more = {}) =>
    x.route(route as never, { id }, { clientOpId: `op-${++n}`, ...more });
  const runs = async (turn: ReturnType<typeof sends>, words: string, thread: string): Promise<void> => {
    x.script.add(turn, says('Done.'));
    await x.ask(thread, words);
  };
  return {
    ...{ ...lab, call, told: () => x.events('view.kept') },
    async shows(view, words = SEEN, thread = lab.thread) {
      await runs(sends('view', { view }), words, thread);
      return textAt(lab.results.at(-1)?.facts, 'viewId');
    },
    async changes(change, thread = lab.thread) {
      await runs(sends('change', { change }), 'Go on', thread);
      return lab.results.at(-1) ?? assert.fail('no answer');
    },
    async helps(words, thread = lab.thread) {
      await runs(sends('help', { words }), 'Look it up', thread);
      return JSON.stringify(x.script.seen.at(-1));
    },
    async keep(id, name) {
      const { view } = await call('POST /views/{id}/keep', id, name === undefined ? {} : { name });
      return view as unknown as KeptView;
    },
    async list(query = {}) {
      const { views } = await x.route('GET /views', {}, {}, { query });
      return views as unknown as KeptView[];
    },
  };
}
const setTo = (value: number): JsonObject => ({ op: 'set', block: { id: 'sum', value } });
const valueOf = ({ view }: { view: View }): unknown => {
  const [b] = view.blocks;
  return b?.type === 'stat' ? b.value : undefined;
};
const details = async (p: Promise<unknown>): Promise<JsonObject | undefined> => {
  try {
    await p;
  } catch (e) {
    return (e as { details?: JsonObject }).details;
  }
  return assert.fail('it was not refused');
};

test('view.keep: a view is kept under its title or a name, found again, and every app is told', async (t) => {
  const lab = await started(t);
  const id = await lab.shows(spending());
  assert.deepEqual(await lab.list(), [], 'nothing is kept by itself');
  const kept = await lab.keep(id);
  assert.deepEqual([kept.name, kept.rev, kept.removedAt], ['Spending in March', 1, undefined]);
  assert.deepEqual(kept.places, { pin: false, home: false, widget: false });
  assert.deepEqual(await lab.keep(id), kept, 'to keep it again changes nothing');

  // Two of a bot never have one name, or "Open Spending" would open either.
  const other = await lab.shows(spending());
  assert.equal((await lab.keep(other)).name, 'Spending in March 2');
  assert.deepEqual(await details(lab.keep(other, ' spending in MARCH ')), { name: 'spending in MARCH' });
  assert.equal((await lab.keep(other, 'Money')).name, 'Money');
  await assert.rejects(lab.keep(other, '  '), codeIs('invalid_argument'));

  // The bot gives its view another title. The name is the owner's.
  await lab.changes({ id: other, rev: 1, ops: [{ op: 'title', title: 'Spending in spring' }] });
  const [first] = await lab.list();
  assert.deepEqual(
    [first?.id, first?.name, first?.title, first?.rev],
    [other, 'Money', 'Spending in spring', 2],
  );
  assert.deepEqual((await lab.list({ bot: 'nobody' })).length, 0);
  assert.deepEqual(lab.told().at(-1)?.['viewId'], other);
  assert.equal((lab.told().at(-1)?.['view'] as JsonObject)['name'], 'Money');
});

test('view.keep: 40 for a bot and 12 on Home, and the answer names the one to remove first', async (t) => {
  const lab = await started(t);
  const ids: string[] = [];
  for (let n = 1; n <= 41; n++) {
    await lab.x.clock.advance(1_000);
    ids.push(await lab.shows(spending(`Month ${n}`)));
  }
  const [oldest = '', second = ''] = ids;
  for (const id of ids.slice(0, 40)) await lab.keep(id);
  const full = await details(lab.keep(ids[40] ?? ''));
  assert.deepEqual(full, { most: 40, first: { id: oldest, name: 'Month 1' } });

  const place = (id: string, to: JsonObject): Promise<JsonObject> =>
    lab.call('POST /views/{id}/places', id, to);
  for (const id of ids.slice(0, 12)) await place(id, { home: true });
  assert.deepEqual(await details(place(ids[12] ?? '', { home: true })), {
    ...{ most: 12, first: { id: oldest, name: 'Month 1' } },
  });
  // The other places have no limit of their own, and what is not named stays.
  const { view } = await place(second, { pin: true });
  assert.deepEqual((view as unknown as KeptView).places, { pin: true, home: true, widget: false });
  await place(second, { home: false });
  await place(ids[12] ?? '', { home: true });
  await assert.rejects(place(ids[40] ?? '', { pin: true }), codeIs('conflict'), 'it is not kept');
});

test('view.keep: what is removed is gone everywhere, comes back whole for 30 days, and then goes with all it had', async (t) => {
  const lab = await started(t);
  const { x } = lab;
  const id = await lab.shows(spending());
  await assert.rejects(lab.call('DELETE /views/{id}', id), codeIs('conflict'), 'it is not kept');
  await lab.keep(id, 'Money');
  await lab.call('POST /views/{id}/places', id, { home: true, pin: true });
  await lab.changes({ id, rev: 1, ops: [setTo(12)] });
  await x.clock.advance(DAY);
  await lab.call('DELETE /views/{id}', id);
  assert.deepEqual(lab.told().at(-1), { viewId: id });
  assert.deepEqual(await lab.list(), []);
  await assert.rejects(lab.get(id), codeIs('not_found'));
  await assert.rejects(lab.call('POST /views/{id}/act', id, { rev: 2, action: 'x' }), codeIs('not_found'));
  assert.deepEqual(
    (await lab.list({ removed: 'true' })).map((v) => v.id),
    [id],
  );

  // Another one takes the name meanwhile.
  const other = await lab.shows(spending());
  await lab.keep(other, 'Money');
  const { view } = await lab.call('POST /views/{id}/restore', id);
  const back = view as unknown as KeptView;
  assert.deepEqual(
    [back.name, back.rev, back.places],
    ['Money 2', 2, { pin: true, home: true, widget: false }],
  );
  assert.equal(valueOf(await lab.get(id)), 12);
  assert.equal(valueOf(await lab.get(id, 1)), 11, 'with its versions');
  await assert.rejects(lab.call('POST /views/{id}/restore', id), codeIs('not_found'), 'it is not removed');

  const kept = new KeptViews({
    clock: x.clock,
    rows: () => new ViewRows({ clock: x.clock, blobs: () => x.h.port('blobs') }),
  });
  const sweep = (): void => kept.sweep((fn) => x.tx(fn));
  const left = (): number[] =>
    ['views', 'view_revs', 'view_state'].map((table) =>
      Number(
        lab.rows(
          `SELECT count(*) AS n FROM ${table} WHERE ${table === 'views' ? 'id' : 'view_id'} = ?`,
          id,
        )[0]?.['n'],
      ),
    );
  await lab.call('DELETE /views/{id}', id);
  await x.clock.advance(30 * DAY - 1);
  sweep();
  assert.deepEqual(left(), [1, 2, 0]);
  await x.clock.advance(1);
  await assert.rejects(lab.call('POST /views/{id}/restore', id), codeIs('not_found'));
  sweep();
  assert.deepEqual(left(), [0, 0, 0]);
  assert.deepEqual(
    (await lab.list()).map((v) => v.id),
    [other],
  );
});

test('view.versions: ten for 90 days, each with a line, and an earlier one comes back whole', async (t) => {
  const lab = await started(t);
  const { x } = lab;
  const id = await lab.shows(spending());
  await lab.keep(id);
  for (let rev = 1; rev <= 11; rev++) await lab.changes({ id, rev, ops: [setTo(rev * 100)] });
  const { rev, revisions } = (await lab.call('GET /views/{id}/revs', id)) as unknown as {
    rev: number;
    revisions: { rev: number; by: string; line: string }[];
  };
  assert.equal(rev, 12);
  assert.deepEqual(
    revisions.map((r) => r.rev),
    [12, 11, 10, 9, 8, 7, 6, 5, 4, 3],
  );
  assert.deepEqual([revisions[0]?.by, revisions[0]?.line], ['bot', 'Changed: “Spent”.']);

  for (const { rev: of } of revisions.slice(1)) {
    const was = (await lab.get(id, of)).view;
    const { rev: now } = await lab.call('POST /views/{id}/bring-back', id, { rev: of });
    const { view } = await lab.get(id);
    assert.deepEqual({ ...view, rev: of }, was);
    assert.equal(view.rev, now);
    if (Number(now) - 9 > of - 1) break;
  }
  const newest = (await lab.call('GET /views/{id}/revs', id)) as unknown as {
    revisions: { by: string; line: string }[];
  };
  assert.equal(newest.revisions[0]?.by, 'owner');
  assert.match(newest.revisions[0]?.line ?? '', /^Brought back version \d+\.$/);
  await assert.rejects(lab.call('POST /views/{id}/bring-back', id, { rev: 1 }), codeIs('not_found'));
  const { rev: stands } = (await lab.get(id)).view;
  await assert.rejects(lab.call('POST /views/{id}/bring-back', id, { rev: stands }), codeIs('conflict'));
  // The card of the talk shows the same.
  const [card] = lab.rows('SELECT body FROM cards WHERE kind = ?', 'view');
  assert.equal((JSON.parse(String(card?.['body'])) as JsonObject)['rev'], stands);

  await x.clock.advance(91 * DAY);
  new KeptViews({
    clock: x.clock,
    rows: () => new ViewRows({ clock: x.clock, blobs: () => x.h.port('blobs') }),
  }).sweep((fn) => x.tx(fn));
  assert.deepEqual(lab.rows('SELECT rev FROM view_revs WHERE view_id = ?', id), [{ rev: stands }]);
});

test('view.versions: after the sweep only redraws of the current version are still valid bases', async (t) => {
  const lab = await started(t);
  const { x } = lab;
  const id = await lab.shows(spending());
  await lab.keep(id);
  await lab.call('POST /views/{id}/simpler', id);
  const rows = new ViewRows({ clock: x.clock, blobs: () => x.h.port('blobs') });
  const redraw = (): void =>
    x.tx((tx) => {
      const view = readView(tx, id);
      assert.ok(view);
      rows.redraw(tx, view, { ...view.whole, rev: view.rev + 1 }, view);
    });
  redraw();
  x.clock.set(91 * DAY);
  new KeptViews({ clock: x.clock, rows: () => rows }).sweep((fn) => x.tx(fn));
  redraw();
  assert.deepEqual(lab.rows('SELECT rev FROM view_revs WHERE view_id = ?', id), [{ rev: 4 }]);
  const stale = await lab.changes({ id, rev: 1, ops: [setTo(13)] });
  assert.equal(stale.isError, true);
  const faults = stale.facts['faults'] as JsonObject[];
  assert.deepEqual([faults[0]?.['code'], stale.facts['rev']], ['stale', 4]);
  const now = await lab.get(id);
  assert.deepEqual([now.view.rev, now.view.simple, valueOf(now)], [4, true, 11]);
  const changed = await lab.changes({ id, rev: 2, ops: [setTo(14)] });
  assert.deepEqual([changed.isError, changed.facts['rev'], valueOf(await lab.get(id))], [false, 5, 14]);
});

test('view.keep: the owner and bot can still change a kept view after its card goes', async (t) => {
  const lab = await started(t);
  const { x } = lab;
  const id = await lab.shows(spending());
  const { cardId } = await lab.keep(id, 'Money');
  x.tx((tx) => openOf(tx).db.prepare('DELETE FROM cards WHERE id = ?').run([cardId]));

  await lab.call('POST /views/{id}/simpler', id);
  assert.equal((await lab.get(id)).view.simple, true);
  await lab.call('POST /views/{id}/bring-back', id, { rev: 1 });
  assert.equal((await lab.get(id)).view.simple, undefined);
  const done = await lab.changes({ id: 'Money', rev: 3, ops: [setTo(20)] }, x.thread());
  assert.deepEqual([done.isError, done.facts['rev'], valueOf(await lab.get(id))], [false, 4, 20]);
  assert.deepEqual(
    x.events('view.changed').map((e) => e['rev']),
    [2, 3, 4],
  );
  assert.equal((await lab.get(id))['changed'], undefined, 'no card can take Undo');
  await lab.call('POST /views/{id}/bring-back', id, { rev: 3 });
  assert.equal(valueOf(await lab.get(id)), 11, 'Earlier versions still works');
  await lab.call('DELETE /views/{id}', id);
  await lab.call('POST /views/{id}/restore', id);
  assert.equal(valueOf(await lab.get(id)), 11);
  assert.deepEqual(lab.rows("SELECT id FROM cards WHERE kind = 'view'"), []);
});

test('view.simpler: the page becomes the form of the card without a model, a change keeps it so, and the whole comes back', async (t) => {
  const lab = await started(t);
  const id = await lab.shows(spending());
  await lab.keep(id);
  const asked = lab.x.asked.length;
  assert.deepEqual(await lab.call('POST /views/{id}/simpler', id), { rev: 2 });
  assert.equal(lab.x.asked.length, asked);
  const now = (await lab.get(id)).view;
  assert.deepEqual([now.simple, now.blocks.length], [true, 5], 'nothing of it is lost');
  await assert.rejects(lab.call('POST /views/{id}/simpler', id), codeIs('conflict'));
  await lab.changes({ id, rev: 2, ops: [setTo(13)] });
  assert.deepEqual([(await lab.get(id)).view.simple, valueOf(await lab.get(id))], [true, 13]);
  await lab.call('POST /views/{id}/bring-back', id, { rev: 1 });
  assert.equal((await lab.get(id)).view.simple, undefined);

  // A bot cannot say it, and one with no more than a card has nothing to hide.
  const { blocks } = spending() as { blocks: JsonObject[] };
  const small = await lab.shows({ ...spending(), blocks: blocks.slice(0, 2), simple: true });
  assert.equal((await lab.get(small)).view.simple, undefined);
  await assert.rejects(lab.call('POST /views/{id}/simpler', small), codeIs('conflict'));
});

test('view.keep: a bot finds a kept view by its name in every conversation of the space, and no other view', async (t) => {
  const lab = await started(t);
  const { x } = lab;
  const id = await lab.shows(spending());
  const loose = await lab.shows(spending('A walk'));
  const later = x.thread();
  const read = await lab.changes({ id }, later);
  assert.equal(read.isError, true, 'one that is not kept stays where it was made');
  await lab.keep(id, 'Money');
  assert.match(await lab.helps('kept', later), /Money[^\n]*revision 1/);
  assert.doesNotMatch(await lab.helps('kept', later), /A walk/);

  const back = await lab.changes({ id: 'money' }, later);
  assert.deepEqual([back.isError, back.facts['viewId'], back.facts['rev']], [false, id, 1]);
  const done = await lab.changes({ id: 'Money', rev: 1, ops: [setTo(20)] }, later);
  assert.deepEqual([done.isError, done.facts['rev']], [false, 2]);
  assert.equal(valueOf(await lab.get(id)), 20);
  const cards = lab.rows(
    "SELECT thread_id, json_extract(body, '$.rev') AS rev FROM cards ORDER BY created_at, id",
  );
  assert.deepEqual(cards[0], { thread_id: lab.thread, rev: 2 }, 'the card stays where it was');
  assert.equal(cards.length, 2);
  assert.equal((await lab.changes({ id: loose, rev: 1, ops: [setTo(1)] }, later)).isError, true);

  // What one device alone sees is read nowhere else, and nothing is carried out of there.
  const secret = x.thread();
  x.tx((tx) => tx.prepare("UPDATE threads SET private_to = 'dev_1' WHERE id = ?").run([secret]));
  assert.equal((await lab.changes({ id: 'Money' }, secret)).isError, false);
  const out = await lab.changes({ id: 'Money', rev: 2, ops: [setTo(1)] }, secret);
  assert.deepEqual([out.isError, valueOf(await lab.get(id))], [true, 20]);
  x.tx((tx) => tx.prepare("UPDATE threads SET private_to = 'dev_1' WHERE id = ?").run([lab.thread]));
  assert.equal((await lab.changes({ id: 'Money' }, later)).isError, true);
  assert.doesNotMatch(await lab.helps('kept', x.thread()), /Money/);

  // Nor does it cross a space.
  x.tx((tx) => {
    tx.prepare('UPDATE threads SET private_to = NULL WHERE id = ?').run([lab.thread]);
    tx.prepare("UPDATE views SET space = 'personal' WHERE id = ?").run([id]);
  });
  assert.equal((await lab.changes({ id }, later)).isError, true);
});

test('view.keep: what a view read outside comes along with it into another conversation', async (t) => {
  const lab = await started(t);
  const { x } = lab;
  const id = await lab.shows(spending());
  await lab.keep(id, 'Money');
  const outside = JSON.stringify({ spaces: ['work'], private: false, untrusted: true, privateSources: [] });
  x.tx((tx) =>
    tx.prepare("UPDATE views SET labels = ?, origin = 'untrusted' WHERE id = ?").run([outside, id]),
  );
  const later = x.thread();
  await lab.changes({ id: 'Money' }, later);
  assert.equal(x.labels.read(later).labels.untrusted, true);
});

test('view.learn: what is kept becomes an example of the bot with its wish, at most six, and counts against its form when it is not liked', async (t) => {
  const lab = await started(t);
  const { x } = lab;
  const learnt = (): Record<string, unknown>[] =>
    lab.rows('SELECT wish, worth FROM view_examples ORDER BY created_at, view_id');
  const id = await lab.shows(spending(), 'Show me what the bakery cost');
  await lab.keep(id);
  assert.deepEqual(learnt(), [{ wish: 'Show me what the bakery cost', worth: 1 }]);
  assert.match(await lab.helps('what does the bakery cost'), /For [\\"]+Show me what the bakery cost/);
  assert.doesNotMatch(await lab.helps('heat pumps', x.thread()), /bakery cost/);

  await lab.changes({ id, rev: 1, ops: [setTo(12)] });
  await lab.call('POST /views/{id}/bring-back', id, { rev: 1 });
  assert.equal(learnt()[0]?.['worth'], 2);
  await lab.call('POST /views/{id}/simpler', id);
  assert.equal(learnt()[0]?.['worth'], 1);
  // Removed inside a minute: that form was not wanted.
  await lab.call('DELETE /views/{id}', id);
  assert.deepEqual(learnt(), []);

  for (let n = 1; n <= 7; n++) {
    await x.clock.advance(1_000);
    await lab.keep(await lab.shows(spending(`Month ${n}`), `Wish ${n}`));
  }
  assert.deepEqual(
    learnt().map((r) => r['wish']),
    [2, 3, 4, 5, 6, 7].map((n) => `Wish ${n}`),
  );

  // Text from outside is no example, however much it is liked.
  const outside = await lab.shows(spending(), 'Read that page');
  x.tx((tx) => tx.prepare("UPDATE views SET origin = 'untrusted' WHERE id = ?").run([outside]));
  await lab.keep(outside);
  assert.equal(
    learnt().some((r) => r['wish'] === 'Read that page'),
    false,
  );
});
