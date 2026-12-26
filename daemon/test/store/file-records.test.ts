import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels, Origin } from '@xinu/proto';
import { forgetFiles, knownFile, noteFiles } from '../../src/store/file-records.ts';
import type { SqlDriver } from '../../src/store/index.ts';
import { NO_LABELS, type TempStore, codeIs, tempStore } from '../support/temp-store.ts';

const FILE = 'a'.repeat(64);
const note = (
  s: TempStore,
  holder: string,
  threadId: string,
  origin: Origin = 'agent',
  labels: Partial<Labels> = {},
  files = [FILE],
): void =>
  s.store.tx((tx) => noteFiles(tx, { holder, threadId, files, origin, labels: { ...NO_LABELS, ...labels } }));
const known = (s: TempStore, threadId: string, sha = FILE) =>
  s.store.readTx((r) => knownFile(r, sha, threadId));

test('file_records.union: of several who have it in one space the least trusted counts, and all their labels', (t) => {
  const s = tempStore(t);
  const [one, two] = [s.thread(), s.thread()];
  note(s, 'a', one, 'owner', { private: true, privateSources: ['mail:box'] });
  assert.equal(known(s, two)?.origin, 'owner');
  note(s, 'b', two, 'untrusted', { untrusted: true, spaces: ['work'] });
  const both = { spaces: ['work'], private: true, untrusted: true, privateSources: ['mail:box'] };
  for (const thread of [one, two]) assert.deepEqual(known(s, thread), { origin: 'untrusted', labels: both });
  // A row that names another space brings nothing of it here.
  note(s, 'b', two, 'untrusted', { untrusted: true, spaces: ['personal'] });
  assert.deepEqual(known(s, one)?.labels, { ...NO_LABELS, private: true, privateSources: ['mail:box'] });
});

test('file_records.holder: what is written for a holder takes the place of what it had, and goes with it', (t) => {
  const s = tempStore(t);
  const thread = s.thread();
  const other = 'b'.repeat(64);
  note(s, 'a', thread, 'agent', {}, [FILE, other, FILE]);
  note(s, 'a', thread, 'agent', {}, [other]);
  assert.equal(known(s, thread), null);
  assert.equal(known(s, thread, other)?.origin, 'agent');
  s.store.tx((tx) => {
    forgetFiles(tx, 'a');
  });
  assert.equal(known(s, thread, other), null);
});

test('file_records.erased: bytes that were erased are not known again when another space brings them', (t) => {
  const s = tempStore(t);
  const [thread, elsewhere] = [s.thread(), s.thread({ space: 'personal' })];
  const about = { mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS } as const;
  const put = (): string => s.store.tx((tx) => s.blobs.putIn(tx, Buffer.from('a letter'), about)).sha256;
  const sha = put();
  note(s, 'a', thread, 'agent', {}, [sha]);
  s.store.tx((tx) => {
    s.blobs.erase(tx, (name) => name === sha);
  });
  put();
  note(s, 'b', elsewhere, 'agent', {}, [sha]);
  assert.deepEqual([known(s, thread, sha), known(s, elsewhere, sha)?.origin], [null, 'agent']);
});

test('store.file_records: only the store writes them', (t) => {
  const s = tempStore(t);
  const write = (sql: string): void => s.store.tx((tx) => void tx.prepare(sql).run());
  for (const sql of [
    'DELETE FROM file_records',
    'UPDATE file_records SET origin = origin',
    'CREATE TEMP TRIGGER file_records_of_mine AFTER DELETE ON steps BEGIN DELETE FROM file_records; END',
  ])
    assert.throws(() => {
      write(sql);
    }, codeIs('invalid_argument'));
  // Whoever takes a step away takes what it kept with it.
  write("DELETE FROM steps WHERE id = 'none'");
  write("UPDATE sessions SET observation_blob = 'purged:x' WHERE id = 'none'");
});

test('file_records.look: no table is read from end to end', (t) => {
  const s = tempStore(t);
  const asked: string[] = [];
  s.store.readTx((r) => {
    const seen: Pick<SqlDriver, 'prepare'> = {
      prepare(sql) {
        asked.push(sql);
        return r.prepare(sql);
      },
    };
    assert.equal(knownFile(seen, FILE, 'thr_x'), null);
  });
  assert.equal(asked.length, 1);
  const plan = s.raw((db) => asked.flatMap((sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all()));
  assert.deepEqual(
    plan.map((step) => String(step['detail'])).filter((detail) => detail.startsWith('SCAN')),
    [],
  );
});
