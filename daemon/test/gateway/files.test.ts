import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { MAX_BLOB_BYTES, SWEEP_AGE_MS } from '../../src/store/blobs.ts';
import type { FakeGateway } from '../support/fake-gateway.ts';
import { paired } from '../support/paired.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { NO_LABELS } from '../support/temp-store.ts';

const upload = async (d: ScriptedDevice, words: string, type = 'text/plain'): Promise<unknown[]> => {
  const { status, bytes } = await d.raw('POST', '/blobs', new Uint8Array(Buffer.from(words)), {
    headers: { 'content-type': type },
  });
  return [status, JSON.parse(bytes.toString()) as JsonObject];
};
const attached = (words: string, mediaType = 'text/plain'): JsonObject => ({
  ...{ type: 'attachment', blob: sha256Hex(Buffer.from(words)), name: 'a file', mediaType },
  ...{ size: Buffer.byteLength(words), inputKind: 'attached' },
});
const attach = (d: ScriptedDevice, thread: string, words: string, type?: string): Promise<JsonObject> =>
  d.change('POST', `/threads/${thread}/messages`, { blocks: [attached(words, type)] });
const compose = (d: ScriptedDevice, thread: string, words: string): Promise<JsonObject> =>
  d.putState(`unsent:${thread}`, { text: '', ranges: [], attachments: [attached(words)] });

/** What a device is told of these bytes, wherever it names them, with their digest taken out. */
async function told(d: ScriptedDevice, thread: string, words: string, read = true): Promise<unknown[]> {
  const sha = sha256Hex(Buffer.from(words));
  const { status, bytes, headers } = await d.raw('GET', `/blobs/${sha}`);
  const answers: unknown[] = read ? [[status, headers['content-type'], bytes.toString()]] : [];
  for (const work of [attach(d, thread, words), compose(d, thread, words)])
    answers.push(
      await work.then(
        () => 'taken',
        (e: Error) => e.message,
      ),
    );
  return [...answers, await upload(d, words)].map((a) => JSON.stringify(a).replaceAll(sha, 'sha'));
}

const labels = (space: string, more: Partial<Labels> = {}): Labels => ({
  ...{ ...NO_LABELS, spaces: [space] },
  ...more,
});
/** A file that a bot shows. */
const show = (g: FakeGateway, thread: string, words: string, of: Labels): string => {
  const about = { mediaType: 'text/csv', origin: 'agent', labels: of } as const;
  return g.host.store.tx((t) => {
    const { sha256 } = g.host.port('blobs').putIn(t, Buffer.from(words), about);
    const body = { blob: sha256, name: 'a file' };
    return t.putCard({ threadId: thread, createdBy: 'bot', labels: of, kind: 'file', body });
  });
};

test('files.reference: bytes in a private thread of another device look like unknown bytes', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const hidden = g.thread({ privateTo: phone.id });
  const open = g.thread();
  // The two texts have one length, as the answers name it.
  await upload(phone, 'known-1', 'image/png');
  await attach(phone, hidden, 'known-1', 'image/png');
  show(g, hidden, 'known-2', labels('work'));
  const unknown = await told(mac, open, 'unknown');
  assert.match(String(unknown[0]), /^\[404/);
  assert.deepEqual(await told(mac, open, 'known-1'), unknown);
  assert.deepEqual(await told(mac, open, 'known-2'), unknown);
  // Not even the type under which the other one stored them.
  const own = await mac.raw('GET', `/blobs/${sha256Hex(Buffer.from('known-1'))}`);
  assert.deepEqual([own.status, own.headers['content-type']], [200, 'text/plain']);
  await attach(mac, open, 'known-1');
  const theirs = await phone.raw('GET', `/blobs/${sha256Hex(Buffer.from('known-1'))}`);
  assert.equal(theirs.headers['content-type'], 'image/png');
});

test('files.reference: bytes of another space are named only after an upload, and labels stay apart', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const work = g.thread({ space: 'work' });
  const home = g.thread({ space: 'personal' });
  const secret = labels('work', { private: true, privateSources: ['mail'] });
  show(g, work, 'of work', secret);
  const sha = sha256Hex(Buffer.from('of work'));
  const row = (): unknown =>
    g.rows('SELECT size, media_type, origin, labels FROM blobs WHERE sha256 = ?', sha);
  const before = row();
  // The owner sees both spaces, so the file is read where it is shown.
  const got = await mac.raw('GET', `/blobs/${sha}`);
  assert.deepEqual([got.status, got.headers['content-type']], [200, 'text/csv']);
  assert.deepEqual(await told(mac, home, 'of work', false), await told(mac, home, 'unknown', false));
  await attach(mac, home, 'of work');
  assert.deepEqual(row(), before, 'nothing is joined on the row');
  // In its own thread it is known, to each device.
  await attach(phone, work, 'of work');
  await assert.rejects(attach(phone, g.thread({ space: 'work' }), 'of work'), { code: 'not_found' });

  show(g, home, 'of work', labels('personal'));
  const [card] = g.rows('SELECT labels FROM cards WHERE thread_id = ?', home);
  assert.deepEqual(JSON.parse(String(card?.['labels'])), labels('personal'));
});

test('files.reference: an upload is its device alone, for a day, and unsent text shows it to the others', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const thread = g.thread();
  const sha = sha256Hex(Buffer.from('a picture'));
  const status = async (d: ScriptedDevice): Promise<number> => (await d.raw('GET', `/blobs/${sha}`)).status;
  await upload(phone, 'a picture');
  assert.deepEqual([await status(phone), await status(mac)], [200, 404]);
  await g.restart();
  await compose(phone, thread, 'a picture');
  assert.deepEqual([await status(phone), await status(mac)], [200, 200]);
  await attach(mac, thread, 'a picture');

  // The phone may use its upload elsewhere until it would be swept.
  await attach(phone, g.thread(), 'a picture');
  await g.clock.advance(SWEEP_AGE_MS);
  await assert.rejects(attach(phone, g.thread(), 'a picture'), { code: 'not_found' });
  await upload(mac, 'another');
  assert.equal(g.rows("SELECT key FROM meta WHERE key GLOB 'blob_upload:*'").length, 1);
  assert.equal(await status(phone), 200, 'read where it is attached');
});

test('files.reference: what nothing shows and nobody uploaded is read by nobody', async (t) => {
  const { g, phone } = await paired(t);
  const about = { mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS } as const;
  const { sha256 } = g.host.store.tx((tx) => g.host.port('blobs').putIn(tx, Buffer.from('internal'), about));
  assert.equal((await phone.raw('GET', `/blobs/${sha256}`)).status, 404);
  // A card that only names the digest in its words shows no file.
  const threadId = g.thread();
  g.host.store.tx((tx) =>
    tx.putCard({
      ...{ threadId, createdBy: 'bot', labels: NO_LABELS },
      ...{ kind: 'text', body: { markdown: sha256 } },
    }),
  );
  assert.equal((await phone.raw('GET', `/blobs/${sha256}`)).status, 404);
});

const shaOf = (words: string): string => sha256Hex(Buffer.from(words));
const joins = (d: ScriptedDevice, whole: string, parts: string[]) =>
  d.raw('POST', '/blobs/join', {
    ...{ sha256: shaOf(whole), parts: parts.map(shaOf), mediaType: 'application/pdf' },
  });

test('files.join: parts become the file, once, and nothing is left of them that a purge would not know', async (t) => {
  const { g, phone } = await paired(t);
  for (const part of ['one ', 'two ', 'one ']) await upload(phone, part);
  const whole = 'one two one ';
  const answer = await joins(phone, whole, ['one ', 'two ', 'one ']);
  assert.deepEqual([answer.status, answer.body], [201, { sha256: shaOf(whole), size: 12 }]);
  const got = await phone.raw('GET', `/blobs/${shaOf(whole)}`);
  assert.deepEqual([got.bytes.toString(), got.headers['content-type']], [whole, 'application/pdf']);
  const names = g.rows('SELECT sha256 FROM blobs').map((r) => r['sha256']);
  assert.ok(names.includes(shaOf(whole)));
  for (const part of ['one ', 'two ']) {
    assert.ok(!names.includes(shaOf(part)));
    assert.equal((await phone.raw('GET', `/blobs/${shaOf(part)}`)).status, 404);
  }
  // The answer was lost, so the device asks again.
  const again = await joins(phone, whole, ['one ', 'two ', 'one ']);
  assert.deepEqual([again.status, again.body], [201, answer.body]);
  await attach(phone, g.thread(), whole);
});

test('files.join: a part that somebody else has brought or uses stays theirs', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const thread = g.thread();
  for (const part of ['used ', 'theirs ', 'mine']) await upload(phone, part);
  await attach(phone, thread, 'used ');
  await upload(mac, 'theirs ');
  assert.equal((await joins(phone, 'used theirs mine', ['used ', 'theirs ', 'mine'])).status, 201);
  assert.equal((await mac.raw('GET', `/blobs/${shaOf('theirs ')}`)).status, 200);
  assert.equal((await phone.raw('GET', `/blobs/${shaOf('used ')}`)).status, 200);
  assert.deepEqual(g.rows('SELECT sha256 FROM blobs WHERE sha256 = ?', shaOf('mine')), []);
});

test('files.join: parts of another device, parts that do not fit and a file that is too large are refused', async (t) => {
  const { phone, add } = await paired(t);
  const mac = await add('mac');
  for (const part of ['a ', 'b ']) await upload(phone, part);
  const refused = async (d: ScriptedDevice, whole: string, parts: string[]): Promise<unknown[]> => {
    const { status, body } = await joins(d, whole, parts);
    return [status, body['code']];
  };
  // What another one has looks like what nobody has.
  assert.deepEqual(await refused(mac, 'a b ', ['a ', 'b ']), [404, 'not_found']);
  assert.deepEqual(await refused(phone, 'a c ', ['a ', 'c ']), [404, 'not_found']);
  assert.deepEqual(await refused(phone, 'b a ', ['a ', 'b ']), [400, 'invalid_argument']);
  const half = 'x'.repeat(MAX_BLOB_BYTES / 2 + 1);
  await upload(phone, half);
  assert.deepEqual(await refused(phone, half + half, [half, half]), [413, 'invalid_argument']);
  assert.equal((await phone.raw('GET', `/blobs/${shaOf('a c ')}`)).status, 404);
});
