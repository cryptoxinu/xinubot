import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { validateEventFrame } from '@xinu/proto/validators';
import { SWEEP_AGE_MS } from '../../src/store/blobs.ts';
import type { CardContent } from '../../src/store/index.ts';
import { NO_LABELS, type TempStore, codeIs, tempStore } from '../support/temp-store.ts';

const upload = async (s: TempStore, words: string, labels = NO_LABELS): Promise<string> =>
  (
    await s.blobs.put([Buffer.from(words)] as never, {
      ...{ mediaType: 'text/plain', origin: 'agent', labels, maxBytes: 100 },
    })
  ).sha256;
const put = (s: TempStore, threadId: string, content: CardContent, labels = NO_LABELS): string =>
  s.store.tx((tx) => tx.putCard({ threadId, createdBy: 'bot', labels, ...content }));
const row = (s: TempStore, id: string): Record<string, unknown> =>
  s.store.readTx((r) => ({ ...r.prepare('SELECT * FROM cards WHERE id = ?').get([id]) }));
const refs = (s: TempStore, sha256: string): unknown =>
  s.store.readTx((r) => r.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([sha256])?.['refs']);

test('cards.file: the card holds its file, and a new body moves the hold', async (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const one = await upload(s, 'one');
  const two = await upload(s, 'two');
  const id = put(s, threadId, { kind: 'file', body: { blob: one, name: 'one.txt' } });
  assert.deepEqual([refs(s, one), refs(s, two)], [1, 0]);
  s.store.tx((tx) => tx.updateCard(id, { state: 'expired' }));
  s.store.tx((tx) => tx.updateCard(id, { body: { blob: one, name: 'renamed.txt' } }));
  assert.deepEqual([refs(s, one), refs(s, two)], [1, 0]);
  s.store.tx((tx) => tx.updateCard(id, { body: { blob: two, name: 'two.txt' } }));
  assert.deepEqual([refs(s, one), refs(s, two)], [0, 1]);
  await s.clock.advance(SWEEP_AGE_MS + 1);
  assert.equal(await s.blobs.sweep(SWEEP_AGE_MS), 1);
  assert.equal(Buffer.concat(await Array.fromAsync(s.blobs.open(two))).toString(), 'two');

  const before = s.store.head();
  const gone = { blob: 'a'.repeat(64), name: 'gone.txt' };
  assert.throws(() => put(s, threadId, { kind: 'file', body: gone }), codeIs('not_found'));
  assert.throws(() => s.store.tx((tx) => tx.updateCard(id, { body: gone })), codeIs('not_found'));
  assert.deepEqual([s.store.head(), refs(s, two)], [before, 1]);
});

test('cards.labels: an update adds labels and never takes one away', (t) => {
  const s = tempStore(t);
  const labels: Labels = { spaces: ['work'], private: true, untrusted: true, privateSources: ['mail'] };
  const id = put(
    s,
    s.thread(),
    { kind: 'question', body: { prompt: 'Which?', allowFreeText: true } },
    labels,
  );
  const now = (): unknown => JSON.parse(String(row(s, id)['labels']));
  s.store.tx((tx) => tx.updateCard(id, { labels: NO_LABELS }));
  assert.deepEqual(now(), labels);
  const more = { ...NO_LABELS, spaces: ['home'], privateSources: ['files'] };
  s.store.tx((tx) =>
    tx.updateCard(id, { labels: more, body: { prompt: 'Which one?', allowFreeText: true } }),
  );
  assert.deepEqual(now(), { ...labels, spaces: ['home', 'work'], privateSources: ['files', 'mail'] });
});

test('cards.labels: a file brings its labels onto the card, when it is made and when the file changes', async (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const mail: Labels = { spaces: ['work'], private: true, untrusted: true, privateSources: ['mail'] };
  const one = await upload(s, 'one', mail);
  const two = await upload(s, 'two', { ...NO_LABELS, spaces: ['home'], privateSources: ['files'] });
  const now = (id: string): unknown => JSON.parse(String(row(s, id)['labels']));

  const own = { ...NO_LABELS, spaces: ['travel'] };
  const made = put(s, threadId, { kind: 'file', body: { blob: one, name: 'one.txt' } }, own);
  assert.deepEqual(now(made), { ...mail, spaces: ['travel', 'work'] });
  // Without a word about labels from the caller.
  s.store.tx((tx) => tx.updateCard(made, { body: { blob: two, name: 'two.txt' } }));
  const all = { ...mail, spaces: ['home', 'travel', 'work'], privateSources: ['files', 'mail'] };
  assert.deepEqual(now(made), all);
  s.store.tx((tx) => tx.updateCard(made, { state: 'expired' }));
  assert.deepEqual(now(made), all);
});

test('cards.body: a body that does not belong to the kind is refused and changes nothing', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const id = put(s, threadId, { kind: 'question', body: { prompt: 'Which?', allowFreeText: true } });
  const before = [row(s, id), s.store.head()];
  assert.throws(
    () => s.store.tx((tx) => tx.updateCard(id, { body: { markdown: 'words' } })),
    codeIs('invalid_argument'),
  );
  assert.throws(
    () => put(s, threadId, { kind: 'question', body: { markdown: 'words' } } as never),
    codeIs('invalid_argument'),
  );
  assert.deepEqual([row(s, id), s.store.head()], before);
  s.store.tx((tx) => tx.updateCard(id, { body: { prompt: 'Which one?', allowFreeText: false } }));
  const frames = s.store.readEvents({ after: 0, limit: 10 }).filter((e) => e.type.startsWith('card.'));
  assert.equal(frames.length, 2);
  for (const e of frames) assert.ok(validateEventFrame(e), JSON.stringify(validateEventFrame.faults));
});
