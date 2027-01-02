import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DocumentIndex } from '../../src/memory/indexer.ts';
import { putTombstone } from '../../src/memory/tombstones.ts';
import { idMaker } from '../../src/ids.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const SHEET = {
  id: 'file_budget',
  space: 'work',
  labels: { ...NO_LABELS, spaces: ['work'], untrusted: true },
};
const row = (n: number, text: string) => ({ locator: `sheet1!A${n}`, title: `Row ${n}`, text });

/** What a chat finds by itself. */
async function find(x: MemoryTest, threadId: string, text: string, kinds?: ['document']) {
  const id = x.store.readTx((r) =>
    String(r.prepare('SELECT id FROM runs WHERE thread_id = ?').get([threadId])?.['id']),
  );
  const ctx = x.port('spaceContext').of(id);
  const about = { ctx, text, limit: 10, maxTokens: 4_000, ...(kinds === undefined ? {} : { kinds }) };
  return x.port('retriever').search({ ...about, purpose: 'tool' });
}

test('indexer.seam: what another part hands over is found on request, with its labels, and only where it belongs', async (t) => {
  const x = await memoryStart(t);
  const [here, other, home] = [x.chat(), x.chat(), x.chat({ space: 'personal' })];
  for (const thread of [here, other, home]) await x.tell(thread, 'Plan my day.');
  const index = x.port('indexer');
  const put = (source: Parameters<typeof index.begin>[0], ...texts: string[]): string => {
    const version = index.begin({ ...source, at: x.clock.now() });
    index.add(
      version,
      texts.map((text, n) => row(n + 1, text)),
    );
    return version;
  };
  const sheet = { ...SHEET, at: 0 };
  index.commit(put(sheet, 'The quokkatown budget is 4000', 'Tents cost 300'), { coverage: 'full' });

  const [hit, ...more] = await find(x, here, 'quokkatown budget', ['document']);
  assert.deepEqual(
    [hit?.ref, hit?.kind, hit?.value, more.length],
    [...['file_budget#sheet1!A1', 'document', 'The quokkatown budget is 4000', 0]],
  );
  assert.deepEqual([hit?.labels.untrusted, hit?.labels.private, hit?.origin], [true, true, 'untrusted']);
  assert.deepEqual(await find(x, home, 'quokkatown budget', ['document']), []);
  // Never by itself.
  await x.tell(here, 'What is the quokkatown budget?');
  assert.ok(!x.recalled().includes('4000'));

  // A new version is not seen before it is whole, and then the old one is gone.
  const next = put(sheet, 'The quokkatown budget is 5000');
  assert.match((await find(x, here, 'quokkatown budget', ['document']))[0]?.value ?? '', /4000/);
  index.commit(next, { coverage: 'partial' });
  const now = await find(x, here, 'quokkatown budget tents', ['document']);
  assert.deepEqual(
    now.map((i) => [i.value, i.partial]),
    [['The quokkatown budget is 5000', true]],
  );

  // Of a private chat: there and nowhere else.
  index.commit(put({ ...sheet, id: 'file_own', thread: here }, 'The numbat ledger'), { coverage: 'full' });
  assert.equal((await find(x, here, 'numbat ledger', ['document'])).length, 1);
  assert.deepEqual(await find(x, other, 'numbat ledger', ['document']), []);

  // Dropped while a version is being read: nothing of it comes back.
  const late = put(sheet, 'The quokkatown budget is 6000');
  x.tx((tx) => index.drop(tx, 'file_budget'));
  index.add(late, [row(9, 'quokkatown again')]);
  index.commit(late, { coverage: 'full' });
  assert.deepEqual(await find(x, here, 'quokkatown', ['document']), []);
  assert.equal(x.count("SELECT count(*) AS n FROM chunks WHERE path GLOB 'file_budget#*'"), 0);
});

test('indexer.caps: entry 501, one that is too long and the oldest source are left out', async (t) => {
  const x = await memoryStart(t);
  const index = x.port('indexer');
  const texts = Array.from({ length: 501 }, (_, n) => row(n, `number ${n}`));
  const version = index.begin({ ...SHEET, at: 1 });
  for (let i = 0; i < 501; i += 100) index.add(version, texts.slice(i, i + 100));
  assert.throws(() => index.add(version, texts), { code: 'invalid_argument' });
  index.commit(version, { coverage: 'full' });
  const count = (where: string): number => x.count(`SELECT count(*) AS n FROM chunks WHERE ${where}`);
  assert.equal(count("kind = 'document'"), 500);
  assert.equal(count("kind = 'document' AND partial = 1"), 500);

  const long = index.begin({ ...SHEET, id: 'file_long', at: 2 });
  index.add(long, [row(1, 'x'.repeat(2_001)), row(2, 'short')]);
  index.commit(long, { coverage: 'full' });
  assert.equal(count("path GLOB 'file_long#*' AND partial = 1"), 1);

  // A stop in the middle of a version leaves nothing after the next start.
  index.add(index.begin({ ...SHEET, id: 'file_half', at: 3 }), [row(1, 'half')]);
  assert.equal(count("kind = 'pending'"), 1);
  await x.crash();
  assert.equal(count("kind = 'pending'"), 0);

  const small = new DocumentIndex({
    ...{ clock: x.clock, store: () => x.store, redactor: () => x.port('redactor'), newId: idMaker(x.clock) },
    most: 2,
  });
  const third = small.begin({ ...SHEET, id: 'file_new', at: 4 });
  small.add(third, [row(1, 'one'), row(2, 'two')]);
  small.commit(third, { coverage: 'full' });
  assert.equal(count("kind = 'document'"), 2);
  assert.equal(count("path GLOB 'file_new#*'"), 2);
  // Whose entries went is to be read again, unless it was purged.
  assert.deepEqual([small.has('file_new'), small.has(SHEET.id), small.has('file')], [true, false, false]);
  x.tx((tx) => {
    const match = { refs: [SHEET.id], keyDigests: [], valueDigests: [] };
    putTombstone(tx, { id: x.e.newId('tmb'), kind: 'item', match, reason: '', mode: 'purge', at: 5 });
  });
  assert.equal(small.has(SHEET.id), true);
});
