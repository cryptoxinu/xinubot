import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { SWEEP_AGE_MS } from '../../src/store/blobs.ts';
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

test('files.rest: a device that has the beginning of a file gets the rest, signed for as the whole', async (t) => {
  const { phone, add } = await paired(t);
  const mac = await add('mac');
  // Longer than one piece of the store.
  const words = 'a line that broke '.repeat(20_000);
  const all = Buffer.from(words);
  await upload(phone, words);
  const path = `/blobs/${sha256Hex(all)}`;
  const from = (range: string, d = phone): ReturnType<ScriptedDevice['raw']> =>
    d.raw('GET', path, null, { headers: { range } });
  for (const n of [0, 1000, 65_536, 200_000, all.length - 1]) {
    const rest = await from(`bytes=${n}-`);
    assert.deepEqual(
      [rest.status, rest.signed, rest.bytes.equals(all.subarray(n))],
      [206, true, true],
      `${n}`,
    );
    assert.equal(rest.headers['content-range'], `bytes ${n}-${all.length - 1}/${all.length}`);
  }
  for (const range of ['bytes=0-5', `bytes=${all.length}-`, 'bytes=-5'])
    assert.equal((await from(range)).status, 400, range);
  // Who may not read it learns nothing by asking for a part.
  for (const range of ['bytes=5-', 'bytes=-5']) assert.equal((await from(range, mac)).status, 404, range);
});
