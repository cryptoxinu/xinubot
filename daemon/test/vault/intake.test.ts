import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { CASES } from '../../../evals/vault-intake/corpus.ts';
import { CHECK_CASES } from '../../../evals/vault-intake/corpus-check.ts';
import { PatternRedactor, secretsIn } from '../../src/redact/pattern-redactor.ts';
import { put } from '../../src/vault/chip.ts';
import { gather } from '../../src/vault/gather.ts';
import { recognise, signInCodes } from '../../src/vault/recognise.ts';
import { Refused } from '../support/scripted-client.ts';
import { randomFrom } from '../support/temp-store.ts';
import { chipsOf, vaultLab } from '../support/vault-lab.ts';

const refusedAs = (code: string) => (e: unknown) => e instanceof Refused && e.code === code;

/** A text after steps 1 to 3, as `take` cuts it. */
function cleaned(text: string): string {
  const cuts = [
    ...gather([text], [recognise(text)])
      .flatMap((g) => g.places)
      .map(({ start, end }) => ({ start, end, text: '[vault: Item]' })),
  ];
  const codes = signInCodes(text)
    .filter((c) => !cuts.some((p) => p.start < c.end && c.start < p.end))
    .map((c) => ({ ...c, text: '[removed: one_time_code]' }));
  return put(text, [...cuts, ...codes], []).text;
}

test('intake.net_clean: after the take the redactor finds nothing, in any set and in 10,000 texts made of them', () => {
  const all = [...CASES, ...CHECK_CASES].map((c) => c.text);
  const random = randomFrom(80);
  const pick = (list: readonly string[]): string => list[random(list.length)] ?? '';
  const joins = [' ', '\n', '. ', ', ', ' / ', ' and ', '; ', ''];
  const made = Array.from({ length: 10_000 }, () => {
    const parts = Array.from({ length: 1 + random(3) }, () => {
      const text = pick(all);
      // Whole, or cut somewhere.
      return random(3) === 0 ? text.slice(random(text.length)) : text;
    });
    return parts.reduce((a, b) => a + pick(joins) + b);
  });
  for (const text of [...all, ...made]) {
    const out = cleaned(text);
    assert.deepEqual(secretsIn(out), [], JSON.stringify([text, out]));
  }
});

test('intake: a value goes into the vault before the message is stored, and the message says where it is', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const { messageId } = await x.say(thread, 'my netflix login is sam@example.com / Trout77!x ok?');
  assert.equal(x.text(messageId), 'my netflix login is [vault: Netflix, sam@example.com] ok?');
  const [item, ...more] = x.items();
  assert.equal(more.length, 0);
  assert.deepEqual(item?.fields(), { password: 'Trout77!x', user: 'sam@example.com' });
  assert.deepEqual([item?.kind, item?.title, item?.state], ['login', 'Netflix', 'provisional']);
  const chip = { item: item?.id, kind: 'login', title: 'Netflix', hint: { user: 'sam@example.com' } };
  assert.deepEqual(chipsOf(x, messageId), [chip]);
  const [block] = x.message(messageId).blocks as [Extract<MessageBlock, { type: 'text' }>];
  const [range] = block.ranges ?? [];
  assert.deepEqual([range?.kind, range?.item], ['vault', item?.id]);
  assert.equal(block.text.slice(range?.start, range?.end), '[vault: Netflix, sam@example.com]');
  assert.deepEqual((await x.shown()).find((m) => m.id === messageId)?.chips, [chip]);
  assert.ok(!x.database().includes('Trout77'));
  assert.ok(!x.log().includes('Trout77'));
  const rows = x.g.audit.entries.filter((e) => e.kind === 'vault');
  assert.deepEqual(rows, [
    { kind: 'vault', body: { item: item?.id, kind: 'login', by: 'pair', what: 'new', version: 1 } },
  ]);
});

test('intake: a code of a sign-in is taken out and not kept, and a door code is kept', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const { messageId } = await x.say(thread, 'your verification code is 482913');
  assert.equal(x.text(messageId), 'your verification code is [removed: one_time_code]');
  assert.deepEqual(x.items(), []);
  const door = await x.say(thread, 'the door code is 482913');
  assert.equal(x.text(door.messageId), 'the door code is [vault: Door code]');
  const health = await x.phone.call('GET', '/health');
  assert.match(JSON.stringify(health), /"vault\.intake"[^}]*sealed 1, failed 0, missed 0, codes 1/);
});

test('intake: a client cannot say itself where the vault stands, and what was copied stays copied', async (t) => {
  const x = await vaultLab(t);
  const text = 'the door code is 4471 and copied words';
  const blocks = [
    {
      ...{ type: 'text', text, inputKind: 'typed' },
      ranges: [
        { start: 0, end: 3, kind: 'kept_plain' },
        { start: 4, end: 8, kind: 'vault', item: `itm_${'0'.repeat(26)}` },
        { start: 26, end: 38, kind: 'pasted' },
      ],
    },
  ];
  const { messageId } = (await x.phone.send(x.g.thread(), '', { blocks: blocks as never })) as {
    messageId: string;
  };
  const [block] = x.message(messageId).blocks as [Extract<MessageBlock, { type: 'text' }>];
  assert.deepEqual(
    block.ranges?.map((r) => [r.kind, block.text.slice(r.start, r.end)]),
    [
      ['vault', '[vault: Door code]'],
      ['pasted', 'copied words'],
    ],
  );
});

test('intake.no_helper: with Xinu Host away a message with a find waits on the device, any other goes through', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  x.mac.exit();
  await assert.rejects(x.say(thread, 'the door code is 4471'), refusedAs('vault_unavailable'));
  assert.equal(x.phone.outbox().length, 1);
  assert.equal(x.g.rows('SELECT id FROM messages').length, 0);
  assert.deepEqual(x.items(), []);
  const { messageId } = await x.say(thread, 'what is the weather?');
  assert.equal(x.text(messageId), 'what is the weather?');
});

test('intake.net_refuses: what the recogniser missed the store refuses, and it is kept as a note', async (t) => {
  const x = await vaultLab(t, { recognise: () => [] });
  const key = `sk-ant-api03-${'a1B2'.repeat(20)}`;
  const { messageId } = await x.say(x.g.thread(), `use ${key} for it`);
  assert.equal(x.text(messageId), 'use [vault: Note] for it');
  const [item] = x.items();
  assert.equal(item?.kind, 'note');
  assert.deepEqual(item?.fields(), { text: key });
  assert.ok(!x.database().includes(key));
});

test('intake: a request that is sent again gets its first answer, and its digest says nothing of a value', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const body = {
    clientOpId: 'one',
    blocks: [{ type: 'text', text: 'the door code is 4471', inputKind: 'typed' }],
  };
  const first = await x.phone.call('POST', `/threads/${thread}/messages`, body);
  assert.deepEqual(await x.phone.call('POST', `/threads/${thread}/messages`, body), first);
  assert.equal(x.items().length, 1);
  const digest = (id: string): unknown =>
    x.g.rows('SELECT body_digest FROM client_ops WHERE client_op_id = ?', id)[0]?.['body_digest'];
  const other = {
    clientOpId: 'two',
    blocks: [{ type: 'text', text: 'the door code is 9082', inputKind: 'typed' }],
  };
  await x.phone.call('POST', `/threads/${thread}/messages`, other);
  // The same for two values: nobody can try the ten thousand codes there are against it.
  assert.equal(digest('one'), digest('two'));
});

test('item.versions: the same again is no version, a new password is one, and ten are kept', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const login = (n: number): Promise<{ messageId: string }> =>
    x.say(thread, `netflix sam@example.com / Trout77!x${n}`);
  await login(0);
  await login(0);
  let [item, ...more] = x.items();
  assert.deepEqual([item?.versions, more.length], [[1], 0]);
  await x.say(thread, 'I changed my netflix password to Salmon88!y');
  [item, ...more] = x.items();
  assert.deepEqual([item?.versions, more.length], [[1, 2], 0]);
  assert.deepEqual(item?.fields(), { password: 'Salmon88!y', user: 'sam@example.com' });
  for (let n = 1; n <= 10; n++) await login(n);
  [item, ...more] = x.items();
  assert.equal(more.length, 0);
  assert.deepEqual(item?.versions, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(item?.fields()['password'], 'Trout77!x10');
  // Another person at the same site, and the same password at another one, are other items.
  await x.say(thread, 'netflix dana@example.com / Trout77!x10');
  await x.say(thread, 'hulu sam@example.com / Trout77!x10');
  assert.equal(x.items().length, 3);
});

test('item.versions: for an item that this Mac cannot open the value waits as a pending version', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, 'netflix sam@example.com / Trout77!x');
  x.mac.vault.owner = Buffer.alloc(32, 7);
  await x.g.host.port('vault').settle();
  const { messageId } = await x.say(thread, 'netflix sam@example.com / Trout77!x');
  const [item, ...more] = x.items();
  assert.deepEqual([item?.state, item?.version, item?.versions, more.length], ['pending_same', 1, [1, 2], 0]);
  assert.equal(x.text(messageId), 'netflix [vault: Netflix, sam@example.com]');
});

test('provisional: sealed to the Mac before there is a key of the owner, and to the owner alone after it', async (t) => {
  const x = await vaultLab(t);
  await x.say(x.g.thread(), 'the door code is 4471');
  const wraps = (): unknown[] => x.g.rows('SELECT host_wrap FROM vault_versions').map((r) => r['host_wrap']);
  assert.equal(x.items()[0]?.state, 'provisional');
  assert.notEqual(wraps()[0], null);
  await x.g.host.port('vault').settle();
  assert.equal(x.items()[0]?.state, 'provisional');
  x.mac.vault.owner = Buffer.alloc(32, 7);
  // A start does it as well, should the daemon have been away when the owner's key came.
  await x.g.restart();
  await x.g.host.settled(['vault']);
  assert.equal(x.items()[0]?.state, 'in_force');
  assert.deepEqual(wraps(), [null]);
  assert.deepEqual(x.items()[0]?.fields(), { code: '4471' });
});

test('intake: the site of the thread names a login that has no name of its own', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, 'please open https://shop.example.com/cart');
  await x.say(thread, 'sam@example.org / Trout77!x');
  const [item] = x.items();
  assert.equal(item?.title, 'shop.example.com');
  const [row] = x.g.rows('SELECT places FROM vault_items');
  assert.equal(row?.['places'], '[{"kind":"site","origin":"https://shop.example.com"}]');
});

test('intake: what the owner once put back is not taken again', () => {
  const redactor = new PatternRedactor();
  redactor.keep('Trout77!x');
  assert.ok(redactor.isKept('Trout77!x'));
  assert.ok(redactor.isKept('Trout77!x.'));
  assert.ok(!redactor.isKept('Trout77!xy'));
});
