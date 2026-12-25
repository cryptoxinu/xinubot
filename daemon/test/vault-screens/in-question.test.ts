import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { NOT_ME, cardOf, isTheirs, letIn } from '../support/newcomers.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { type StoredItem, type VaultLab, vaultLab } from '../support/vault-lab.ts';

const [OWN, THEIRS, LATER] = ['Trout77!x', 'Salmon88!y', 'Heron99!z'];
const login = (value: string): string => `netflix.com sam@example.com / ${value}`;

interface Lab {
  x: VaultLab;
  /** A Mac that the phone let in, of which the owner has not said yet that it is theirs. */
  mac: ScriptedDevice;
  thread: string;
}
/** The owner's login lies in the vault, and the Mac gave another password for it. */
async function given(t: TestContext): Promise<Lab> {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, login(OWN));
  const mac = await letIn(x, x.phone, 'mac');
  await x.say(thread, login(THEIRS), mac);
  return { x, mac, thread };
}
const only = (x: VaultLab): StoredItem => {
  const [item, ...more] = x.items();
  assert.ok(item !== undefined && more.length === 0);
  return item;
};
const password = (x: VaultLab): string | undefined => only(x).fields()['password'];
const told = (x: VaultLab): string[] =>
  x.g
    .rows("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'device_ended'")
    .flatMap((c) => (JSON.parse(String(c['body'])) as { text: string }).text.split('\n'));
const hows = (x: VaultLab): unknown[] =>
  x.g
    .rows("SELECT json_extract(payload, '$.how') AS how FROM events WHERE type = 'vault.saved' ORDER BY seq")
    .map((e) => e['how']);

test('question.beside: a password from a device in question waits beside the one of the owner, which stays in force', async (t) => {
  const { x } = await given(t);
  assert.deepEqual([only(x).version, only(x).versions, password(x)], [1, [1, 2], OWN]);
  assert.equal(only(x).fields(2)['password'], THEIRS);
  // The apps hear that it waits, and not that it is the new one.
  assert.deepEqual(hows(x), ['new', 'pending']);
});

test('question.place: such a device gives an item of the owner neither a place nor a name', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, 'my netflix login is sam@example.com / Trout77!x');
  const shown = (): unknown => x.g.rows('SELECT title, person, places, hint, plain FROM vault_items');
  const before = shown();
  const mac = await letIn(x, x.phone, 'mac');
  await x.say(thread, 'my netflix login at netflix.example is sam@example.com / Salmon88!y', mac);
  assert.deepEqual([only(x).versions, shown()], [[1, 2], before]);
});

test('question.mine: "It was me" puts the newest password of that device in force', async (t) => {
  const { x, mac, thread } = await given(t);
  await x.say(thread, login(LATER), mac);
  assert.equal(password(x), OWN);
  await isTheirs(x, mac);
  assert.deepEqual([only(x).version, only(x).versions, password(x)], [3, [1, 2, 3], LATER]);
  const [e] = x.g.rows("SELECT payload FROM events WHERE type = 'vault.changed' ORDER BY seq DESC LIMIT 1");
  assert.equal((JSON.parse(String(e?.['payload'])) as { version: number }).version, 3);
  // From now on it is a device like any other.
  await x.say(thread, login(OWN), mac);
  assert.deepEqual([only(x).version, password(x)], [4, OWN]);
});

test('question.later: what the owner gave after it stays in force, whatever they say of the device', async (t) => {
  const { x, mac, thread } = await given(t);
  await x.say(thread, login(LATER));
  assert.equal(password(x), LATER);
  await isTheirs(x, mac);
  assert.deepEqual([only(x).version, password(x)], [3, LATER]);
});

test('question.not_me: "This was not me" throws the password away, and the card says so', async (t) => {
  const { x, mac, thread } = await given(t);
  await x.say(thread, 'the door code of the shed is 447133', mac);
  await x.phone.answer(cardOf(x, mac), NOT_ME);
  const [item, shed] = x.items();
  assert.deepEqual([item?.version, item?.versions, item?.fields()['password']], [1, [1], OWN]);
  assert.notEqual(item?.state, 'pending_same');
  const lines = told(x);
  const thrown =
    'Thrown away: another value that it gave for one thing in your vault. Yours was in use all the time.';
  assert.ok(lines.includes(thrown), lines.join('\n'));
  // What is new came from it as well, and the owner looks at it.
  assert.equal(shed?.kind, 'code');
  const kept = 'It also put one thing into your vault, or changed them. Look at them there.';
  assert.ok(lines.includes(kept), lines.join('\n'));
});

test('question.undo: undoing a later password of the owner never brings one of that device in force', async (t) => {
  const { x, thread } = await given(t);
  const { messageId } = await x.say(thread, login(LATER));
  await x.phone.change('POST', `/vault/items/${only(x).id}/put-back`, { messageId });
  assert.deepEqual([only(x).version, only(x).versions, password(x)], [1, [1, 2], OWN]);
});
