import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Tx } from '../../src/store/index.ts';
import { correctLine } from '../../src/wiki/correct.ts';
import { publish } from '../../src/wiki/publish.ts';
import { wikiPlace } from '../../src/wiki/purge.ts';
import { digester, linesOf, link, putSource, readPage } from '../../src/wiki/rows.ts';
import { insertPage } from '../../src/wiki/start.ts';
import { memoryStart, type MemoryTest } from '../support/memory-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';

interface Wiki extends MemoryTest {
  page: string;
  mail(name: string): string;
  /** The page is written from these: a line for each, which says its name. */
  write(...sources: string[]): void;
  /** The owner writes the line that says `was` anew. */
  correct(was: string, text: string): void;
  texts(): string[];
  states(): Record<string, string>;
}
async function wiki(t: TestContext): Promise<Wiki> {
  const x = await memoryStart(t, {
    extend(h) {
      h.extend('purger', (p) => {
        p.place(
          wikiPlace({
            store: () => h.store,
            newId: (k) => lab.x?.e.newId(k) ?? '',
            now: () => h.clock.now(),
            blobs: () => h.port('blobs'),
          }),
        );
      });
    },
  });
  const now = x.clock.now();
  const page = x.tx((t) =>
    insertPage({ newId: (k) => x.e.newId(k), now: () => now }, t, 'work', {
      ...{ kind: 'project', title: 'Harbour', aliases: [], state: 'live' },
    }),
  );
  const names = new Map<string, string>();
  const y: Wiki = Object.assign(x, {
    page,
    mail(name: string): string {
      const id = x.tx((t) => {
        const made = putSource(
          t,
          'work',
          {
            ...{ kind: 'mail' as const, account: null, item: `mail:${name}`, ref: { item: name }, at: now },
            ...{ byOwner: false, labels: { ...NO_LABELS, spaces: ['work'], private: true } },
          },
          { newId: (k) => x.e.newId(k), now },
        );
        assert.ok(made);
        link(t, page, made, now);
        return made;
      });
      names.set(id, name);
      return id;
    },
    write(...sources: string[]): void {
      const done = x.tx((t) => {
        const change = {
          ...{ space: 'work', pageId: page, baseRev: readPage(t, 'work', page)?.rev ?? 0 },
          add: sources.map((s) => ({
            ...{ section: 'history', text: names.get(s) ?? '', sources: [s], drops: [] },
          })),
          read: sources.map((source) => ({ source })),
        };
        return publish(t, change, { newId: (k) => x.e.newId(k), now });
      });
      assert.equal(done, 'published');
    },
    correct(was: string, text: string): void {
      x.tx((t) => {
        const line = linesOf(t, page).find((l) => l.text === was)?.id ?? assert.fail(`no line ${was}`);
        const rev = readPage(t, 'work', page)?.rev ?? 0;
        const parts = { newId: (k: 'wkl') => x.e.newId(k), now, redactor: x.port('redactor') };
        correctLine(t, { space: 'work', pageId: page, line, rev, text }, parts);
      });
    },
    texts: () => x.store.readTx((r) => linesOf(r, page).map((l) => l.text)),
    states: () =>
      Object.fromEntries(
        x.store
          .readTx((r) => r.prepare('SELECT source_id AS id, state FROM wiki_links').all())
          .map((l) => [names.get(String(l['id'])) ?? '', String(l['state'])]),
      ),
  });
  lab.x = y;
  return y;
}
const lab: { x: MemoryTest | null } = { x: null };
const forget = async (x: Wiki, ref: string): Promise<string> => {
  const { tombstoneId } = await x.port('memoryService').forget([ref], '');
  await x.wait(1);
  return tombstoneId;
};

test('forget.lines: a forgotten source hides every line since, the others write anew, and the undo brings back what was there', async (t) => {
  const x = await wiki(t);
  const [first, second, third] = [x.mail('one'), x.mail('two'), x.mail('three')];
  x.write(first);
  x.write(second);
  x.write(third);

  // The second one was in sight when "three" was written, so that goes with it. "one" is older than both.
  const tombstone = await forget(x, second);
  assert.deepEqual(x.texts(), ['one']);
  assert.deepEqual(x.states(), { one: 'waiting', two: 'done', three: 'waiting' });
  x.write(third);
  assert.deepEqual(x.texts(), ['one', 'three']);

  await x.port('memoryService').unforget(tombstone);
  assert.deepEqual(x.texts(), ['one', 'two', 'three']);
  assert.equal(x.count("SELECT count(*) FROM wiki_sources WHERE state = 'blocked'"), 0);
});

test('forget.line: one line goes alone, and comes back with the undo', async (t) => {
  const x = await wiki(t);
  const one = x.mail('one');
  x.write(one, x.mail('two'));
  const line = x.store.readTx((r) => linesOf(r, x.page).find((l) => l.text === 'one')?.id ?? '');
  const tombstone = await forget(x, line);
  assert.deepEqual(x.texts(), ['two']);
  await x.port('memoryService').unforget(tombstone);
  assert.deepEqual(x.texts(), ['one', 'two']);
});

test('forget.page: a forgotten page is nowhere, nothing is written on it, and the undo opens it', async (t) => {
  const x = await wiki(t);
  const one = x.mail('one');
  x.write(one);
  const tombstone = await forget(x, x.page);
  assert.equal(x.store.readTx((r) => readPage(r, 'work', x.page))?.state, 'closed');
  await x.port('memoryService').unforget(tombstone);
  assert.equal(x.store.readTx((r) => readPage(r, 'work', x.page))?.state, 'live');
  assert.deepEqual(x.texts(), ['one']);
});

test('purge.sources: a purged source leaves no line that a model wrote with it in sight, and never comes in again', async (t) => {
  const x = await wiki(t);
  const [first, second] = [x.mail('one'), x.mail('two')];
  x.write(first);
  x.write(second);
  const purger = x.port('purger');
  const gathered = await purger.gather([second]);
  await purger.written(x.tx((t) => purger.begin(t, gathered, false)));
  await purger.idle();

  assert.equal(x.count('SELECT count(*) FROM wiki_lines'), 0);
  assert.deepEqual(x.states(), { one: 'waiting' });
  const row = x.store.readTx((r) => r.prepare('SELECT * FROM wiki_sources WHERE id = ?').get([second]));
  assert.deepEqual([row?.['state'], row?.['ref'], row?.['text']], ['blocked', null, null]);
  const again = (t: Tx): string | null =>
    putSource(
      t,
      'work',
      { kind: 'mail', item: 'mail:two', ref: {}, at: 0, byOwner: false, labels: NO_LABELS },
      { newId: (k) => x.e.newId(k), now: 0 },
    );
  assert.equal(x.tx(again), null);
  // In an older copy the same mail can stand under another id: the ledger has its digest.
  const digest = x.store.readTx((r) => digester(r)('mail:two'));
  const copies = x.store.readTx((r) =>
    r
      .prepare('SELECT id FROM tombstones')
      .all()
      .map((y) => String(y['id'])),
  );
  const place = wikiPlace({
    store: () => x.store,
    newId: (k) => x.e.newId(k),
    now: () => 0,
    blobs: () => x.port('blobs'),
  });
  assert.deepEqual(
    x.store.readTx((r) => place.barred?.(r, copies.at(-1) ?? '')),
    [`wiki:work:${digest}`],
  );
});

test('forget.own_line: what the owner wrote stays when its source is forgotten, and when that is deleted for good', async (t) => {
  const x = await wiki(t);
  const [first, second] = [x.mail('one'), x.mail('two')];
  x.write(first);
  x.write(second);
  x.correct('two', 'Two, as I say it.');
  await forget(x, second);
  assert.deepEqual(x.texts(), ['one', 'Two, as I say it.']);

  const purger = x.port('purger');
  const gathered = await purger.gather([second]);
  await purger.written(x.tx((t) => purger.begin(t, gathered, false)));
  await purger.idle();
  assert.deepEqual(x.texts(), ['Two, as I say it.']);
  // The night writes the rest anew beside it. Its own name alone takes it away.
  x.write(first);
  assert.deepEqual(x.texts().toSorted(), ['Two, as I say it.', 'one']);
  const own = x.store.readTx((r) => linesOf(r, x.page).find((l) => l.byOwner)?.id ?? '');
  await forget(x, own);
  assert.deepEqual(x.texts(), ['one']);
});

test('publish.once: a page that has changed since it was read, or a source that was forgotten meanwhile, takes nothing', async (t) => {
  const x = await wiki(t);
  const one = x.mail('one');
  const change = {
    ...{ space: 'work', pageId: x.page, baseRev: 1 },
    add: [{ section: 'history', text: 'one', sources: [one], drops: [] }],
    read: [{ source: one }],
  };
  const parts = { newId: (k: 'wkl') => x.e.newId(k), now: 0 };
  assert.equal(
    x.tx((t) => publish(t, change, parts)),
    'published',
  );
  assert.equal(
    x.tx((t) => publish(t, change, parts)),
    'stale',
  );
  assert.deepEqual(x.texts(), ['one']);
  await forget(x, one);
  const baseRev = x.store.readTx((r) => readPage(r, 'work', x.page))?.rev ?? 0;
  assert.equal(
    x.tx((t) => publish(t, { ...change, baseRev }, parts)),
    'stale',
  );
});
