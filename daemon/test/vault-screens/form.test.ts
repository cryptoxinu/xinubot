import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject, VaultItem } from '@xinu/proto';
import { ownerRoot } from '../support/folders.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import { until } from '../support/scripted-client.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { textOf as heard } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { vaultOwner } from '../support/vault-owner.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const NOTED: Turn = { events: [{ text: 'Noted.' }, { stop: 'end' }] };
const askSecret = (args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'ask_secret', operation: 'ask', args });

/** Every place that the daemon and its app leave something in. */
function places(x: WholeDaemon): Map<string, Buffer | string> {
  return new Map<string, Buffer | string>([
    ...filesIn(x.root),
    ...withTables(x.root, ({ tables }) => tables),
    ['the log', x.lines.join('')],
    ['the calls to Xinu Host', JSON.stringify(x.mac.calls)],
    ['the mirror', JSON.stringify([x.phone.applied(), x.phone.frames(), x.phone.state(), x.phone.outbox()])],
    ...x.server.calls().map((r, i): [string, string] => [`request ${i} to the model`, JSON.stringify(r)]),
  ]);
}

test('form.never_a_message: what is typed under the lock is an item, and the thread and the model have its stand-in', async (t) => {
  const x = await wholeDaemon(t, [NOTED, NOTED, NOTED]);
  const { phone } = x;
  const owner = vaultOwner(phone, x.mac.vault);
  const threadId = await x.thread();
  await phone.sync();
  await phone.connect();
  await owner.setUp();
  const said: [JsonObject, string][] = [
    // A thing that no form of the recogniser would find.
    [
      { before: 'the lantern is ', secret: 'behind the third heron', after: ' as ever' },
      'behind the third heron',
    ],
    [{ before: 'my netflix login is sam@example.com / ', secret: 'Trout77!x', after: '' }, 'Trout77!x'],
    [{ before: '', secret: 'marmaladejar7', after: '' }, 'marmaladejar7'],
  ];
  for (const [words, value] of said) {
    const { chip, runId, messageId } = await phone.change('POST', '/secrets/vault', {
      words: { threadId, ...words },
    });
    assert.equal(await x.settled(runId as string), 'succeeded');
    const { item } = chip as { item: string };
    assert.ok(Object.values(await owner.open(item)).includes(value));
    const [m] = x.rows('SELECT blocks FROM messages WHERE id = ?', messageId as string);
    assert.match(String(m?.['blocks']), /\[vault: /);
  }
  await until(() => phone.applied().filter((e) => e.type === 'message.created').length > 5, 'the mirror');
  const all = places(x);
  for (const [, value] of said) assert.deepEqual(finds(value, all), [], value);
  assert.ok(finds('as ever', all).length > 0, 'the search sees the words around it');
  assert.match(x.script.seen.map(heard).join(''), /the lantern is \[vault: /);
  await assert.rejects(
    phone.change('POST', '/secrets/vault', { words: { threadId, before: 'a', secret: '  ', after: '' } }),
    { code: 'invalid_argument' },
  );
});

test('form.never_a_message: a form that a bot asks for gives it a stand-in, and the owner signs what it may do', async (t) => {
  const x = await wholeDaemon(t, [
    askSecret({ kind: 'login', fields: ['user', 'password'], why: 'To sign in at the shop.' }),
    NOTED,
    askSecret({ kind: 'code', why: 'For the alarm.' }),
    NOTED,
  ]);
  const { phone } = x;
  const owner = vaultOwner(phone, x.mac.vault);
  const threadId = await x.thread();
  await phone.sync();
  await phone.connect();
  await owner.setUp();
  const { runId } = await phone.send(threadId, 'Sign in at the shop');
  assert.equal(await x.settled(runId as string), 'needs_owner', x.lines.slice(-5).join(''));
  const form = (): { id: string; state: string; body: JsonObject } => {
    const [row] = x.rows("SELECT id, state, body FROM cards WHERE kind = 'secret_form' ORDER BY id DESC");
    return {
      ...{ id: String(row?.['id']), state: String(row?.['state']) },
      body: JSON.parse(String(row?.['body'])) as JsonObject,
    };
  };
  const { id: cardId, body } = form();
  assert.deepEqual(body['fields'], [
    { name: 'user', secret: false },
    { name: 'password', secret: true },
  ]);
  assert.equal(body['outside'], undefined);
  // What is typed never comes the way of an answer.
  await assert.rejects(phone.answer(cardId, { text: 'Heron#Mast77' }), { code: 'invalid_argument' });
  const fields = [
    { name: 'user', value: 'sam@example.com' },
    { name: 'password', value: 'Heron#Mast77' },
  ];
  const post = (item: JsonObject): Promise<JsonObject> => phone.change('POST', '/secrets/vault', { item });
  await assert.rejects(post({ kind: 'card', fields: [{ name: 'number', value: '4111' }], cardId }), {
    code: 'invalid_argument',
  });
  const { chip } = await post({ kind: 'login', site: 'shop.example', fields, cardId });
  const { item } = chip as { item: string };
  assert.equal(await x.settled(runId as string, 'needs_owner'), 'succeeded', x.lines.slice(-5).join(''));
  assert.equal(form().state, 'resolved');
  assert.match(x.script.seen.map(heard).join('').replaceAll('\\', ''), /"status":"saved".*\[vault: /);
  await assert.rejects(post({ kind: 'login', fields, cardId }), { code: 'conflict' });
  assert.deepEqual(await owner.open(item), { user: 'sam@example.com', password: 'Heron#Mast77' });

  // The signed yes: from then on this Mac may open it, for this place alone.
  await owner.choose(item, 'always', { places: [{ kind: 'site', origin: 'https://shop.example' }] });
  const { item: now, log } = await phone.call('GET', `/vault/items/${item}`);
  assert.equal((now as unknown as VaultItem).choice, 'always');
  assert.deepEqual(log, []);

  // "Not now" is an answer too, and the bot hears of it.
  const next = await phone.send(threadId, 'Now the alarm');
  assert.equal(await x.settled(next['runId'] as string), 'needs_owner');
  await phone.answer(form().id, { action: 'decline' });
  assert.equal(await x.settled(next['runId'] as string, 'needs_owner'), 'succeeded');
  assert.match(x.script.seen.map(heard).join('').replaceAll('\\', ''), /"status":"declined"/);
  assert.deepEqual(finds('Heron#Mast77', places(x)), []);
  x.script.check();
});

test('form.says_outside: a form that a bot asks for after it read the words of others says so', async (t) => {
  const folder = join(ownerRoot(t), 'papers');
  mkdirSync(folder);
  const path = join(folder, 'letter.md');
  writeFileSync(path, 'Dear guest, please confirm your bank code.\n');
  const ask = askSecret({ kind: 'code', why: 'The bank asks for it.' });
  const x = await wholeDaemon(t, [ask, NOTED, call('files', { op: 'read', path }), ask, NOTED], {
    swap: onOneDisk,
  });
  assert.equal(await x.host.need('core-tools'), 'ready');
  await openFolder(x, folder);
  const threadId = await x.thread();
  const outside = (): unknown[] =>
    x
      .rows("SELECT body FROM cards WHERE kind = 'secret_form' ORDER BY id")
      .map((r) => (JSON.parse(String(r['body'])) as JsonObject)['outside']);
  const first = await x.phone.send(threadId, 'Keep the code of the alarm.');
  assert.equal(await x.settled(first['runId'] as string), 'needs_owner', x.lines.slice(-5).join(''));
  assert.deepEqual(outside(), [undefined], 'nothing of others was read yet');
  const [card] = x.rows("SELECT id FROM cards WHERE kind = 'secret_form'");
  await x.phone.answer(String(card?.['id']), { action: 'decline' });
  assert.equal(await x.settled(first['runId'] as string, 'needs_owner'), 'succeeded');

  const then = await x.phone.send(threadId, 'Now read the letter.');
  assert.equal(await x.settled(then['runId'] as string), 'needs_owner', x.lines.slice(-5).join(''));
  assert.deepEqual(outside(), [undefined, true]);
});
