import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { fileNameInShort, staysOnDevice, titleInShort } from '../../src/vault/short.ts';
import { until } from '../support/scripted-client.ts';
import { vaultLab } from '../support/vault-lab.ts';

const none = (): boolean => false;
const title = (words: string): string => titleInShort(words, none, 200);
const file = (name: string): string => fileNameInShort(name, none, 255);
const unsent = (text: string, ...names: string[]): JsonObject => ({
  ...{ text, ranges: [] },
  attachments: names.map((name) => ({
    ...{ type: 'attachment', name, blob: '0'.repeat(64), mediaType: 'text/plain', size: 1 },
  })),
});

test('short: a value in a title is named and not kept', () => {
  const said = {
    'the wifi password is marmaladejar': 'the wifi password is a password',
    'card 4111 1111 1111 1111 exp 04/29': 'card a card exp 04/29',
    'The gate opens with 4471.': 'The gate opens with a code.',
    'your verification code is 402913': 'your verification code is a code',
  };
  for (const [words, short] of Object.entries(said)) {
    assert.equal(title(words), short);
    assert.equal(title(short), short, 'the short form is no find');
  }
  for (const words of ['', 'Trip to Rome in May 2027', 'New password for the bank?', 'Gate 44 opens at 9'])
    assert.equal(title(words), words);
  assert.equal(titleInShort('the pin is 4471 '.padEnd(200, 'x'), none, 200).length, 200);
  assert.equal(
    titleInShort('the gate code is 4471', (w) => w === '4471', 200),
    'the gate code is 4471',
  );
});

test('short: a value in the name of a file is found between its signs, and the ending stays', () => {
  const names = {
    'wifi_password_marmaladejar7.txt': 'wifi_password_a password.txt',
    // Such a value may have a `-` in it, so all that is joined to it goes.
    'wifi-password-is-Quokka99!.pdf': 'a password.pdf',
    'gate code 4471.jpg': 'gate code a code.jpg',
    '4111111111111111.png': 'a card.png',
    'card 4111-1111-1111-1111.tar.gz': 'card a card.tar.gz',
  };
  for (const [name, short] of Object.entries(names)) assert.equal(file(name), short);
  for (const name of [
    ...['IMG_20270104_101530.jpg', 'Screenshot 2027-01-04 at 10.15.30.png', 'invoice-2027-4471.pdf'],
    ...['door_code_instructions.pdf', '00000000-0000-4000-8000-000000000000.heic', 'README', '.gitignore'],
    ...['PXL_20270104_101530123.MP.jpg', 'signal-2027-01-04-101530.jpeg', 'password-reset-form.docx'],
  ])
    assert.equal(file(name), name);
});

test('short: text that is still being typed stays where it is, before its value is whole', () => {
  const text = 'the card is 4111 1111 1111 1111';
  for (let n = 'the card is 4111 1111 1111'.length; n <= text.length; n++)
    assert.ok(staysOnDevice(text.slice(0, n), [], none), text.slice(0, n));
  const login = 'netflix: sam@example.com / Trout77!x';
  for (let n = login.length - 2; n <= login.length; n++)
    assert.ok(staysOnDevice(login.slice(0, n), [], none), login.slice(0, n));
  assert.ok(staysOnDevice('here', ['wifi password marmaladejar7.txt'], none));
  for (const plain of ['', 'hello', `call +1${5550100} at 7:30`, 'did I change my password for the bank?'])
    assert.ok(!staysOnDevice(plain, ['a.pdf'], none), plain);
});

test('state.local_only: unsent text with a value is not stored, and what was there of it goes', async (t) => {
  const x = await vaultLab(t);
  const { phone, g } = x;
  const mac = await x.add('mac');
  const key = `unsent:${g.thread()}`;
  const value = 'marmaladejar';
  const text = `the wifi password is ${value}`;

  // Nothing was there: nothing is written, and no other device hears of it.
  const first = await phone.putState(key, unsent(text), 0);
  assert.deepEqual([first['rev'], first['value'], first['localOnly']], [0, null, true]);
  assert.deepEqual(g.host.store.ownerState({ key }), []);

  // A first half that was stored goes from the other device.
  await phone.putState(key, unsent('about the cabin'), 0);
  await mac.connect();
  await mac.readState(0);
  assert.deepEqual(mac.state()[key], unsent('about the cabin'));
  const next = await phone.putState(key, unsent(text), 1);
  assert.deepEqual([next['rev'], next['value'], next['localOnly']], [2, null, true]);
  await until(() => mac.state()[key] === null, 'the other device shows nothing');
  assert.deepEqual(await phone.putState(key, unsent(text), 1), next, 'a repeat after a lost answer');
  assert.deepEqual(await phone.putState(key, unsent(`${text} ok`), 2), next, 'more of it writes nothing');

  // Without the value it is synced as before.
  const plain = await phone.putState(key, unsent('about the cabin'), 2);
  assert.deepEqual([plain['rev'], plain['localOnly']], [3, undefined]);

  // It makes no item, and the value is nowhere.
  assert.deepEqual(x.items(), []);
  assert.equal(x.mac.vault.seals, 0);
  assert.ok(!JSON.stringify(g.host.store.ownerState({ after: 0 })).includes(value));
  assert.ok(!x.log().includes(value));
});

test('short: a thread and a file are stored under a name without its value', async (t) => {
  const x = await vaultLab(t);
  const { thread } = await x.phone.change('POST', '/threads', {
    ...{ bot: 'primary', space: 'personal', title: 'the wifi password is marmaladejar' },
  });
  assert.equal((thread as { title: string }).title, 'the wifi password is a password');
  const { bytes } = await x.phone.raw('POST', '/blobs', new Uint8Array(Buffer.from('a picture')), {
    headers: { 'content-type': 'image/png' },
  });
  const { sha256 } = JSON.parse(Buffer.from(bytes).toString()) as { sha256: string };
  const blocks = [
    { type: 'text', text: 'look', inputKind: 'typed' },
    {
      type: 'attachment',
      blob: sha256,
      name: 'gate code 4471.png',
      mediaType: 'image/png',
      size: 9,
      inputKind: 'attached',
    },
  ];
  const { messageId } = await x.phone.send((thread as { id: string }).id, 'look', { blocks });
  const [, file] = x.message(messageId as string).blocks;
  assert.equal(file?.type === 'attachment' ? file.name : '', 'gate code a code.png');
  assert.deepEqual(x.items(), []);
  const all = JSON.stringify(
    ['threads', 'messages', 'events', 'client_ops'].map((n) => x.g.rows(`SELECT * FROM ${n}`)),
  );
  for (const value of ['marmaladejar', '4471']) assert.ok(!all.includes(value));
  const blind = (path: string): string => createHash('sha256').update(`POST /v1${path}\n`).digest('hex');
  assert.deepEqual(
    x.g.rows('SELECT body_digest FROM client_ops ORDER BY rowid').map((r) => r['body_digest']),
    ['/threads', `/threads/${(thread as { id: string }).id}/messages`].map(blind),
    'no digest is kept of what held a value',
  );
});
