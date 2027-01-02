import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { cleanCopy } from '../../src/backup/snapshot.ts';
import { keptFile } from '../../src/documents/files.ts';
import { partsTooMany } from '../../src/gateway/files.ts';
import { removeBlobs, searchBlobs } from '../../src/memory/purge/files.ts';
import { type BlobStore, MAX_BLOB_BYTES, SWEEP_AGE_MS } from '../../src/store/blobs.ts';
import type { FakeGateway } from '../support/fake-gateway.ts';
import { paired } from '../support/paired.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';

type Bytes = string | Uint8Array;
const bytesOf = (of: Bytes): Uint8Array => (typeof of === 'string' ? new Uint8Array(Buffer.from(of)) : of);
const shaOf = (of: Bytes): string => sha256Hex(Buffer.from(bytesOf(of)));
const bring = async (d: ScriptedDevice, of: Bytes, path = '/blobs/parts'): Promise<void> => {
  const { status, body } = await d.raw('POST', path, bytesOf(of));
  assert.deepEqual([status, body], [201, { sha256: shaOf(of), size: bytesOf(of).length }]);
};
const joins = async (
  d: ScriptedDevice,
  whole: string,
  parts: string[],
  size = whole.length,
): Promise<unknown[]> => {
  const { status, body } = await d.raw('POST', '/blobs/join', {
    ...{ sha256: shaOf(whole), size, parts: parts.map(shaOf), mediaType: 'application/pdf' },
  });
  return [status, status === 201 ? body : body['code']];
};
const reads = async (d: ScriptedDevice, words: string): Promise<number> =>
  (await d.raw('GET', `/blobs/${shaOf(words)}`)).status;
const attached = (words: string): JsonObject => ({
  ...{ type: 'attachment', blob: shaOf(words), name: 'a file', mediaType: 'text/plain' },
  ...{ size: words.length, inputKind: 'attached' },
});
const attach = (d: ScriptedDevice, thread: string, words: string): Promise<JsonObject> =>
  d.change('POST', `/threads/${thread}/messages`, { blocks: [attached(words)] });
/** The files that are in the store, by its rows and on the disk. */
const here = (g: FakeGateway): { rows: string[]; disk: string[] } => ({
  rows: g.rows('SELECT sha256 FROM blobs ORDER BY sha256').map((r) => String(r['sha256'])),
  disk: readdirSync(g.dir.blobs).sort(),
});
const only = (...words: string[]): { rows: string[]; disk: string[] } => {
  const all = words.map(shaOf).sort();
  return { rows: all, disk: all };
};

test('files.parts: they become the file, once, also when the answer was lost, and are gone', async (t) => {
  const { g, phone } = await paired(t);
  for (const part of ['one ', 'two ']) await bring(phone, part);
  const whole = 'one two one ';
  const made = [201, { sha256: shaOf(whole), size: 12 }];
  assert.deepEqual(await joins(phone, whole, ['one ', 'two ', 'one ']), made);
  const got = await phone.raw('GET', `/blobs/${shaOf(whole)}`);
  assert.deepEqual([got.bytes.toString(), got.headers['content-type']], [whole, 'application/pdf']);
  assert.deepEqual(here(g), only(whole));
  // The answer was lost, so the device asks again.
  assert.deepEqual(await joins(phone, whole, ['one ', 'two ', 'one ']), made);
  assert.deepEqual(here(g), only(whole));
  await attach(phone, g.thread(), whole);
});

test('files.parts: two joins at once make one file', async (t) => {
  const { g, phone } = await paired(t);
  for (const part of ['one ', 'two ']) await bring(phone, part);
  const both = await Promise.all([1, 2].map(() => joins(phone, 'one two ', ['one ', 'two '])));
  // The second may come when the parts are gone. It says so or gives the same file, and there is one of it.
  assert.ok(both.some(([status]) => status === 201));
  assert.deepEqual(await joins(phone, 'one two ', ['one ', 'two ']), [
    201,
    { sha256: shaOf('one two '), size: 8 },
  ]);
  assert.deepEqual(here(g), only('one two '));
});

test('files.parts: another device can neither join them nor learn that they are there', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  for (const part of ['a ', 'b ']) await bring(phone, part);
  const known = await mac.raw('POST', '/blobs/join', {
    ...{ sha256: shaOf('a b '), size: 4, parts: [shaOf('a '), shaOf('b ')], mediaType: 'text/plain' },
  });
  const unknown = await mac.raw('POST', '/blobs/join', {
    ...{ sha256: shaOf('c d '), size: 4, parts: [shaOf('c '), shaOf('d ')], mediaType: 'text/plain' },
  });
  assert.deepEqual([known.status, known.body], [404, unknown.body]);
  assert.equal(await reads(mac, 'a '), 404);
  assert.deepEqual(here(g), only('a ', 'b '));
});

test('files.parts: the length and the digest are checked before there is a file', async (t) => {
  const { g, phone } = await paired(t);
  for (const part of ['a ', 'b ']) await bring(phone, part);
  const bad = [400, 'invalid_argument'];
  assert.deepEqual(await joins(phone, 'b a ', ['a ', 'b ']), bad, 'the wrong order');
  assert.deepEqual(await joins(phone, 'a b ', ['a ', 'b '], 5), bad, 'the wrong length');
  assert.deepEqual(await joins(phone, 'a b ', ['a ']), bad, 'one is missing');
  assert.deepEqual(await joins(phone, 'a c ', ['a ', 'c ']), [404, 'not_found']);
  assert.deepEqual(await joins(phone, 'a b ', ['a ', 'b '], MAX_BLOB_BYTES + 1), [413, 'invalid_argument']);
  assert.deepEqual(here(g), only('a ', 'b '), 'no other file, also none under way');
  assert.equal((await joins(phone, 'a b ', ['a ', 'b ']))[0], 201);
});

test('files.parts: bytes that somebody else has as a part or a file stay theirs', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  for (const part of ['their file ', 'their part ', 'my file ', 'mine']) await bring(phone, part);
  await bring(mac, 'their file ', '/blobs');
  await bring(mac, 'their part ');
  await bring(phone, 'my file ', '/blobs');
  // It stays a file when it comes as a part once more.
  await bring(phone, 'my file ');
  const whole = 'their file their part my file mine';
  const parts = ['their file ', 'their part ', 'my file ', 'mine'];
  assert.equal((await joins(phone, whole, parts))[0], 201);
  assert.deepEqual(here(g), only('their file ', 'their part ', 'my file ', whole));
  assert.deepEqual([await reads(mac, 'their file '), await reads(phone, 'my file ')], [200, 200]);
  assert.equal((await joins(mac, 'their part ', ['their part ']))[0], 201);
  assert.equal(await reads(mac, 'their part '), 200);
});

test("files.parts: a part is nobody's file: not read, not named, not shown to a bot, not found", async (t) => {
  const { g, phone } = await paired(t);
  const thread = g.thread();
  await bring(phone, 'marzipan ');
  assert.equal(await reads(phone, 'marzipan '), 404);
  await assert.rejects(attach(phone, thread, 'marzipan '), { code: 'not_found' });
  const { store } = g.host;
  const blobs = g.host.port('blobs');
  const look = (words: string) => keptFile({ store: () => store }, shaOf(words), { blobs, threadId: thread });
  assert.throws(() => look('marzipan '), { code: 'not_found' });
  const search = () =>
    searchBlobs((fn) => store.readTx(fn), blobs, {
      find: (text) => (typeof text === 'string' && text.includes('marzipan') ? text : null),
      digest: (x) => x,
      closed: (path) => assert.fail(path),
    });
  assert.deepEqual(await search(), []);
  // The same bytes as a file that was sent are found by all of them, so the looks above can see.
  await bring(phone, 'marzipan ', '/blobs');
  assert.equal(await reads(phone, 'marzipan '), 200);
  await attach(phone, thread, 'marzipan ');
  assert.equal(look('marzipan ').name, shaOf('marzipan '));
  assert.equal((await search()).length, 1);
});

test('files.parts: a purge takes them, and no backup has them', async (t) => {
  const { g, phone } = await paired(t);
  await bring(phone, 'a part');
  await bring(phone, 'not sent yet', '/blobs');
  await bring(phone, 'sent', '/blobs');
  await attach(phone, g.thread(), 'sent');
  const folder = tempRoot(t);
  mkdirSync(folder, { recursive: true });
  const copy = join(folder, 'copy.db');
  // As the files lie there while the daemon runs.
  const lies = join(folder, 'lies.db');
  for (const end of ['', '-wal']) copyFileSync(`${g.dir.database}${end}`, `${lies}${end}`);
  const live = new DatabaseSync(lies);
  live.prepare('VACUUM INTO ?').run(copy);
  live.close();
  assert.deepEqual(
    cleanCopy(copy).blobs.map((b) => b.sha256),
    [shaOf('sent')],
  );
  const log = { error: () => undefined };
  g.host.store.tx((x) => removeBlobs(x, g.host.port('blobs'), () => false, { tombstoneId: 'tmb_1', log }));
  assert.deepEqual(here(g), only('not sent yet', 'sent'));
  // The device learns that it is not there, and brings the file again.
  assert.deepEqual(await joins(phone, 'a part', ['a part']), [404, 'not_found']);
});

test('files.parts: those that nobody joins go after a day, and the oldest before when there are too many', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  await bring(mac, 'of the mac');
  for (const part of ['11111', '22222', '33333']) {
    await g.clock.advance(1000);
    await bring(phone, part);
  }
  g.host.store.tx((x) => {
    assert.deepEqual(partsTooMany(x, phone.id, 15), []);
    assert.deepEqual(partsTooMany(x, phone.id, 14), [shaOf('11111')]);
  });
  await g.clock.advance(SWEEP_AGE_MS + 1);
  await g.host.port('blobs').sweep(SWEEP_AGE_MS);
  assert.deepEqual(here(g), only());
});

test('files.parts: fifty megabytes are joined from disk to disk', async (t) => {
  const { g, phone } = await paired(t);
  const whole = joinedLarge();
  const size = 5 * 1024 * 1024;
  const names: string[] = [];
  for (let at = 0; at < whole.length; at += size) {
    const part = whole.subarray(at, at + size);
    names.push(shaOf(part));
    await bring(phone, part);
  }
  const sha256 = shaOf(whole);
  const most = memoryOf(g.host.port('blobs'));
  const answer = await phone.raw('POST', '/blobs/join', {
    ...{ sha256, size: whole.length, parts: names, mediaType: 'video/mp4' },
  });
  assert.deepEqual([answer.status, answer.body], [201, { sha256, size: MAX_BLOB_BYTES }]);
  t.diagnostic(`at most ${(most() / 2 ** 20).toFixed(1)} MB were held while 50 MB were joined`);
  assert.ok(most() < 8 * 2 ** 20, `${most()} bytes were held`);
  assert.deepEqual(here(g), { rows: [sha256], disk: [sha256] });
});

function joinedLarge(): Uint8Array {
  const all = Buffer.alloc(MAX_BLOB_BYTES);
  for (let at = 0; at < all.length; at += 4096) all.writeUInt32LE(at, at);
  return all;
}

/** The most bytes that are held outside the heap while files are read, garbage left out, above what is held now. */
function memoryOf(blobs: BlobStore): () => number {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  const held = (): number => {
    // What the first one finds is swept beside the program, and the second one waits for that.
    collect();
    collect();
    return process.memoryUsage().arrayBuffers;
  };
  const before = held();
  let most = 0;
  let chunks = 0;
  const open = blobs.open.bind(blobs);
  blobs.open = async function* (sha256) {
    for await (const chunk of open(sha256)) {
      chunks += 1;
      if (chunks % 20 === 0) most = Math.max(most, held() - before);
      yield chunk;
    }
  };
  return () => {
    assert.ok(chunks >= 200, `only ${chunks} pieces were read`);
    return most;
  };
}
