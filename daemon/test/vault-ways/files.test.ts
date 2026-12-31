import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MessageBlock } from '@xinu/proto';
import { VAULT_FILES } from '../../src/vault/files-switch.ts';
import { VAULT_SCAN } from '../../src/vault/scan-switch.ts';
import { fileKeyOf, openFile, sealFile } from '../../src/vault/sealed-file.ts';
import { type PictureTest, answers, pictureDaemon } from '../pictures/support/whole.ts';
import { finds } from '../support/spellings.ts';
import { vaultOwner } from '../support/vault-owner.ts';
import { everywhere, items } from '../vault/catch-lab.ts';

/* L84a: a file with a secret in it lies sealed in the vault. The card and the passport are the made-up ones of tests. */

const NUMBER = '4111111111111111';
const CARD = 'FIRST EXAMPLE BANK\n4111 1111 1111 1111\nVALID THRU 12/31';

async function started(t: TestContext, turns: string[]) {
  [VAULT_SCAN.open, VAULT_FILES.open] = [true, true];
  t.after(() => ([VAULT_SCAN.open, VAULT_FILES.open] = [false, false]));
  const d = await pictureDaemon(
    t,
    turns.map((s) => answers(s)),
    { joined: true },
  );
  await d.phone.sync();
  await d.phone.connect();
  const owner = vaultOwner(d.phone, d.mac.vault);
  await owner.setUp();
  return { d, owner };
}
const blocksIn = (d: PictureTest): MessageBlock[] => {
  const [m] = d.rows("SELECT blocks FROM messages WHERE role = 'owner' ORDER BY id LIMIT 1");
  return JSON.parse(String(m?.['blocks'])) as MessageBlock[];
};
const messageId = (d: PictureTest): string =>
  String(d.rows("SELECT id FROM messages WHERE role = 'owner' ORDER BY id LIMIT 1")[0]?.['id']);
const refs = (d: PictureTest, blob: string): unknown =>
  d.rows('SELECT refs FROM blobs WHERE sha256 = ?', blob)[0]?.['refs'];
const sealedBytes = async (d: PictureTest, blob: string): Promise<Buffer> =>
  Buffer.from((await d.phone.raw('GET', `/blobs/${blob}`)).bytes);

test('attach.sealed: a photo of a card lies sealed in the vault before its message is stored, and comes back whole', async (t) => {
  const { d, owner } = await started(t, ['It is in the vault.', 'I see it again.']);
  const { bytes, blob } = d.eyes.picture({ text: CARD });
  const thread = await d.thread();
  await d.shows(thread, 'Keep this one', { bytes, name: 'IMG_7.png' });
  const [, chip] = blocksIn(d);
  assert.ok(chip?.type === 'text', 'the chip stands where the photo was');
  assert.match(chip.text, /^\[vault: .*ending 1111\]$/);
  const item = String(chip.ranges?.[0]?.item);
  assert.equal(refs(d, blob), undefined, 'the photo in the clear is gone');
  assert.deepEqual(d.pixels().flat(), [], 'no model has seen it');

  const fields = await owner.open(item);
  assert.equal(fields['number'], NUMBER);
  const its = fileKeyOf(fields['file'] ?? '');
  assert.ok(its !== null);
  assert.deepEqual([its.name, its.size, refs(d, its.blob)], ['IMG_7.png', bytes.length, 1]);
  assert.deepEqual(openFile(its, await sealedBytes(d, its.blob)), Buffer.from(bytes));
  const kept = await everywhere(d);
  assert.deepEqual(finds(NUMBER, kept), []);
  assert.deepEqual(finds(its.key, kept), [], 'what opens it is only in the envelope');

  await d.phone.change('POST', `/vault/items/${item}/put-back`, { messageId: messageId(d) });
  const [, again] = blocksIn(d);
  assert.ok(again?.type === 'attachment');
  assert.deepEqual([again.blob, again.name, again.size], [blob, 'IMG_7.png', bytes.length]);
  assert.equal(refs(d, blob), 1);
  assert.equal(items(d)[0]?.['state'], 'removed');
  assert.equal(refs(d, its.blob), 0, 'nobody holds the sealed one now');
});

test('attach.sealed_text: a text file with a key in it is taken as a whole, and its words reach nobody', async (t) => {
  const { d, owner } = await started(t, ['Done.']);
  const key = `sk-ant-api03-${'Zx9'.repeat(31)}AA`;
  const bytes = Buffer.from(`# notes\nANTHROPIC_API_KEY=${key}\n${'a line of notes\n'.repeat(200)}`);
  await d.shows(await d.thread(), 'My settings', { bytes, name: 'settings.txt' });
  const [, chip] = blocksIn(d);
  assert.ok(chip?.type === 'text' && chip.ranges?.[0]?.item !== undefined);
  const its = fileKeyOf((await owner.open(chip.ranges[0].item))['file'] ?? '');
  assert.ok(its !== null);
  assert.deepEqual(openFile(its, await sealedBytes(d, its.blob)), bytes);
  assert.deepEqual(finds(key, await everywhere(d)), []);
  assert.ok(!JSON.stringify(d.server.calls()).includes(key));
});

test('attach.all_or_none: when the second of two files cannot be sealed, nothing is sent and the first is forgotten', async (t) => {
  const { d } = await started(t, []);
  const { vault } = d.mac;
  const seal = vault.seal.bind(vault);
  const made: string[] = [];
  vault.seal = (o) => {
    if (made.length > 0) throw new Error('the Mac is busy');
    const given = seal(o);
    made.push(...given.items.map((x) => x.item));
    return given;
  };
  const file = (letter: string, name: string): { bytes: Buffer; name: string } => ({
    bytes: Buffer.from(`ANTHROPIC_API_KEY=sk-ant-api03-${`${letter}x9`.repeat(31)}AA\n`),
    name,
  });
  const forgotten = vault.forgets.length;
  await assert.rejects(d.sends(await d.thread(), 'Two files', file('Q', 'one.txt'), file('R', 'two.txt')));
  assert.equal(made.length, 1);
  assert.deepEqual(vault.forgets.slice(forgotten), made, 'Xinu Host keeps no trace of the first');
  assert.deepEqual([items(d), d.rows("SELECT 1 FROM messages WHERE role = 'owner'")], [[], []]);
});

test('attach.plain_goes_on: a file without a secret stays what it is, and so does one that nobody can read', async (t) => {
  const { d } = await started(t, ['Nice.']);
  const files = [
    { bytes: Buffer.from('Milk, bread and two lemons.\n'), name: 'shopping.txt' },
    { bytes: Buffer.from('%PDF-1.7 this is no document'), name: 'broken.pdf' },
  ];
  await d.shows(await d.thread(), 'Two files', ...files);
  assert.deepEqual(
    blocksIn(d).map((b) => b.type),
    ['text', 'attachment', 'attachment'],
  );
  assert.deepEqual(items(d), []);
});

test('scan.sealed_file: a scan is kept with what stood on it, and a later value of the same card does not lose it', async (t) => {
  const { d, owner } = await started(t, []);
  const picture = Buffer.from('the pixels of a made-up card');
  const sealed = sealFile(picture, { name: 'Card.jpg', type: 'image/jpeg' });
  const its = fileKeyOf(sealed.field);
  assert.ok(its !== null && sealed.bytes !== null);
  const file = { blob: its.blob, key: its.key, name: its.name, mediaType: its.type, size: its.size };
  const scan = (body: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', '/secrets/vault', { scan: body });
  await assert.rejects(scan({ text: CARD, space: 'work', file }), { code: 'not_found' }, 'it was never sent');
  await d.phone.raw('POST', '/blobs', new Uint8Array(sealed.bytes), {
    headers: { 'content-type': 'application/octet-stream' },
  });
  const { item } = (await scan({ text: CARD, space: 'work', file }))['chip'] as { item: string };
  const opened = await owner.open(item);
  assert.deepEqual(openFile(fileKeyOf(opened['file'] ?? '') ?? its, await sealedBytes(d, its.blob)), picture);

  // With "Always" Xinu Host can open it, so it builds the next version on this one.
  await owner.choose(item, 'always');
  const later = await scan({ text: CARD.replace('12/31', '11/35'), space: 'work' });
  assert.equal((later['chip'] as { item: string }).item, item);
  const now = await owner.open(item);
  assert.deepEqual([now['expiry'], now['file']], ['11/35', opened['file']]);
  assert.equal(refs(d, its.blob), 2, 'both versions hold it');
  await d.phone.change('POST', `/vault/items/${item}/forget`);
  assert.equal(refs(d, its.blob), 0);
  // The phone that sent it may fetch it for a while, and nobody else.
  const other = await d.device('phone').pair(d.host.port('pairing').begin().qr);
  await assert.rejects(other.call('GET', `/blobs/${its.blob}`), { code: 'not_found' });
});

test('files.closed: with the switch as it ships nothing is taken and no scan brings a file', async (t) => {
  const { d } = await started(t, ['Fine.']);
  VAULT_FILES.open = false;
  const bytes = Buffer.from('AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY\n');
  await d.shows(await d.thread(), 'A file', { bytes, name: 'keys.txt' });
  assert.equal(blocksIn(d)[1]?.type, 'attachment');
  const file = { blob: '0'.repeat(64), key: 'A'.repeat(43), name: 'a', mediaType: 'image/png', size: 1 };
  await assert.rejects(
    d.phone.change('POST', '/secrets/vault', { scan: { text: CARD, space: 'work', file } }),
    {
      code: 'unsupported',
    },
  );
});
