import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { NOT_ME, cardOf, isTheirs, letIn } from '../support/newcomers.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { until } from '../support/model-lab.ts';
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
  const [item, shed] = ['login', 'code'].map((kind) => x.items().find((i) => i.kind === kind));
  assert.deepEqual([item?.version, item?.versions, item?.fields()['password']], [1, [1], OWN]);
  assert.notEqual(item?.state, 'pending_same');
  const lines = told(x);
  const thrown =
    'Thrown away: what it gave as another value for one thing in your vault. Yours stayed in use.';
  assert.ok(lines.includes(thrown), lines.join('\n'));
  // What is new came from it as well, and the owner looks at it.
  assert.equal(shed?.fields()['code'], '447133');
  const kept = 'It also put one thing into your vault, or changed them. Look at them there.';
  assert.ok(lines.includes(kept), lines.join('\n'));
});

test('question.undo: undoing a later password of the owner never brings one of that device in force', async (t) => {
  const { x, thread } = await given(t);
  const { messageId } = await x.say(thread, login(LATER));
  await x.phone.change('POST', `/vault/items/${only(x).id}/put-back`, { messageId });
  assert.deepEqual([only(x).version, only(x).versions, password(x)], [1, [1, 2], OWN]);
});

test('question.alone: with the own password put back the one of that device holds as if it had come alone, and no bot uses it unasked', async (t) => {
  const x = await vaultLab(t);
  await x.setUp();
  const thread = x.g.thread();
  const { messageId } = await x.say(thread, login(OWN));
  const { id } = only(x);
  await x.choose(id, 'always');
  const mac = await letIn(x, x.phone, 'mac');
  const { messageId: its } = await x.say(thread, login(THEIRS), mac);
  await x.phone.change('POST', `/vault/items/${id}/put-back`, { messageId });
  assert.equal(x.text(messageId), login(OWN));
  assert.match(x.text(its), /\[vault: /);
  assert.deepEqual([only(x).id, only(x).version, only(x).versions], [id, 2, [2]]);
  assert.equal((await x.open(id))['password'], THEIRS);
  // "Always" was for the password that is gone, and Xinu Host hears so.
  assert.equal(x.g.rows('SELECT choice FROM vault_items')[0]?.['choice'], 'ask');
  await x.g.clock.advance(3000);
  await until('Xinu Host has it', () => x.mac.vault.chosen.get(id)?.choice === 'ask');
  assert.equal(x.mac.vault.chosen.get(id)?.isGone, undefined);
  assert.equal(x.g.rows('SELECT host_wrap FROM vault_versions')[0]?.['host_wrap'], null);
  // It is one item now that came from the device alone, and such a one the owner looks at.
  await x.phone.answer(cardOf(x, mac), NOT_ME);
  assert.deepEqual(only(x).versions, [2]);
});

const lastLine = (x: VaultLab): string =>
  String(x.g.rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY n DESC LIMIT 1")[0]?.['blocks']);

test('question.line: the chat says that its password lies beside the one of the owner, and never that it replaced it', async (t) => {
  const { x, thread } = await given(t);
  assert.match(lastLine(x), /I kept your new password for [^"]+ beside the one you had\./);
  assert.doesNotMatch(lastLine(x), /was replaced/);
  await x.say(thread, login(LATER));
  assert.match(lastLine(x), /Your password for [^"]+ was replaced\./);
});

test('question.value_undo: Undo of a new password does not mind what that device gave after it', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, login(OWN));
  const { messageId } = await x.say(thread, login(LATER));
  const mac = await letIn(x, x.phone, 'mac');
  await x.say(thread, login(THEIRS), mac);
  assert.equal(password(x), LATER);
  await x.phone.change('POST', `/vault/items/${only(x).id}/put-back`, { messageId, valueOnly: true });
  assert.deepEqual([only(x).version, only(x).versions, password(x)], [1, [1, 3], OWN]);
});

/** Such a device pastes what somebody else wrote. It is on offer, and the owner is still asked about the device. */
async function pasted(t: TestContext) {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, login(OWN));
  const mac = await letIn(x, x.phone, 'mac');
  const blocks = [{ type: 'text', text: login(THEIRS), inputKind: 'pasted' }];
  const { messageId } = await mac.send(thread, '', { blocks });
  const use = () =>
    x.phone.change('POST', `/vault/items/${only(x).id}/use`, { messageId: messageId as string });
  return { x, mac, use };
}

test('question.offered: "It was me" puts no password of other people in force, and only then it can be used', async (t) => {
  const { x, mac, use } = await pasted(t);
  assert.deepEqual([only(x).versions, password(x), hows(x)], [[1, 2], OWN, ['new', 'offered']]);
  await assert.rejects(use(), /conflict/);
  assert.equal(password(x), OWN);
  await isTheirs(x, mac);
  assert.equal(password(x), OWN);
  await use();
  assert.deepEqual([only(x).version, password(x)], [2, THEIRS]);
});

test('question.offered_not_me: "This was not me" takes the offer away', async (t) => {
  const { x, mac, use } = await pasted(t);
  await x.phone.answer(cardOf(x, mac), NOT_ME);
  assert.deepEqual([only(x).versions, password(x)], [[1], OWN]);
  await assert.rejects(use(), /not_found/);
});

/** The bot gives the login the name that this device said for it, in the talk that the login was given in. */
async function named(x: VaultLab, thread: string, by: ScriptedDevice, title: string, person?: string) {
  const { messageId } = await x.say(thread, `call it ${title}, it belongs to ${person ?? 'us'}`, by);
  const it = { item: only(x).id, threadId: thread, messageId, title };
  return x.g.host.store.tx((tx) =>
    x.g.host.port('vault').rename(tx, { ...it, ...(person === undefined ? {} : { person }) }),
  );
}
const name = (x: VaultLab): unknown[] => [only(x).title, only(x).person];
const waiting = (x: VaultLab): unknown => x.g.rows('SELECT held_names FROM vault_items')[0]?.['held_names'];

test('question.name: a name from a device in question waits, and "It was me" gives it to the item', async (t) => {
  const { x, mac, thread } = await given(t);
  const before = name(x);
  const shown = await named(x, thread, mac, 'Heron films', 'Dana');
  assert.deepEqual([name(x), shown.title], [before, before[0]]);
  await isTheirs(x, mac);
  assert.deepEqual([name(x), waiting(x)], [['Heron films', 'Dana'], null]);
  // Its password was put in force as well, and it is a device like any other now.
  assert.equal(password(x), THEIRS);
  await named(x, thread, mac, 'Films');
  assert.deepEqual(name(x), ['Films', 'Dana']);
});

test('question.name_later: a name that the owner gave after it stays, and one of the owner alone is never changed', async (t) => {
  const { x, mac, thread } = await given(t);
  await named(x, thread, mac, 'Heron films', 'Dana');
  await named(x, thread, x.phone, 'Our films');
  await isTheirs(x, mac);
  assert.deepEqual([name(x), waiting(x)], [['Our films', 'Dana'], null]);

  const two = await given(t);
  await named(two.x, two.thread, two.mac, 'Heron films');
  two.x.g.host.store.tx((tx) => tx.prepare("UPDATE vault_items SET title_by = 'owner'").run([]));
  const before = name(two.x);
  await isTheirs(two.x, two.mac);
  assert.deepEqual([name(two.x), waiting(two.x)], [before, null]);
});

test('question.name_not_me: "This was not me" throws the name away, and its words name nothing afterwards', async (t) => {
  const { x, mac, thread } = await given(t);
  const before = name(x);
  await named(x, thread, mac, 'Heron films', 'Dana');
  const { messageId } = await x.say(thread, 'call it Pike films', mac);
  await x.phone.answer(cardOf(x, mac), NOT_ME);
  assert.deepEqual([name(x), waiting(x)], [before, null]);
  const lines = told(x);
  const thrown = 'Thrown away: what it gave as another name for one thing in your vault. Yours stayed.';
  assert.ok(lines.includes(thrown), lines.join('\n'));
  const late = { item: only(x).id, threadId: thread, messageId, title: 'Pike films' };
  assert.throws(() => x.g.host.store.tx((tx) => x.g.host.port('vault').rename(tx, late)), {
    code: 'not_found',
  });
});

test('question.forget: with the item goes the name that waited for it', async (t) => {
  const { x, mac, thread } = await given(t);
  await named(x, thread, mac, 'Heron films');
  assert.notEqual(waiting(x), null);
  await x.phone.change('POST', `/vault/items/${only(x).id}/forget`);
  assert.equal(waiting(x), null);
});
