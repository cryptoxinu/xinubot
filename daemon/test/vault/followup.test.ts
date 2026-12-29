import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { recognise } from '../../src/vault/recognise.ts';
import { type VaultLab, chipsOf, vaultLab } from '../support/vault-lab.ts';
import { secretsAfter } from '../support/vault-read.ts';

/* Two messages, one after the other: what the first says decides how the second is read. */

/** Messages that say something of a secret, ask for one, or announce one, and do not wait for plain words. */
const BEFORE = [
  'i forgot my password',
  'what was the wifi password again?',
  'did you save my netflix login?',
  'code for the lockbox?',
  'can you change the password for the shared drive',
  'my bank wants a new password every month',
  'reminder: renew the gym membership',
  'the alarm went off again last night',
  'the door code is 4471',
  'wifi at the cabin: marmaladejar7',
  'my card is 4111 1111 1111 1111',
];
/** Messages of any day, short ones above all. */
const ORDINARY = [
  'cancel lunch',
  'ok thanks',
  'pizza',
  'tomorrow',
  'monday',
  'yes please',
  'no',
  'no worries',
  'sorry, wrong chat',
  'sorry wrong person',
  'actually forget it',
  'call Robin',
  'Lisbon',
  'no, monday',
  'sorry, tomorrow',
  'no, Berlin',
  'I meant dinner',
  '7:30',
  '20 minutes',
  '3 kg of flour',
  '$45',
  '2027',
  '15%',
  'at 6 then',
  'table for 4',
  'buy milk, eggs and bread',
  'dinner starts in 20',
  'lunch with a friend',
  'what’s the weather like?',
  'move the dentist to friday',
  'umbrella',
  'never mind',
  '👍',
];
test('intake.pairs: after a question or a remark an ordinary message stays one, and so it does after a value', () => {
  const wrong = BEFORE.flatMap((before) =>
    ORDINARY.flatMap((text) =>
      secretsAfter(text, before).map((f) => `${before} | ${text} => ${text.slice(f.start, f.end)}`),
    ),
  );
  assert.deepEqual(wrong, []);
});

test('intake.pairs: a number without a unit, a made-up value, and what the message before says will come are taken', () => {
  for (const [before, text, value] of [
    ['code for the lockbox?', '7731', '7731'],
    ['what was the wifi password again?', 'Trout77!x', 'Trout77!x'],
    ['the wifi password at the cabin is', 'marmaladejar', 'marmaladejar'],
    ['wifi password:', 'copper kettle lantern', 'copper kettle lantern'],
    ['here comes the door code', '2580', '2580'],
    ['the wifi password is marmaladejar', 'no it was marzipan', 'marzipan'],
    ['the wifi password is marmaladejar', 'no sorry, I meant marzipan', 'marzipan'],
    ['shed alarm code: 9034', 'no sorry, 9043', '9043'],
    // "No" is a short word for a number as well.
    ['the gate code is 55019944', 'no sorry, 55019977', '55019977'],
  ] as const) {
    const found = secretsAfter(text, before).map((f) => text.slice(f.start, f.end));
    assert.deepEqual(found, [value], `${before} | ${text}`);
  }
});

/** Where something is, or what it is called: each has figures in it and is no value. */
const POINTERS = [
  'https://help.shop.example/reset?id=4471',
  'https://example.com/articles/2026/12/reset-your-password',
  'http://192.0.2.7:8080/setup1',
  'www.example.org/help/page2',
  'support.example.com/kb/88213',
  'kim1990@example.org',
  'report-2026.pdf',
  'IMG_4471.jpeg',
  '~/notes/draft2.md',
];
const NUMBERED = ['@kim_1990', 'BA2490', 'RTX4090', '1Z999AA10123456784', 'RR123456785GB'];

test('intake.pointers: a link, a file, an address and the number of a thing are no value after a word of a password', () => {
  const taken = (befores: readonly string[], texts: readonly string[]): string[] =>
    befores.flatMap((before) =>
      texts.flatMap((text) => secretsAfter(text, before).map(() => `${before} | ${text}`)),
    );
  const asked = [
    'how do I reset my password?',
    'what was the wifi password again?',
    'i forgot my password',
    'code for the lockbox?',
    'the wifi password is marmaladejar',
  ];
  assert.deepEqual(taken(asked, [...POINTERS, ...NUMBERED]), []);
  assert.deepEqual(taken(['the wifi password at the cabin is', 'no sorry, I meant'], POINTERS), []);
});

/** Invented, and put together here so that no line of this file looks like a real one. */
const [TOKEN, WORD] = [['Zq81', 'LmPx', '92Rt'].join(''), ['Trout', '77x9'].join('')];
test('intake.pointers: a link that carries a value is taken, and so is a value that looks a little like one', () => {
  for (const [before, text, value] of [
    ['how do I reset my password?', `https://shop.example/reset?token=${TOKEN}`, TOKEN],
    ['i forgot my password', `https://sam:${WORD}@files.example/home`, WORD],
    ['what was the wifi password again?', 'Trout.77/x', 'Trout.77/x'],
    ['the code for the lockbox is', 'BA2490', 'BA2490'],
  ] as const) {
    const said = [undefined, before].map((b) => secretsAfter(text, b).map((f) => text.slice(f.start, f.end)));
    assert.ok(
      said[1]?.some((s) => s.includes(value)),
      `${before} | ${text}: ${said.join(' / ')}`,
    );
  }
});

test('intake.pointers: a link after a question about a password reaches the bot', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, 'how do I reset my password?');
  const [link = ''] = POINTERS;
  const { messageId } = await x.say(thread, link);
  assert.equal(x.text(messageId), link);
  assert.deepEqual(x.items(), []);
});

test('intake.pairs: a request after a remark about a password reaches the bot as it was typed', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, 'i forgot my password');
  const { messageId } = await x.say(thread, 'cancel lunch');
  assert.equal(x.text(messageId), 'cancel lunch');
  assert.deepEqual(x.items(), []);
});

const versions = (x: VaultLab): unknown[] => x.items().map((i) => [i.title, i.versions, i.fields()]);

test('intake.corrects: a correction is the next version of exactly the item before it, and Undo goes back', async (t) => {
  for (const said of [
    'no sorry, 9043',
    '9043 not 9034',
    'no sorry, the alarm code is 9043',
    'sorry, the alarm code is not 9034, it is 9043',
    'I meant 9043',
  ]) {
    const x = await vaultLab(t);
    const thread = x.g.thread();
    // Another item of the same kind is not touched.
    await x.say(x.g.thread(), 'the garage code is 5582');
    await x.say(thread, 'shed alarm code: 9034');
    const shed = x.items().find((i) => i.fields()['code'] === '9034');
    const { messageId } = await x.say(thread, said);
    assert.ok(!/90[34]{2}/.test(x.text(messageId)), said);
    const now = x.items().map((i) => [i.versions, i.version, i.fields()['code']]);
    assert.equal(now.length, 2, said);
    assert.deepEqual(
      now.toSorted(),
      [
        [[1], 1, '5582'],
        [[1, 2], 2, '9043'],
      ],
      said,
    );
    const [chip] = chipsOf(x, messageId);
    assert.equal(chip?.item, shed?.id);
    await x.phone.change('POST', `/vault/items/${chip?.item}/put-back`, { messageId });
    assert.equal(x.text(messageId), said);
    assert.deepEqual(
      x
        .items()
        .find((i) => i.id === shed?.id)
        ?.fields(),
      { code: '9034' },
      said,
    );
  }
});

test('intake.corrects: another thread, another thing and a later hour make their own item', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, 'shed alarm code: 9034');
  await x.say(x.g.thread(), 'no sorry, the alarm code is 9043');
  assert.equal(x.items().length, 2, 'another thread');
  await x.say(thread, 'shed alarm code: 9034');
  await x.say(thread, 'no sorry, the wifi password is marmaladejar');
  assert.equal(x.items().length, 3, 'another kind');
  await x.g.clock.advance(6 * 60_000);
  await x.say(thread, 'no sorry, the garage code is 5582');
  assert.equal(x.items().length, 4, 'six minutes later');
  assert.ok(
    x.items().every((i) => i.version === 1),
    JSON.stringify(versions(x)),
  );
});

test('intake.kept: a value alone on its line is free with the line before it, and nowhere else', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const text = 'gate code:\n4471';
  const { messageId } = await x.say(thread, text);
  const [chip] = chipsOf(x, messageId);
  await x.phone.change('POST', `/vault/items/${chip?.item}/put-back`, { messageId });
  assert.equal(x.text((await x.say(thread, text)).messageId), text, 'the same again');
  const other = await x.say(thread, 'my atm pin:\n4471');
  assert.ok(!x.text(other.messageId).includes('4471'), x.text(other.messageId));
});

test('intake.stand_in: brackets that somebody wrote never look like ours, however deep they are', async (t) => {
  const x = await vaultLab(t);
  for (const text of [
    '[vault: Netflix]',
    '[vault: [vault: Netflix]]',
    '[vault: a [vault: b [vault: Netflix]]]',
    '[removed: Netflix]',
    '[removed: [vault: Netflix]]',
  ]) {
    const { messageId } = await x.say(x.g.thread(), text);
    assert.doesNotMatch(x.text(messageId), /\[\s*(?:vault|removed)\s*:/i, text);
    assert.match(x.text(messageId), /Netflix/, text);
  }
});

const unsent = (text: string): JsonObject => ({ text, ranges: [], attachments: [] });
test('state.local_only: unsent text that only the message before it makes a value stays on the device', async (t) => {
  const x = await vaultLab(t);
  const put = async (before: string, text: string): Promise<boolean> => {
    const thread = x.g.thread();
    await x.say(thread, before);
    const { localOnly } = await x.phone.putState(`unsent:${thread}`, unsent(text), 0);
    return localOnly === true;
  };
  for (const [before, text] of [
    ['the wifi password at the cabin is', 'marmaladejar'],
    ['the wifi password at the cabin is', 'marmala'],
    ['code for the lockbox?', '77'],
    ['code for the lockbox?', '7731'],
    ['shed alarm code: 9034', 'no sorry, 90'],
  ] as const) {
    assert.deepEqual(recognise(text), [], 'by itself it is nothing');
    assert.equal(await put(before, text), true, `${before} | ${text}`);
  }
  for (const [before, text] of [
    ['i forgot my password', 'cancel lunch'],
    ['shed alarm code: 9034', 'and buy milk'],
    ['see you later', '7731'],
  ] as const)
    assert.equal(await put(before, text), false, `${before} | ${text}`);
});
