import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { SWEEP_AGE_MS } from '../../src/store/blobs.ts';
import { NO_LABELS, type TempStore, codeIs, tempStore } from '../support/temp-store.ts';

const ABOUT = { mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS, maxBytes: 1000 } as const;
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
async function* chunks(...parts: string[]): AsyncGenerator<Uint8Array> {
  for (const p of parts) yield Promise.resolve(Buffer.from(p));
}
const row = (s: TempStore, name: string) =>
  s.store.readTx((r) => r.prepare('SELECT * FROM blobs WHERE sha256 = ?').get([name]));

test('blobs.lifecycle: the same bytes are kept once, and what came with them again is not joined', async (t) => {
  const s = tempStore(t);
  const labels = (space: string, isPrivate: boolean): Labels => ({
    ...NO_LABELS,
    spaces: [space],
    private: isPrivate,
  });
  const first = await s.blobs.put(chunks('one ', 'two'), { ...ABOUT, labels: labels('work', false) });
  assert.deepEqual(first, { sha256: sha('one two'), size: 7 });
  assert.deepEqual(
    await s.blobs.put(chunks('one two'), { ...ABOUT, labels: labels('personal', true) }),
    first,
  );
  s.store.tx((tx) => s.blobs.putIn(tx, Buffer.from('one two'), ABOUT));
  assert.deepEqual(readdirSync(s.dir.blobs), [first.sha256]);
  assert.equal(statSync(join(s.dir.blobs, first.sha256)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(String(row(s, first.sha256)?.['labels'])), labels('work', false));
  assert.equal(Buffer.concat(await Array.fromAsync(s.blobs.open(first.sha256))).toString(), 'one two');
});

test('blobs.lifecycle: one that is too large, breaks off or has no origin leaves nothing', async (t) => {
  const s = tempStore(t);
  await assert.rejects(
    s.blobs.put(chunks('12345', '67890'), { ...ABOUT, maxBytes: 9 }),
    codeIs('invalid_argument'),
  );
  const broken = async function* () {
    yield Buffer.from('half');
    await Promise.reject(new Error('cut off'));
  };
  await assert.rejects(s.blobs.put(broken(), ABOUT), /cut off/);
  const without = { ...ABOUT, origin: undefined } as never;
  await assert.rejects(s.blobs.put(chunks('a'), without), codeIs('invalid_argument'));
  assert.throws(
    () => s.store.tx((tx) => s.blobs.putIn(tx, Buffer.from('a'), without)),
    codeIs('invalid_argument'),
  );
  assert.deepEqual(readdirSync(s.dir.blobs), []);
});

test('blobs.lifecycle: a damaged, missing or badly named file gives no byte', async (t) => {
  const s = tempStore(t);
  const { sha256 } = await s.blobs.put(chunks('content'), ABOUT);
  writeFileSync(join(s.dir.blobs, sha256), 'cOntent');
  const got: Uint8Array[] = [];
  const read = async (name: string): Promise<void> => {
    for await (const part of s.blobs.open(name)) got.push(part);
  };
  await assert.rejects(read(sha256), codeIs('tool_failed'));
  await assert.rejects(read(sha('never stored')), codeIs('not_found'));
  await assert.rejects(read('../xinu.db'), codeIs('invalid_argument'));
  assert.equal(got.length, 0);
});

test('blobs.lifecycle: a start clears what a crash left, and the sweep takes what is old and unused', async (t) => {
  const s = tempStore(t);
  const file = (name: string): string => join(s.dir.blobs, name);
  const used = await s.blobs.put(chunks('used'), ABOUT);
  const old = await s.blobs.put(chunks('old'), ABOUT);
  s.store.tx((tx) => s.blobs.addRef(tx, used.sha256));
  writeFileSync(file(`.up-${randomUUID()}`), 'half an upload');
  writeFileSync(file(`.in-${sha('no row')}-${randomUUID()}`), 'no row');
  assert.deepEqual(s.blobs.recover(), { kept: 0, removed: 2 });

  const orphan = sha('orphan');
  const fresh = sha('fresh orphan');
  for (const name of [orphan, fresh]) writeFileSync(file(name), 'x');
  const day = SWEEP_AGE_MS / 1000;
  const now = s.clock.now() / 1000;
  utimesSync(file(orphan), now, now);
  await s.clock.advance(SWEEP_AGE_MS + 1);
  utimesSync(file(fresh), now + day, now + day);
  const young = await s.blobs.put(chunks('young'), ABOUT);
  assert.equal(await s.blobs.sweep(SWEEP_AGE_MS), 2);
  assert.deepEqual(readdirSync(s.dir.blobs).sort(), [used.sha256, young.sha256, fresh].sort());
  assert.equal(row(s, old.sha256), undefined);
  s.store.tx((tx) => s.blobs.dropRef(tx, used.sha256));
  assert.throws(() => s.store.tx((tx) => s.blobs.dropRef(tx, used.sha256)), codeIs('conflict'));
  assert.throws(() => s.store.tx((tx) => s.blobs.addRef(tx, old.sha256)), codeIs('not_found'));
});

test('blob.put_in: a file that could not get its name after the commit gets it on the next use', async (t) => {
  const s = tempStore(t);
  const about = { mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS } as const;
  const read = async (name: string): Promise<string> =>
    Buffer.concat(await Array.fromAsync(s.blobs.open(name))).toString();
  /** Commits a file while the folder takes no change. */
  const held = (words: string): string => {
    const name = s.store.tx((tx) => {
      const { sha256 } = s.blobs.putIn(tx, Buffer.from(words), about);
      chmodSync(s.dir.blobs, 0o500);
      return sha256;
    });
    assert.ok(s.lines.some((l) => l.includes('store.after_commit')));
    return name;
  };

  const one = held('one');
  s.store.tx((tx) => s.blobs.addRef(tx, one));
  try {
    await assert.rejects(read(one), codeIs('tool_failed'));
  } finally {
    chmodSync(s.dir.blobs, 0o700);
  }
  assert.equal(await read(one), 'one');
  assert.deepEqual(readdirSync(s.dir.blobs), [one]);

  // The same bytes again, and a sweep, are such a use too.
  const two = held('two');
  chmodSync(s.dir.blobs, 0o700);
  s.store.tx((tx) => s.blobs.putIn(tx, Buffer.from('two'), about));
  assert.deepEqual(readdirSync(s.dir.blobs).sort(), [one, two].sort());
  const three = held('three');
  chmodSync(s.dir.blobs, 0o700);
  await s.blobs.sweep(SWEEP_AGE_MS);
  assert.deepEqual(readdirSync(s.dir.blobs).sort(), [one, two, three].sort());

  // One that nobody took goes with its row, whatever its name is.
  held('four');
  await s.clock.advance(SWEEP_AGE_MS + 1);
  chmodSync(s.dir.blobs, 0o700);
  await s.blobs.sweep(SWEEP_AGE_MS);
  assert.deepEqual(readdirSync(s.dir.blobs), [one]);
});

test('blob.put_in: the same bytes twice in one transaction leave one file, also when naming it failed at first', async (t) => {
  for (const next of ['open', 'sweep'] as const) {
    const s = tempStore(t);
    const about = { mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS } as const;
    const name = s.store.tx((tx) => {
      const { sha256 } = s.blobs.putIn(tx, Buffer.from('twice'), about);
      s.blobs.putIn(tx, Buffer.from('twice'), about);
      s.blobs.addRef(tx, sha256);
      chmodSync(s.dir.blobs, 0o500);
      return sha256;
    });
    chmodSync(s.dir.blobs, 0o700);
    if (next === 'open') {
      assert.equal(Buffer.concat(await Array.fromAsync(s.blobs.open(name))).toString(), 'twice');
    } else await s.blobs.sweep(SWEEP_AGE_MS);
    assert.deepEqual(readdirSync(s.dir.blobs), [name], next);
  }
});

test('blobs.erase: a purge takes the rows and the files, whoever holds them, and a file without a row', async (t) => {
  const s = tempStore(t);
  const [goes, stays] = [
    await s.blobs.put(chunks('goes'), ABOUT),
    await s.blobs.put(chunks('stays'), ABOUT),
  ].map((b) => b.sha256);
  s.store.tx((tx) => s.blobs.addRef(tx, goes ?? ''));
  assert.throws(() =>
    s.store.tx((tx) => {
      s.blobs.erase(tx, (name) => name === goes);
      throw new Error('stopped');
    }),
  );
  assert.equal(readdirSync(s.dir.blobs).length, 2, 'nothing goes before the commit');
  s.store.tx((tx) => s.blobs.erase(tx, (name) => name === goes));
  writeFileSync(join(s.dir.blobs, sha('orphan')), 'orphan', { mode: 0o600 });
  assert.equal(s.blobs.dropOrphans(), 1);
  assert.deepEqual(readdirSync(s.dir.blobs), [stays]);
  assert.equal(row(s, goes ?? ''), undefined);
  await assert.rejects(Array.fromAsync(s.blobs.open('purged:tmb_1')), codeIs('not_found'));
});

test('blobs.lifecycle: a file whose last reference goes stays for one more day, however old it is (OA-7)', async (t) => {
  const s = tempStore(t);
  const { sha256 } = await s.blobs.put(chunks('used for long'), ABOUT);
  s.store.tx((tx) => {
    s.blobs.addRef(tx, sha256);
    s.blobs.addRef(tx, sha256);
  });
  await s.clock.advance(40 * SWEEP_AGE_MS);
  const made = row(s, sha256)?.['created_at'];
  s.store.tx((tx) => s.blobs.dropRef(tx, sha256));
  assert.equal(row(s, sha256)?.['let_go_at'], null, 'one is left');
  s.store.tx((tx) => s.blobs.dropRef(tx, sha256));
  assert.equal(row(s, sha256)?.['created_at'], made, 'a purge goes by when it was written');
  assert.equal(await s.blobs.sweep(SWEEP_AGE_MS), 0);
  assert.deepEqual(readdirSync(s.dir.blobs), [sha256]);
  await s.clock.advance(SWEEP_AGE_MS + 1);
  assert.equal(await s.blobs.sweep(SWEEP_AGE_MS), 1);
  assert.deepEqual(readdirSync(s.dir.blobs), []);
});

test('blobs.lifecycle: a file is never let go before it was written, also when the clock was put back in between', async (t) => {
  const s = tempStore(t);
  const { sha256 } = await s.blobs.put(chunks('used for a moment'), ABOUT);
  s.store.tx((tx) => s.blobs.addRef(tx, sha256));
  s.clock.set(-SWEEP_AGE_MS);
  s.store.tx((tx) => s.blobs.dropRef(tx, sha256));
  // A purge asks which files were let go since they were written.
  const { created_at: made, let_go_at: gone } = row(s, sha256) ?? {};
  assert.ok(Number(gone) >= Number(made), `${String(gone)} is before ${String(made)}`);
});
