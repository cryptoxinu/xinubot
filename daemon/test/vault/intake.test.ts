import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { MessageBlock } from '@xinu/proto';
import { CASES } from '../../../evals/vault-intake/corpus.ts';
import { CHECK_CASES } from '../../../evals/vault-intake/corpus-check.ts';
import { secretsIn } from '../../src/redact/pattern-redactor.ts';
import { put } from '../../src/redact/edits.ts';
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
    { kind: 'vault', body: { item: item?.id, kind: 'login', by: 'word', what: 'new', version: 1 } },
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

test('intake.stand_in: a stand-in that somebody wrote is no stand-in, and what it says is read', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const plain = await x.say(thread, 'it says [vault: Netflix] and [ Vault : x] there');
  assert.equal(x.text(plain.messageId), 'it says (vault: Netflix) and ( Vault : x) there');
  const { messageId } = await x.say(thread, 'see [vault: the door code is 4471]');
  assert.match(x.text(messageId), /^see \(vault: the door code is \[vault: [^\]]+\]\)$/);
  assert.deepEqual(x.items()[0]?.fields(), { code: '4471' });
});

test('intake.lasting: a code to sign in that stays the same is kept, one that is good once is not', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  for (const [n, text] of [
    'the login code for the office copier is 8812',
    'the code to sign in to the clinic kiosk is 550719',
    'login code 402913',
  ].entries()) {
    const { messageId } = await x.say(thread, text);
    assert.match(x.text(messageId), /\[vault: /, text);
    assert.equal(x.items().length, n + 1, text);
  }
  for (const text of [
    'your verification code is 402913',
    'login code 402914, it expires in ten minutes',
    'they texted me the login code 402915',
    'dein Einmalcode ist 402916',
  ]) {
    const { messageId } = await x.say(thread, text);
    assert.match(x.text(messageId), /\[removed: one_time_code\]/, text);
  }
  assert.equal(x.items().length, 3);
});

test('intake.net_stays: a later try keeps what the net found once', async (t) => {
  const x = await vaultLab(t, { recognise: () => [] });
  const thread = x.g.thread();
  const blocks = [{ type: 'text', text: 'the ladder is behind the shed', inputKind: 'typed' }];
  await x.phone.change('POST', '/vault/save', { message: { threadId: thread, blocks } });
  const { vault } = x.mac;
  const seal = vault.seal.bind(vault);
  let moved = false;
  // The second try, which asks the net, meets a vault that changed meanwhile.
  vault.seal = (p) => {
    if (!moved)
      x.g.host.store.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO vault_versions SELECT item_id, version + 1, envelope, host_wrap, blob, fields, hint, plain,
               created_at, offered FROM vault_versions`,
          )
          .run([]),
      );
    moved = true;
    return seal(p);
  };
  const key = `sk-ant-api03-${'a1B2'.repeat(20)}`;
  const { messageId } = await x.say(thread, `use ${key} for it`);
  assert.ok(moved);
  assert.equal(x.text(messageId), 'use [vault: Note] for it');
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
    x.say(thread, `netflix.com sam@example.com / Trout77!x${n}`);
  await login(0);
  await login(0);
  let [item, ...more] = x.items();
  assert.deepEqual([item?.versions, more.length], [[1], 0]);
  await x.say(thread, 'I changed my netflix.com password to Salmon88!y');
  [item, ...more] = x.items();
  assert.deepEqual([item?.versions, more.length], [[1, 2], 0]);
  assert.deepEqual(item?.fields(), { password: 'Salmon88!y', user: 'sam@example.com' });
  for (let n = 1; n <= 10; n++) await login(n);
  [item, ...more] = x.items();
  assert.equal(more.length, 0);
  // Each of the twelve is still named by its message.
  assert.deepEqual(item?.versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const mine = { site: 'https://netflix.com', user: 'sam@example.com' };
  const [row] = x.g.rows('SELECT places, plain FROM vault_items');
  assert.deepEqual(JSON.parse(String(row?.['places'])), [{ kind: 'site', origin: mine.site }]);
  assert.deepEqual(JSON.parse(String(row?.['plain'])), { user: mine.user });
  // Once no message names them, ten stay.
  x.g.host.store.tx((tx) => tx.prepare('DELETE FROM vault_takes WHERE version < 12').run([]));
  await login(11);
  assert.deepEqual(x.items()[0]?.versions, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.equal(x.items()[0]?.fields()['password'], 'Trout77!x11');
  // Another person at the same site, and the same password at another one, are other items.
  await x.say(thread, 'netflix.com dana@example.com / Trout77!x11');
  await x.say(thread, 'hulu.com sam@example.com / Trout77!x11');
  assert.equal(x.items().length, 3);
});

test('item.separate: without a site, a network or a user in the message each value is an item of its own', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const said: [messageId: string, text: string][] = [];
  const say = async (text: string): Promise<void> => {
    said.push([(await x.say(thread, text)).messageId, text]);
  };
  await say('the wifi password is marmaladejar');
  for (let n = 0; n < 11; n++) await say(`the wifi password is heron-quill-${n}7`);
  for (const name of ['the printer shop', 'the ski club', 'the choir'])
    await say(`for ${name} use my email and password Trout77!${name.length}`);
  await say('I changed my netflix password to Salmon88!y');
  await say('my netflix password is Salmon99!z');
  const items = x.items();
  assert.equal(items.length, said.length);
  assert.ok(items.every((i) => i.versions.length === 1));
  // Nothing is lost: each comes back to its own message.
  for (const [messageId, text] of said) {
    assert.notEqual(x.text(messageId), text);
    for (const { item } of chipsOf(x, messageId))
      await x.phone.change('POST', `/vault/items/${item}/put-back`, { messageId });
    assert.equal(x.text(messageId), text);
  }
});

test('item.separate: a network that is named has one item, and a user is one only with the same name of a place', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, 'wifi: BlueHeron / trout-lake-77');
  await x.say(thread, 'wifi: BlueHeron / trout-lake-88');
  await x.say(thread, 'wifi: RedHeron / trout-lake-99');
  assert.deepEqual(
    x
      .items()
      .map((i) => i.versions)
      .sort((a, b) => b.length - a.length),
    [[1, 2], [1]],
  );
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

test('provisional: what this Mac cannot open is left out, health says so, and everything else is sealed', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  // More than one call takes, with the foreign ones in the first and in the last.
  for (let n = 10; n < 23; n++) await x.say(thread, `the code for locker ${n}a is 44${n}`);
  const ids = x.items().map((i) => i.id);
  assert.equal(ids.length, 13);
  const foreign = [ids[0], ids[1], ids[12]];
  x.g.host.store.tx((t) => {
    for (const id of foreign)
      t.prepare(
        "UPDATE vault_versions SET envelope = json_set(envelope, '$.installation', ?) WHERE item_id = ?",
      ).run(['A'.repeat(22), id ?? '']);
  });
  x.mac.vault.owner = Buffer.alloc(32, 7);
  const settle = (): Promise<void> => x.g.host.port('vault').settle();
  const states = (): unknown[] => x.items().map((i) => [i.id, i.state]);
  const told = (): unknown[] =>
    x.g
      .rows("SELECT payload FROM events WHERE type = 'health.changed' ORDER BY seq")
      .map((e) => JSON.parse(String(e['payload'])) as JsonObject)
      .filter((p) => p['component'] === 'vault')
      .map((p) => [p['state'], p['detail']]);
  await settle();
  const expected = ids.map((id) => [id, foreign.includes(id) ? 'provisional' : 'in_force']);
  assert.deepEqual(states(), expected);
  assert.deepEqual(told(), [
    [
      'degraded',
      '3 items of the vault cannot be opened on this Mac, so I left them as they are. This happens after a backup of another Mac was read back.',
    ],
  ]);
  await settle();
  assert.equal(told().length, 1, 'told once');
  assert.deepEqual(states(), expected);
  // Once it can be opened, the next start seals it and health is well again.
  x.g.host.store.tx((t) =>
    t
      .prepare(
        "UPDATE vault_versions SET envelope = json_set(envelope, '$.installation', ?) WHERE host_wrap IS NOT NULL",
      )
      .run([x.mac.vault.installation]),
  );
  await settle();
  assert.ok(x.items().every((i) => i.state === 'in_force'));
  assert.deepEqual(told().at(-1), ['ok', undefined]);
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

test("intake.second_message: it is read with the owner's one before it, in this thread and for five minutes", async (t) => {
  const x = await vaultLab(t);
  const after = async (first: string, second: string, thread = x.g.thread()): Promise<string> => {
    await x.say(thread, first);
    return x.text((await x.say(thread, second)).messageId);
  };
  assert.equal(await after('the wifi password at the cabin is', 'marmaladejar'), '[vault: Cabin]');
  assert.equal(await after('shed alarm code: 9034', 'no sorry, 9043'), 'no sorry, [vault: Shed alarm code]');
  assert.equal(await after('here comes the code for the back door', '2580#'), '[vault: Back door]');
  // What nothing before it speaks of stays, and so does a remark.
  for (const [first, second] of [
    ['see you at the station', '4471'],
    ['the garage code is 4471', 'ok sounds good'],
    ['the garage code is 4471', '1200 people came'],
    ['the wifi password is trout-lake-77', 'actually it is raining'],
  ] as const)
    assert.equal(await after(first, second), second);
  // Another thread says nothing of this one.
  await x.say(x.g.thread(), 'the wifi password at the cabin is');
  const other = x.g.thread();
  assert.equal(x.text((await x.say(other, 'marmaladejar')).messageId), 'marmaladejar');
});

test('intake.second_message: after five minutes, or once its value was put back, the one before says nothing', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, 'the wifi password at the cabin is');
  await x.g.clock.advance(5 * 60_000 + 1);
  assert.equal(x.text((await x.say(thread, 'marmaladejar')).messageId), 'marmaladejar');

  const next = x.g.thread();
  await x.say(next, 'the garage code is 8830');
  const first = await x.say(next, 'the shed code is 4471');
  const item = chipsOf(x, first.messageId)[0]?.item ?? '';
  await x.phone.change('POST', `/vault/items/${item}/put-back`, { messageId: first.messageId });
  assert.equal(x.text((await x.say(next, 'no, 4417')).messageId), 'no, 4417');
  // It puts nothing right that was said before that one (GA-31).
  const garage = x.items().find((i) => i.title.includes('arage'));
  assert.deepEqual([garage?.versions.length, garage?.fields()['code']], [1, '8830']);
});
