import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MessageBlock, NoticeCard } from '@xinu/proto';
import { dataDir } from '../../src/store/datadir.ts';
import { VAULT_SCAN } from '../../src/vault/scan-switch.ts';
import { type PictureTest, answers, pictureDaemon } from '../pictures/support/whole.ts';
import { finds } from '../support/spellings.ts';
import { vaultOwner } from '../support/vault-owner.ts';
import { everywhere, items } from '../vault/catch-lab.ts';

/* L84a: what stands on a photo goes into the vault, read by the owner's own device. The card is a made-up one of tests. */

const NUMBER = '4111111111111111';
/** The specimen of ICAO 9303: nobody has this passport. */
const PASSPORT = `UTOPIA\nPassport No L898902C3\nP<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<
L898902C36UTO7408122F1204159ZE184226B<<<<<10`;
const CARD = 'FIRST EXAMPLE BANK\n4111 1111 1111 1111\nVALID THRU 12/31';

function opened(t: TestContext): void {
  VAULT_SCAN.open = true;
  t.after(() => {
    VAULT_SCAN.open = false;
  });
}
async function withVault(d: PictureTest) {
  await d.phone.sync();
  await d.phone.connect();
  const owner = vaultOwner(d.phone, d.mac.vault);
  await owner.setUp();
  return owner;
}
const scan = (d: PictureTest, body: JsonObject): Promise<JsonObject> =>
  d.phone.change('POST', '/secrets/vault', { scan: body });
const notices = (d: PictureTest): { state: string; body: NoticeCard }[] =>
  d
    .rows("SELECT state, body FROM cards WHERE kind = 'notice' AND body LIKE '%picture_secret%'")
    .map((c) => ({ state: String(c['state']), body: JSON.parse(String(c['body'])) as NoticeCard }));
const messageWith = (d: PictureTest, blob: string): { id: string; blocks: MessageBlock[] } => {
  const [m] = d.rows("SELECT id, blocks FROM messages WHERE role = 'owner' AND instr(blocks, ?) > 0", blob);
  return {
    id: String(m?.['id']),
    blocks: JSON.parse(typeof m?.['blocks'] === 'string' ? m['blocks'] : '[]') as MessageBlock[],
  };
};
const lies = (d: PictureTest, blob: string): boolean => existsSync(join(dataDir(d.root).blobs, blob));

test('daemon.vault_ways: a photo of a card in a chat is offered to the vault, and leaves the chat with one tap', async (t) => {
  opened(t);
  const d = await pictureDaemon(t, [answers('I cannot see that one.'), answers('Fine.')], { joined: true });
  const owner = await withVault(d);
  const { bytes, blob } = d.eyes.picture({ text: CARD });
  const thread = await d.thread();
  await d.shows(thread, 'Look at this', { bytes, name: 'IMG_7.png' });
  assert.deepEqual(d.pixels().flat(), [], 'no model has seen it');
  const { id, blocks } = messageWith(d, blob);
  const [notice] = notices(d);
  assert.deepEqual(notice?.body.opens, { place: 'vault_photo', values: { message: id, blob } });
  assert.deepEqual(notice.body.actions, ['open', 'ack']);
  assert.equal(lies(d, blob), true);

  const done = await scan(d, { text: CARD, photo: { messageId: id, blob, takeOut: true } });
  const { item } = done['chip'] as { item: string };
  assert.equal(done['isChecked'], true);
  assert.deepEqual(await owner.open(item), { number: NUMBER, expiry: '12/31' });
  assert.equal(items(d).length, 1);

  const now = JSON.parse(
    String(d.rows('SELECT blocks FROM messages WHERE id = ?', id)[0]?.['blocks']),
  ) as MessageBlock[];
  assert.equal(now.length, blocks.length);
  assert.deepEqual(now[0], blocks[0]);
  const [, words] = now;
  assert.ok(words?.type === 'text' && words.ranges?.[0]?.item === item);
  assert.match(words.text, /^\[vault: .*ending 1111\]$/);
  assert.equal(lies(d, blob), false, 'the photo is erased');
  assert.equal(d.rows('SELECT 1 FROM blobs WHERE sha256 = ?', blob).length, 0);
  assert.equal(
    d.rows('SELECT 1 FROM events WHERE instr(payload, ?) > 0', `"blob":"${blob}","name"`).length,
    0,
  );
  assert.equal(notices(d)[0]?.state, 'resolved');
  await assert.rejects(d.phone.call('GET', `/blobs/${blob}`), { code: 'not_found' });

  assert.equal(await d.ask(thread, 'and now?'), 'succeeded');
  assert.ok(
    !JSON.stringify(d.server.calls().at(-1)).includes('FIRST EXAMPLE BANK'),
    'the bot no longer reads it',
  );
  assert.deepEqual(finds(NUMBER, await everywhere(d)), []);
  assert.deepEqual(d.script.faults, []);
});

test('scan.words: what a bot was told of a passport goes with its photo, the lines for machines too', async (t) => {
  opened(t);
  const d = await pictureDaemon(t, [answers('Your passport is L898902C3.'), answers('Fine.')], {
    joined: true,
  });
  await withVault(d);
  const { bytes, blob } = d.eyes.picture({ text: PASSPORT });
  const thread = await d.thread();
  await d.shows(thread, 'Is it still good?', { bytes, name: 'IMG_8.png' });
  assert.notDeepEqual(finds('L898902C3', await everywhere(d)), [], 'nobody knew that it is a secret');
  const { id } = messageWith(d, blob);
  // The device reads a little otherwise than the server did.
  await scan(d, { text: PASSPORT.replace('UTOPIA\n', ''), photo: { messageId: id, blob, takeOut: true } });
  assert.deepEqual(finds('L898902C3', await everywhere(d)), []);
  assert.equal(await d.ask(thread, 'and now?'), 'succeeded');
  const last = JSON.stringify(d.server.calls().at(-1));
  assert.ok(!last.includes('L898902C3') && last.includes('[vault: Passport]'));
  assert.deepEqual(d.script.faults, []);
});

test('scan.keep_photo: the photo stays where the owner leaves it, and another chat with the same one keeps its own', async (t) => {
  opened(t);
  const d = await pictureDaemon(t, [answers('No.'), answers('No.')], { joined: true });
  await withVault(d);
  const file = { ...d.eyes.picture({ text: CARD }), name: 'IMG_7.png' };
  await d.shows(await d.thread(), 'one', file);
  const first = messageWith(d, file.blob).id;
  await scan(d, { text: CARD, photo: { messageId: first, blob: file.blob, takeOut: false } });
  assert.equal(lies(d, file.blob), true);
  assert.equal(messageWith(d, file.blob).id, first);

  await d.shows(await d.thread(), 'two', file);
  await scan(d, { text: CARD, photo: { messageId: first, blob: file.blob, takeOut: true } });
  assert.equal(lies(d, file.blob), true, 'the second chat still shows it');
  assert.notEqual(messageWith(d, file.blob).id, first);
  await assert.rejects(scan(d, { text: CARD, photo: { messageId: first, blob: file.blob, takeOut: true } }), {
    code: 'conflict',
  });
  // The same card is one item, whatever it was read from.
  assert.equal(items(d).length, 1);
});

test('scan.one_way: a scan without a chat goes to its space, and nothing of it is kept beside the item', async (t) => {
  opened(t);
  const d = await pictureDaemon(t, [], { joined: true });
  const owner = await withVault(d);
  const done = await scan(d, { text: CARD, space: 'work' });
  const { item } = done['chip'] as { item: string };
  assert.equal(items(d)[0]?.['space'], 'work');
  assert.equal((await owner.open(item))['number'], NUMBER);
  assert.deepEqual(finds(NUMBER, await everywhere(d)), []);
  for (const bad of [
    { text: CARD, space: 'nowhere' },
    { text: ' \n ', space: 'work' },
  ])
    await assert.rejects(scan(d, bad), { code: 'invalid_argument' });
});

test('scan.off: with the switch off the vault takes no photo, and the line about one says what it always said', async (t) => {
  VAULT_SCAN.open = false;
  t.after(() => (VAULT_SCAN.open = true));
  const d = await pictureDaemon(t, [answers('No.')], { joined: true });
  await withVault(d);
  const { bytes, blob } = d.eyes.picture({ text: CARD });
  await d.shows(await d.thread(), 'Look', { bytes, name: 'IMG_7.png' });
  const [notice] = notices(d);
  assert.equal(notice?.body.opens, undefined);
  assert.match(notice?.body.text ?? '', /stays in the conversation until you delete it/);
  const photo = { messageId: messageWith(d, blob).id, blob, takeOut: true };
  await assert.rejects(scan(d, { text: CARD, photo }), { code: 'unsupported' });
  assert.equal(lies(d, blob), true);
});
