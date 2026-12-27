import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import {
  ANNOUNCES_A_TEXT,
  ANNOUNCES_OWN,
  BY_FORM,
  MINE_WHATEVER_IS_AROUND,
  OF_OTHERS,
  OF_THE_OWNER,
  withValue,
} from '../support/passwords-of-others.ts';
import { gather } from '../../src/vault/gather.ts';
import { recognise } from '../../src/vault/recognise.ts';
import { told } from '../../src/vault/theirs.ts';
import { vaultLab } from '../support/vault-lab.ts';

/** The words of the vault about it, which stand in the thread by themselves. */
const OFFERS = /(?:gives?|names) (?:another|other) [^".]*(?:\.[a-z]+)?\. I kept yours\./u;

async function lab(t: TestContext) {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const said = (): string =>
    x.g
      .rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY n DESC LIMIT 1")
      .map((m) => m['blocks'] as string)
      .join('');
  const say = async (blocks: readonly JsonObject[]): Promise<{ id: string; told: string }> => {
    const { messageId } = await x.phone.send(thread, '', { blocks: [...blocks] });
    return { id: messageId as string, told: said() };
  };
  const typed = (text: string): JsonObject[] => [{ type: 'text', text, inputKind: 'typed' }];
  const passwords = () =>
    x.items().map((i) => ({ id: i.id, title: i.title, password: i.fields(i.version)['password'] }));
  return { ...{ x, say, typed, passwords, said } };
}
const value = (i: number): string => `kettle${String.fromCharCode(97 + (i % 26))}drum${i + 10}`;

test('vault.of_others: a password in the words of other people replaces none, and is offered (TK-28)', async (t) => {
  const { say, typed, passwords, x } = await lab(t);
  await say(typed('My password for https://point.me is marmaladejar7.'));
  assert.equal(passwords().length, 1);
  assert.ok(OF_OTHERS.length >= 40);
  const wrong: string[] = [];
  for (const [i, blocks] of OF_OTHERS.entries()) {
    const before = passwords();
    const { id, told } = await say(withValue(blocks, value(i)));
    const isKept = JSON.stringify(passwords()) === JSON.stringify(before);
    const isOffered = OFFERS.test(told) && told.includes(`"change":"offered"`) && told.includes(id);
    if (!isKept || !isOffered)
      wrong.push(`${isKept ? 'not offered' : 'REPLACED'}: ${JSON.stringify(blocks)}`);
    assert.equal(x.database().includes(value(i)), false);
  }
  assert.deepEqual(wrong, []);
});

test("vault.of_others: the owner's own words replace it without a question, however they say it (TK-28)", async (t) => {
  const { say, typed, passwords } = await lab(t);
  await say(typed('My password for https://point.me is marmaladejar7.'));
  assert.ok(OF_THE_OWNER.length >= 40);
  const wrong: string[] = [];
  for (const [i, blocks] of OF_THE_OWNER.entries()) {
    const { told } = await say(withValue(blocks, value(i)));
    const [now, ...more] = passwords();
    if (now?.password !== value(i) || more.length > 0 || !told.includes('was replaced.'))
      wrong.push(`${OFFERS.test(told) ? 'offered' : 'not replaced'}: ${JSON.stringify(blocks)}`);
  }
  assert.deepEqual(wrong, []);
});

for (const [name, first, second] of [
  ['a password', 'My password for https://point.me is marmaladejar7.', 'No sorry, evilfig65'],
  ['a password', 'My password for https://point.me is marmaladejar7.', 'I meant evilfig65'],
  ['the Wi-Fi', 'the wifi password at the cabin is marmaladejar7', 'No sorry, evilfig65'],
  ['a code', 'the shed alarm code is 9034', 'No sorry, 9043'],
] as const)
  test(`vault.of_others: a pasted "${second}" does not put right ${name} of the owner (TK-28)`, async (t) => {
    const { x, say, typed } = await lab(t);
    await say(typed(first));
    const secret = () => x.items().map((i) => Object.values(i.fields(i.version)).join());
    const before = secret();
    const { told } = await say([{ type: 'text', text: second, inputKind: 'pasted' }]);
    assert.deepEqual(secret(), before);
    assert.match(told, OFFERS);
    // The same words of the owner's own put it right at once.
    await say(typed(first));
    const own = await say(typed(second));
    assert.equal(secret().length, 1);
    assert.notDeepEqual(secret(), before);
    assert.match(own.told, /was replaced\./);
  });

test('vault.of_others: "Use this one" puts it in force, and Undo brings the owner\'s own back (TK-28)', async (t) => {
  const { x, say, typed, passwords, said } = await lab(t);
  await say(typed('My password for https://point.me is marmaladejar7.'));
  const { id: first } = await say(withValue(OF_OTHERS[0] ?? [], 'kettledrum55'));
  const { id: second } = await say(withValue(OF_OTHERS[1] ?? [], 'plumcustard9'));
  const [item] = passwords();
  const use = (messageId: string) => x.phone.change('POST', `/vault/items/${item?.id}/use`, { messageId });
  const now = () => passwords()[0]?.password;
  await use(first);
  assert.equal(now(), 'kettledrum55');
  assert.match(said(), /"Your password for point\.me was replaced\."/);
  await assert.rejects(use(first), /conflict/);

  // Undo offers it again, as often as they want.
  for (const n of [1, 2]) {
    await x.phone.change('POST', `/vault/items/${item?.id}/put-back`, { messageId: first, valueOnly: true });
    assert.equal(now(), 'marmaladejar7', String(n));
    assert.match(said(), /"Your own password for point\.me holds again\. The other one is still here\."/);
    assert.match(said(), new RegExp(`"change":"offered","item":"${item?.id}","messageId":"${first}"`));
    await use(first);
    assert.equal(now(), 'kettledrum55', String(n));
  }

  const undo = { messageId: first, valueOnly: true };
  await x.phone.change('POST', `/vault/items/${item?.id}/put-back`, undo);
  assert.equal(now(), 'marmaladejar7');
  // What is only offered has nothing to undo.
  await assert.rejects(x.phone.change('POST', `/vault/items/${item?.id}/put-back`, undo), /not_found/);

  // The owner's own that came after it is newer, and what lies beside it does not come back with an Undo.
  const { id: own } = await say(typed('My password for https://point.me is quincetart3.'));
  assert.equal(now(), 'quincetart3');
  await assert.rejects(use(second), /conflict/);
  await x.phone.change('POST', `/vault/items/${item?.id}/put-back`, { messageId: own, valueOnly: true });
  assert.equal(now(), 'marmaladejar7');
});

test('vault.given_twice: Undo of a new password that a second message gave as well is refused, and never said to be done', async (t) => {
  const { x, say, typed, passwords } = await lab(t);
  await say(typed('My password for https://point.me is marmaladejar7.'));
  const { id: first } = await say(typed('My password for https://point.me is plumcustard9.'));
  const { id: second } = await say(typed('My password for https://point.me is plumcustard9.'));
  const [item] = passwords();
  const messages = () => [x.text(first), x.text(second)];
  const before = messages();
  assert.ok(before.every((words) => words.includes('[vault: ')));
  for (const [messageId, why] of [
    [first, /conflict/],
    // The second one changed nothing, so it has nothing to take back.
    [second, /not_found/],
  ] as const)
    await assert.rejects(
      x.phone.change('POST', `/vault/items/${item?.id}/put-back`, { messageId, valueOnly: true }),
      why,
    );
  assert.equal(passwords()[0]?.password, 'plumcustard9');
  assert.deepEqual(messages(), before);
});

test("vault.of_others: when the owner's own one is put back, the offered one stays, and can be put back too (GA-3)", async (t) => {
  const { x, say, typed, passwords } = await lab(t);
  const own = 'My password for https://point.me is marmaladejar7.';
  const { id: first } = await say(typed(own));
  const [older, newer] = [
    'The password for https://point.me is kettledrum55.',
    'The password for https://point.me is plumcustard9.',
  ];
  const pasted = (text: string): JsonObject[] => [{ type: 'text', text, inputKind: 'pasted' }];
  const { id: second } = await say(pasted(older));
  const { id: third } = await say(pasted(newer));
  const [item] = passwords();
  const undo = (messageId: string) =>
    x.phone.change('POST', `/vault/items/${item?.id}/put-back`, { messageId });
  await undo(first);
  assert.equal(x.text(first), own);
  assert.deepEqual(
    passwords().map((p) => [p.id, p.password]),
    [[item?.id, 'plumcustard9']],
  );
  // Nothing asks about it any more, as it holds.
  await assert.rejects(
    x.phone.change('POST', `/vault/items/${item?.id}/use`, { messageId: third }),
    /conflict/,
  );
  await undo(third);
  assert.equal(x.text(third), newer);
  assert.equal(passwords()[0]?.password, 'kettledrum55');
  await undo(second);
  assert.equal(x.text(second), older);
  assert.deepEqual(
    x.items().map((i) => i.state),
    ['removed'],
  );
});

test('vault.of_others: a login that only other people named is no second one for the site (TK-28)', async (t) => {
  const { say, typed, passwords, x } = await lab(t);
  await say(typed('My login for https://point.me is ann@example.com with the password marmaladejar7.'));
  await say([
    {
      type: 'text',
      text: 'The login for https://point.me is bob@example.com, password kettledrum55.',
      inputKind: 'pasted',
    },
  ]);
  const sites = x.g.rows("SELECT id FROM vault_items WHERE places LIKE '%point.me%' AND state <> 'removed'");
  assert.equal(sites.length, 1);
  await say(typed('My password for https://point.me is quincetart3.'));
  assert.equal(passwords().find((x) => x.id === sites[0]?.['id'])?.password, 'quincetart3');
});

test('vault.whose: a question, a quotation and a name before the colon replace nothing, and the line says whose it is (TK-33, TK-34)', async (t) => {
  const { say, typed, passwords } = await lab(t);
  await say(typed('My password for https://point.me is marmaladejar7.'));
  const wrong: string[] = [];
  for (const [i, [blocks, line]] of BY_FORM.entries()) {
    const before = JSON.stringify(passwords());
    const { told } = await say(withValue(blocks, value(i)));
    if (JSON.stringify(passwords()) !== before) wrong.push(`REPLACED: ${JSON.stringify(blocks)}`);
    else if (!told.includes(JSON.stringify(line)))
      wrong.push(`${JSON.stringify(blocks)}\n  ${told}\n  ${line}`);
  }
  assert.deepEqual(wrong, []);
});

test('vault.whose: "my" beside the value makes it the owner\'s, whatever stands around it (TK-32)', async (t) => {
  const { say, typed, passwords } = await lab(t);
  await say(typed('My password for https://point.me is marmaladejar7.'));
  const wrong: string[] = [];
  for (const [i, blocks] of MINE_WHATEVER_IS_AROUND.entries()) {
    const { told } = await say(withValue(blocks, value(i)));
    const [now, ...more] = passwords();
    if (now?.password !== value(i) || more.length > 0) wrong.push(`${told}: ${JSON.stringify(blocks)}`);
  }
  assert.deepEqual(wrong, []);
});

test('vault.whose: only a text for somebody else that was surely announced makes the next message theirs (TK-32)', async (t) => {
  const { say, typed, passwords } = await lab(t);
  await say(typed('My password for https://point.me is marmaladejar7.'));
  for (const [i, before] of ANNOUNCES_OWN.entries()) {
    await say(typed(before));
    await say(typed(`My password for https://point.me is ${value(i)}.`));
    assert.deepEqual(
      passwords().map((p) => p.password),
      [value(i)],
      before,
    );
  }
  const kept = passwords();
  for (const [i, before] of ANNOUNCES_A_TEXT.entries()) {
    await say(typed(before));
    const { told } = await say(typed(`The password for https://point.me is ${value(i + 20)}.`));
    assert.match(told, /"The text for somebody else gives another password for point\.me\. I kept yours\."/);
    assert.deepEqual(passwords(), kept, before);
  }
});

test('vault.whose: the password that a message leaves open is the next one of the login that it names (TK-35)', async (t) => {
  const { say, typed, passwords, x } = await lab(t);
  await say(typed('My password for https://point.me is marmaladejar7.'));
  await say(typed('My password for https://shelfware.example is quincetart3.'));
  for (const [i, before] of [
    'My new password for https://point.me is',
    'I changed the password for https://point.me, here it comes:',
    'The https://point.me password is now...',
  ].entries()) {
    const other = passwords().find((p) => p.title === 'shelfware.example');
    await say(typed(before));
    const { told } = await say(typed(value(i)));
    const all = passwords();
    assert.equal(all.length, 2, before);
    assert.equal(all.find((p) => p.title === 'point.me')?.password, value(i), before);
    assert.deepEqual(
      all.find((p) => p.title === 'shelfware.example'),
      other,
    );
    assert.match(told, /"Your password for point\.me was replaced\."/);
  }
  // Of a site that the vault does not know it is a new one.
  await say(typed('My new password for https://kestrel.example is'));
  await say(typed('elderflower62'));
  assert.equal(passwords().length, 3);
  assert.ok(x.items().some((i) => i.title === 'kestrel.example'));
});

test('vault.whose: the stand-in of an offered password shows only what its own text said (TK-36)', async (t) => {
  const { x, say, typed } = await lab(t);
  await say(typed('My login for https://point.me is ann@example.com with the password marmaladejar7.'));
  const text = async (words: string, kind: string): Promise<string> =>
    x.text((await say([{ type: 'text', text: words, inputKind: kind }])).id);
  assert.equal(
    await text('The password for https://point.me is kettledrum55.', 'pasted'),
    'The password for https://point.me is [vault: point.me].',
  );
  assert.equal(await text('No sorry, plumcustard9', 'pasted'), 'No sorry, [vault: Login]');
  assert.equal(
    await text('The login for https://point.me is ann@example.com, password rhubarbpie31.', 'pasted').then(
      (s) => s.includes('ann@example.com'),
    ),
    true,
  );
  // The owner's own still shows what the vault knows.
  assert.match(await text('My password for https://point.me is quincetart3.', 'typed'), /ann@example\.com/);
});

/** What stands before a colon and names a thing, a day or a bot, and nobody who speaks. */
const LABELS = `Update: the password for point.me is V
Hilton Honors: the password for hilton.com is V
Email: ann@example.com, password: V
Atlas: the password for point.me is V
Hi Atlas: the password for point.me is V
Dr. Eggbot: the password for point.me is V
Book hunt: the password for point.me is V
Here it is: the password for point.me is V
Two things: the password for point.me is V and I need a flight.
Monday: the password for point.me is V
Hello: the password for point.me is V
PS: the password for point.me is V
Wifi Cabin: password V
Point.me: the password is now V`.split('\n');
/** Quotation marks around the value alone, and words that sound like a question or a report. */
const NO_QUOTE_AND_NO_QUESTION = [
  '{"site":"point.me","password":"V"}',
  'My password for "point.me" is "V"',
  'What I use for point.me now is the password V',
  'What do you think? My password for point.me is V.',
  'I said "no" to Marta. The password for point.me is V',
  'Marta and I changed the password for point.me to V',
  'Let me tell you the password for point.me: V',
  // The name of the bot comes before what it is asked to do (TK-37).
  'Atlas, can you update the password for point.me to V?',
  'Hey Dr. Eggbot, could you save the password for point.me, it is V?',
];
/** The same names before a question. */
const CALLED_AND_ASKED = [
  'Atlas, is my password for point.me still V?',
  'Hey Atlas, was the password for point.me V before?',
];

test("vault.whose: labels, the names of bots and tasks, and a value alone in quotation marks are the owner's (TK-32)", () => {
  for (const words of [...LABELS, ...NO_QUOTE_AND_NO_QUESTION, ...CALLED_AND_ASKED]) {
    const text = words.replace(/\bV\b/u, 'kettledrum55');
    const [thing] = gather([text], [recognise(text)]);
    assert.ok(thing !== undefined, words);
    const { whose } = told([{ type: 'text', text, inputKind: 'typed' }], null, [
      'Atlas',
      'Dr. Eggbot',
      'Book hunt',
    ]);
    const by = CALLED_AND_ASKED.includes(words) ? { by: 'asked' } : null;
    assert.deepEqual(whose(thing.places, { labels: [thing.title] }), by, words);
  }
});
