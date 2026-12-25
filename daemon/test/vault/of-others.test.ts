import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { OF_OTHERS, OF_THE_OWNER, withValue } from '../support/passwords-of-others.ts';
import { vaultLab } from '../support/vault-lab.ts';

/** The words of the vault about it, which stand in the thread by themselves. */
const OFFERS = /There (?:is another|are other) [^".]*(?:\.[a-z]+)? in this message\. I kept yours\./u;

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

  const undo = { messageId: first, valueOnly: true };
  await x.phone.change('POST', `/vault/items/${item?.id}/put-back`, undo);
  assert.equal(now(), 'marmaladejar7');
  await assert.rejects(use(first), /not_found/);

  // The owner's own that came after it is newer, and what lies beside it does not come back with an Undo.
  const { id: own } = await say(typed('My password for https://point.me is quincetart3.'));
  assert.equal(now(), 'quincetart3');
  await assert.rejects(use(second), /conflict/);
  await x.phone.change('POST', `/vault/items/${item?.id}/put-back`, { messageId: own, valueOnly: true });
  assert.equal(now(), 'marmaladejar7');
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
