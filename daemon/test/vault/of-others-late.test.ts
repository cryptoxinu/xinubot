import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeReader } from '../support/fake-reader.ts';
import { until } from '../support/model-lab.ts';
import { type VaultLab, vaultLab } from '../support/vault-lab.ts';

/*
 * What a second reader finds belongs to whoever wrote it, as what code finds does (R-529 meets R-312): a value of
 * somebody else replaces nothing of the owner by itself, and a value of the owner that does is told, with Undo.
 */

const FIRST = 'My password for https://hulu.com is marmaladejar7.';
const OWN = 'my hulu one on https://hulu.com is marigold and lunch was great';
const kept = (x: VaultLab) =>
  x
    .items()
    .filter((i) => i.state !== 'removed')
    .map((i) => [i.fields()['password'], i.versions.length]);
const told = (x: VaultLab): string =>
  x.g
    .rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY n")
    .map((m) => String(m['blocks']))
    .join('\n');

/** Sends the message, and lets the reader answer in time or three seconds after it was stored. */
async function read(x: VaultLab, reader: FakeReader, thread: string, text: string, when: string) {
  if (when === 'in time') {
    reader.answer = () => 'marigold';
    await x.say(thread, text);
    return;
  }
  const answer = reader.waits();
  const n = reader.asked.length;
  const sent = x.say(thread, text);
  await until('the reader is asked', () => reader.asked.length > n);
  await x.g.clock.advance(2_000);
  await sent;
  // What is said after it is no word about it.
  reader.answer = () => 'NONE';
  await x.say(thread, 'Translate my next message into French.');
  await x.g.clock.advance(1_000);
  answer('marigold');
}

for (const when of ['in time', 'late'])
  test(`vault.of_others: what the reader finds in the words of somebody else, ${when}, is offered and replaces nothing`, async (t) => {
    const reader = new FakeReader();
    const x = await vaultLab(t, { reader });
    const thread = x.g.thread();
    await x.say(thread, FIRST);
    await read(x, reader, thread, `Tom: ${OWN}`, when);
    await until('it is told', () => told(x).includes('"change":"offered"'));
    assert.match(told(x), /The words of Tom give another password for hulu\.com\. I kept yours\./);
    assert.doesNotMatch(told(x), /was replaced/);
    assert.deepEqual(kept(x), [['marmaladejar7', 2]]);
    assert.ok(!x.database().includes('marigold'));
  });

for (const when of ['in time', 'late'])
  test(`vault.of_others: what the reader finds in the owner's own words, ${when}, replaces it, and that is told`, async (t) => {
    const reader = new FakeReader();
    const x = await vaultLab(t, { reader });
    const thread = x.g.thread();
    await x.say(thread, FIRST);
    await read(x, reader, thread, OWN, when);
    await until('it is told', () => told(x).includes('"change":"replaced"'));
    assert.match(told(x), /Your password for hulu\.com was replaced\./);
    assert.deepEqual(kept(x), [['marigold', 2]]);
  });
