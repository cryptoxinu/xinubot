import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { VaultEnvelope } from '@xinu/proto';
import { FakeReader } from '../support/fake-reader.ts';
import { until } from '../support/model-lab.ts';
import { NOT_ME, cardOf, isTheirs, letIn } from '../support/newcomers.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { type StoredItem, type VaultLab, vaultLab } from '../support/vault-lab.ts';
import { allLocks } from '../support/vault-owner.ts';

/*
 * What the reader of messages finds late, and what it held back, beside what the owner does with the vault: its first
 * key, another key, and a device of which they have still to say that it is theirs.
 */

/** Only an address that stands in the words says that a value is of an item that is there. */
const HULU = 'my hulu one on https://hulu.com is marigold and lunch was great';
const HELD = 'my hulu one on https://hulu.com is [vault: Held back] and lunch was great';

/** The reader's answer has taken the place of what was held back. */
const isPutRight = (x: VaultLab, messageId: string): boolean => x.text(messageId) !== HELD;

/** A message that is stored before the reader has answered. */
async function late(x: VaultLab, reader: FakeReader, thread: string, by?: ScriptedDevice) {
  const answer = reader.waits();
  const n = reader.asked.length;
  const sent = x.say(thread, HULU, by);
  await until('the reader is asked', () => reader.asked.length > n);
  await x.g.clock.advance(2_000);
  const { messageId } = await sent;
  assert.equal(x.text(messageId), HELD);
  return { messageId, answer };
}
/** Nobody reads it, so it stays held back. */
async function held(x: VaultLab, reader: FakeReader): Promise<{ messageId: string; id: string }> {
  const { messageId, answer } = await late(x, reader, x.g.thread());
  answer(null);
  await x.g.clock.advance(10_000);
  assert.equal(x.text(messageId), HELD);
  const [item] = x.items();
  return { messageId, id: item?.id ?? '' };
}
const row = (x: VaultLab): { envelope: VaultEnvelope; wrap: unknown } => {
  const [v] = x.g.rows('SELECT envelope, host_wrap FROM vault_versions');
  return { envelope: JSON.parse(String(v?.['envelope'])) as VaultEnvelope, wrap: v?.['host_wrap'] };
};
/** Undo, long after the minutes in which any other value goes back. */
async function undone(x: VaultLab, { messageId, id }: { messageId: string; id: string }): Promise<void> {
  x.mac.vault.restart();
  await x.g.clock.advance(11 * 60_000);
  await x.phone.change('POST', `/vault/items/${id}/put-back`, { messageId });
  assert.equal(x.text(messageId), HULU);
}

test('held.settled: what was held back before the set-up is sealed for the owner then, and Undo has no limit', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const m = await held(x, reader);
  assert.equal(row(x).envelope.owner, undefined);
  await x.setUp();
  await until('it is sealed for the owner', () => row(x).envelope.owner !== undefined);
  assert.deepEqual([row(x).envelope.held, typeof row(x).wrap], [true, 'string']);
  assert.ok(Object.values(await x.open(m.id)).some((value) => value.includes('marigold')));
  await undone(x, m);
});

test('held.rekey: the key of the vault changes with something held back in it, and Undo still has no limit', async (t) => {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  await x.setUp();
  const m = await held(x, reader);
  // It is bound into what the lock closes, so a device that is not told of it could make no other lock.
  assert.deepEqual(
    (await allLocks(x.phone)).map((l) => l.held),
    [true],
  );
  const next = await x.rekey();
  assert.ok(Object.values(x.mac.vault.read(row(x).envelope, next)).some((v) => v.includes('marigold')));
  await undone(x, m);
});

/** The owner's password lies there, and a Mac gives another one, which the reader finds late. */
async function foundLate(t: TestContext, before: (x: VaultLab, thread: string) => unknown) {
  const reader = new FakeReader();
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  await x.say(thread, 'My password for https://hulu.com is Trout77!x.');
  await before(x, thread);
  const mac = await letIn(x, x.phone, 'mac');
  const { messageId, answer } = await late(x, reader, thread, mac);
  return { x, mac, messageId, answer };
}
const hulu = (x: VaultLab): StoredItem => {
  const [item, ...more] = x.items().filter((i) => i.state !== 'removed' && i.kind === 'login');
  assert.ok(item !== undefined && more.length === 0);
  return item;
};
const password = (x: VaultLab, version?: number): string | undefined => hulu(x).fields(version)['password'];

test('held.question: what is found late in the words of a device in question waits beside the value of the owner', async (t) => {
  const { x, mac, messageId, answer } = await foundLate(t, () => undefined);
  answer('marigold');
  await until('it is put right', () => isPutRight(x, messageId));
  assert.deepEqual([hulu(x).version, hulu(x).versions, password(x)], [1, [1, 2], 'Trout77!x']);
  assert.equal(password(x, 2), 'marigold');
  await isTheirs(x, mac);
  assert.deepEqual([hulu(x).version, password(x)], [2, 'marigold']);
});

test('held.not_me: "This was not me" throws it away, also when the reader ends only afterwards', async (t) => {
  for (const isAfter of [false, true]) {
    const { x, mac, messageId, answer } = await foundLate(t, () => undefined);
    const read = async (): Promise<void> => {
      answer('marigold');
      await until('it is put right', () => isPutRight(x, messageId));
    };
    if (!isAfter) await read();
    await x.phone.answer(cardOf(x, mac), NOT_ME);
    if (isAfter) await read();
    assert.deepEqual([hulu(x).version, hulu(x).versions, password(x)], [1, [1], 'Trout77!x']);
  }
});

/** The bot said this before. */
function botSaid(x: VaultLab, threadId: string, text: string): string {
  x.g.host.store.tx((tx) =>
    tx.putMessage({
      ...{ threadId, role: 'bot', source: 'bot', origin: 'agent' },
      blocks: [{ type: 'text', text, inputKind: 'typed' }],
    }),
  );
  return String(x.g.rows("SELECT id FROM messages WHERE role = 'bot' ORDER BY n DESC LIMIT 1")[0]?.['id']);
}

test('held.others: a value from such a device changes no words from before, of the owner or a bot, in time or late', async (t) => {
  const NAME = 'at the club they know me as Heron#Lamp';
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const { messageId: own } = await x.say(thread, NAME);
  const mac = await letIn(x, x.phone, 'mac');
  const its = await x.say(thread, 'my netflix password is Heron#Lamp', mac);
  assert.match(x.text(its.messageId), /^my netflix password is \[vault: [^\]]+\]$/);
  assert.equal(x.text(own), NAME);
  // The same from the owner takes it out of both.
  await x.say(thread, 'my netflix password is Heron#Lamp');
  assert.doesNotMatch(x.text(own), /Heron/);

  const FLOWERS = 'the flowers at hulu (hulu.com) are marigold';
  let before: string[] = [];
  const l = await foundLate(t, async (lab, id) => {
    const { messageId } = await lab.say(id, FLOWERS);
    before = [messageId, botSaid(lab, id, FLOWERS)];
  });
  assert.deepEqual(
    before.map((id) => l.x.text(id)),
    [FLOWERS, FLOWERS],
  );
  l.answer('marigold');
  await until('it is put right', () => isPutRight(l.x, l.messageId));
  assert.deepEqual(
    before.map((id) => l.x.text(id)),
    [FLOWERS, FLOWERS],
  );
});
