import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LossList } from '../../src/backup/loss-list.ts';
import { read } from '../../src/vault/lost.ts';
import { fakeModule } from '../support/fake-start.ts';
import { cards, says, twoModels } from '../support/two-models.ts';
import { vaultLab } from '../support/vault-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

test('lost.said: the forms that mean a lost device, and nothing that says more', () => {
  for (const [words, what, kind] of [
    ['I lost my phone', 'lost', 'phone'],
    ['I’ve lost my old iPhone.', 'lost', 'phone'],
    ['Help, my phone is gone! What should I do?', 'lost', 'phone'],
    ['Someone stole my laptop', 'lost', 'mac'],
    ['my MacBook was stolen', 'lost', 'mac'],
    ['I left my phone on the train', 'lost', 'phone'],
    ['I can’t find my other device anywhere', 'lost', null],
    ['What can somebody open with my old phone?', 'asks', 'phone'],
    ['what could a thief see on my lost MacBook', 'asks', 'mac'],
  ] as const)
    assert.deepEqual(read(words), { what, kind }, words);
  for (const words of [
    'I lost my phone, tell Anna that I am late',
    'I lost my keys',
    'Write a story: I lost my phone',
    'My phone is slow',
    'Anna lost her phone',
    'What can somebody do with my old car?',
  ])
    assert.equal(read(words), null, words);
});

const DEVICE = `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces,
  capabilities, last_seen_at, created_at, revoked_at) VALUES (?, ?, ?, 0, ?, 'x', ?, '[]', '[]', 0, ?, ?)`;
const [OLD, WORK, GONE] = ['A', 'B', 'C'].map((c) => `dev_0000000000000000000000000${c}`) as [
  string,
  string,
  string,
];
function add(d: WholeDaemon, id: string, name: string, kind: 'phone' | 'mac', isGone = false): void {
  d.store.tx((t) => {
    t.prepare(DEVICE).run([id, name, kind, isGone ? 'revoked' : 'enrolled', id, 1, isGone ? 2 : null]);
  });
}
/** Everything that a lost device could change. */
const rows = (d: WholeDaemon): string =>
  JSON.stringify([
    d.rows('SELECT id, state, revoked_at FROM devices WHERE id <> ? ORDER BY id', GONE),
    d.rows('SELECT * FROM approval_keys ORDER BY key_id'),
    d.rows('SELECT * FROM vault_keys'),
  ]);

test('lost.said: the sentence gives one notice with the device named; nothing is removed and no key changes', async (t) => {
  const d = await twoModels(t, [says('fake', 'Look in your coat.')]);
  add(d, OLD, 'Old iPhone', 'phone');
  add(d, WORK, 'Work Mac', 'mac');
  const before = rows(d);
  const talk = await d.thread();
  await d.ask(talk, 'I lost my phone');
  const [notice, ...more] = cards(d, 'notice', talk);
  assert.equal(more.length, 0);
  assert.deepEqual(notice?.body, {
    ...{ code: 'vault_lost_device', actions: ['open', 'ack'], opens: { place: 'lost_device', id: OLD } },
    text: 'Is “Old iPhone” the lost one? “Open” leads to where you remove it and give your vault a new key. Nothing has been changed yet.',
  });
  // Several could be meant: they are named, and none is picked.
  add(d, GONE, 'Second phone', 'phone');
  await d.ask(talk, 'My phone was stolen. What should I do?');
  const which = cards(d, 'notice', talk)[1]?.body;
  assert.match(which?.['text'] as string, /^Which one\? “Old iPhone” and “Second phone” are paired\./);
  assert.deepEqual(which?.['opens'], { place: 'lost_device' });
  assert.equal(rows(d), before);

  // With more in it, it is a message for the bot, and the bot has no tool that removes a device or changes a key.
  await d.ask(talk, 'I lost my phone, where do people find theirs?');
  assert.equal(cards(d, 'notice', talk).length, 2);
  d.script.check();
  const offered = d.script.seen.flatMap((x) => [...x.tools, ...x.head.map((h) => h.body)]).join(' ');
  assert.ok(offered.length > 1000);
  for (const word of ['revoke', 'vault_rekey', 'remove_device']) assert.ok(!offered.includes(word), word);
});

test('lost.said: what somebody can open with a device is answered from its rows', async (t) => {
  const d = await twoModels(t, []);
  const talk = await d.thread();
  const said = async (words: string): Promise<string> => {
    await d.ask(talk, words);
    return cards(d, 'notice', talk).at(-1)?.body['text'] as string;
  };
  assert.match(
    await said('What can somebody open with my old phone?'),
    /^No other phone of yours is paired here/,
  );
  add(d, GONE, 'Old iPhone', 'phone', true);
  const question = 'What could somebody see on my old phone?';
  assert.equal(await said(question), '“Old iPhone” is removed and opens nothing of your vault.');
  const key = (state: string, pub: string, generation: number): void =>
    d.store.tx((t) => {
      t.prepare(
        `INSERT INTO vault_keys (recipient, key_id, wrap, owner_pub, generation, state, created_at)
         VALUES (?, 'k', '', ?, ?, ?, 0)`,
      ).run([GONE, pub, generation, state]);
    });
  key('revoked', 'P', 1);
  assert.match(await said(question), /^“Old iPhone” is removed and gets nothing new\./);
  add(d, WORK, 'Work Mac', 'mac');
  assert.match(
    await said('What can someone open with my MacBook'),
    /^“Work Mac” opens nothing of your vault\./,
  );
  // The name of a device is written like a password, and is held back as none.
  assert.match(await said('What can someone open with my iPhone'), /^“Old iPhone” is removed/);
});

test('lost.printed: the page for a lost Mac names what that Mac can open, and never a value', async (t) => {
  const list = new LossList();
  const backup = fakeModule('backup', { wire: (h) => h.provide('lossList', list) });
  const x = await vaultLab(t, { modules: [backup] });
  await x.say(x.g.thread(), 'the wifi password at the cabin is quillmast7');
  const [item] = x.items();
  assert.ok(item);
  const named = [
    { step: 7, kind: 'vault', name: item.title, where: 'where you got it, or where it is used' },
  ];
  assert.deepEqual(list.list(), named, 'before the first Face ID the Mac opens it');
  await x.setUp();
  assert.deepEqual(list.list(), []);
  await x.choose(item.id, 'always');
  assert.deepEqual(list.list(), named);
  await x.choose(item.id, 'ask', null);
  assert.deepEqual(list.list(), []);
});
