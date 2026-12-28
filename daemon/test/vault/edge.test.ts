import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTheirs } from '../support/newcomers.ts';
import { finds } from '../support/spellings.ts';
import { chipsOf, vaultLab } from '../support/vault-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { everywhere, requests, says } from './catch-lab.ts';

/*
 * Where nothing in the message says where a value ends, both readings are kept and the item is marked. The owner says
 * with one tap which one is right (L80b, rule 27f).
 */

test('vault.edge: signs or words, the hint says by what the longer reading is more', async (t) => {
  const x = await vaultLab(t);
  for (const [text, fields, edge] of [
    [
      'the hulu password is Copper#Kettle9.',
      { password: 'Copper#Kettle9', longer: 'Copper#Kettle9.' },
      'sign',
    ],
    ['the hulu password is salt and pepper', { password: 'salt', longer: 'salt and pepper' }, 'words'],
  ] as const) {
    const { messageId } = await x.say(x.g.thread(), text);
    const [chip] = chipsOf(x, messageId);
    assert.deepEqual(chip?.hint, { doubtful: true, edge });
    assert.deepEqual(
      x
        .items()
        .find((i) => i.id === chip?.item)
        ?.fields(),
      fields,
    );
  }
});

test('vault.edge: a value whose end is sure, or that has one reading alone, has nothing to choose', async (t) => {
  const x = await vaultLab(t);
  for (const text of [
    'the hulu password is Copper#Kettle9. Did they reply?',
    'the hulu password is "salt and pepper"',
    'the hulu password is blue heron pond',
  ]) {
    const { messageId } = await x.say(x.g.thread(), text);
    assert.equal(chipsOf(x, messageId)[0]?.hint.edge, undefined, text);
  }
});

test('vault.edge: one tap decides, another one takes it back, and no answer has the value', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.'), says('Fine.')]);
  const thread = await d.thread();
  const { messageId, runId } = (await d.phone.send(thread, 'the hulu password is Copper#Kettle9.')) as {
    messageId: string;
    runId: string;
  };
  await d.settled(runId);
  const said = (): string =>
    String(d.rows('SELECT blocks FROM messages WHERE id = ?', messageId)[0]?.['blocks']);
  const item = (): { id: string; hint: object; version: number } => {
    const [x] = d.rows("SELECT id, hint, version FROM vault_items WHERE state <> 'removed'");
    return {
      id: String(x?.['id']),
      hint: JSON.parse(String(x?.['hint'])) as object,
      version: Number(x?.['version']),
    };
  };
  assert.match(said(), /the hulu password is \[vault: Hulu, end in doubt\]/);
  assert.deepEqual(item().hint, { doubtful: true, edge: 'sign' });
  const { id, version } = item();

  for (const reads of ['longer', 'shorter'] as const) {
    const answer = await d.phone.change('POST', `/vault/items/${id}/edge`, {
      messageId,
      reads,
    });
    assert.deepEqual(answer, {});
    assert.deepEqual(item(), { id, version, hint: { edge: 'sign', reads } });
    assert.match(said(), /the hulu password is \[vault: Hulu\]/);
    const [kept] = d.rows('SELECT hint FROM vault_versions WHERE item_id = ?', id);
    assert.deepEqual(JSON.parse(String(kept?.['hint'])), { edge: 'sign', reads });
  }
  // The place of the stand-in moved with its words, so "Undo" still finds it.
  const [block] = JSON.parse(said()) as { text: string; ranges: { start: number; end: number }[] }[];
  const [range] = block?.ranges ?? [];
  assert.equal(block?.text.slice(range?.start, range?.end), '[vault: Hulu]');

  assert.equal(await d.ask(thread, 'and now?'), 'succeeded');
  // A conversation that goes on is not written anew for a mark that is gone, so its stand-in can still say "end in doubt".
  assert.doesNotMatch(requests(d, d.server.calls().length - 1), /Kettle9/);
  assert.deepEqual(finds('Copper#Kettle9', await everywhere(d)), []);
  await d.phone.change('POST', `/vault/items/${id}/put-back`, { messageId });
  assert.match(said(), /the hulu password is Copper#Kettle9\./);
});

test('vault.edge: only what has two readings, in a message that gave it', async (t) => {
  const d = await wholeDaemon(t, [says('Kept.')]);
  const thread = await d.thread();
  const { messageId, runId } = (await d.phone.send(thread, 'the hulu password is Copper#Kettle9')) as {
    messageId: string;
    runId: string;
  };
  await d.settled(runId);
  const id = String(d.rows('SELECT id FROM vault_items')[0]?.['id']);
  const path = `/vault/items/${id}/edge`;
  await assert.rejects(d.phone.change('POST', path, { messageId, reads: 'longer' }), {
    code: 'conflict',
  });
});

test('vault.edge: the choice in a private talk is told with that talk, and to its device alone', async (t) => {
  const x = await vaultLab(t);
  const other = await x.add('mac');
  await isTheirs(x, other);
  const thread = x.g.thread({ privateTo: x.phone.id });
  const { messageId } = await x.say(thread, 'the hulu password is Copper#Kettle9.');
  const [item] = x.items();
  const path = `/vault/items/${item?.id}/edge`;
  await assert.rejects(other.change('POST', path, { messageId, reads: 'longer' }), { code: 'not_found' });
  await x.phone.change('POST', path, { messageId, reads: 'longer' });

  assert.deepEqual(x.items()[0]?.hint, { edge: 'sign', reads: 'longer' });
  const [last] = x.g.rows(
    "SELECT thread_id, vault_chip_thread FROM events WHERE type = 'vault.changed' ORDER BY seq DESC LIMIT 1",
  );
  assert.deepEqual([last?.['thread_id'], last?.['vault_chip_thread']], [thread, thread]);
  await Promise.all([x.phone.sync(), other.sync()]);
  assert.match(JSON.stringify(x.phone.applied()), /"reads":"longer"/);
  assert.doesNotMatch(JSON.stringify(other.applied()), /Hulu|"reads"/);
});
