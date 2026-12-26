import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QuestionCard } from '@xinu/proto';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import type { Tx } from '../../src/store/index.ts';
import { keptWords } from '../../src/vault/items.ts';
import { putCard, question } from '../support/cards.ts';
import { isTheirs } from '../support/newcomers.ts';
import { Refused, type ScriptedDevice } from '../support/scripted-client.ts';
import { type VaultLab, chipsOf, vaultLab } from '../support/vault-lab.ts';

const refusedAs = (code: string) => (e: unknown) => e instanceof Refused && e.code === code;
const TEXT = 'my netflix login is sam@example.com / Trout77!x ok?';
const putBack = (x: VaultLab, item: string | undefined, where: object, by: ScriptedDevice = x.phone) =>
  by.change('POST', `/vault/items/${item}/put-back`, { ...where });
const forget = (x: VaultLab, item: string | undefined) =>
  x.phone.change('POST', `/vault/items/${item}/forget`);
/** The last events of the vault, without their numbers. */
const told = (x: VaultLab): unknown[] =>
  x.g
    .rows("SELECT type, payload FROM events WHERE type LIKE 'vault.%' ORDER BY seq")
    .map((e) => [e['type'], JSON.parse(String(e['payload'])) as unknown]);

test('chip.put_back: one tap gives the words back as they were, and the bot reads them anew', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const { messageId, runId } = await x.say(thread, TEXT);
  const [item] = x.items();
  const answer = await putBack(x, item?.id, { messageId });
  assert.equal(x.text(messageId), TEXT);
  const [block] = x.message(messageId).blocks;
  const at = TEXT.indexOf('sam@');
  assert.deepEqual(block?.type === 'text' ? block.ranges : null, [
    { start: at, end: TEXT.indexOf(' ok?'), kind: 'kept_plain' },
  ]);
  assert.deepEqual(
    x.items().map((i) => [i.state, i.title, i.versions]),
    [['removed', '', []]],
  );
  assert.deepEqual(told(x).at(-1), ['vault.removed', { item: item?.id, why: 'put_back' }]);
  // The run that has not begun reads the message as it is now; one that has begun is followed by another.
  const run = (answer['runId'] ?? runId) as string;
  assert.equal(x.g.engine.told.at(-1), `notify ${thread}`);
  assert.deepEqual(
    x.g.rows('SELECT state FROM runs WHERE id = ?', run).map((r) => r['state']),
    ['queued'],
  );
  assert.deepEqual((await x.shown()).find((m) => m.id === messageId)?.chips ?? [], []);

  // The owner said that it is no secret, so it is not taken again, nor by a redactor that starts tomorrow.
  const again = await x.say(thread, TEXT);
  assert.equal(x.text(again.messageId), TEXT);
  assert.equal(x.items().filter((i) => i.state !== 'removed').length, 0);
  const redactor = new PatternRedactor();
  for (const text of x.g.host.store.readTx((r) => keptWords(r))) redactor.keep(text);
  assert.ok(redactor.isKept(TEXT, { start: at, end: TEXT.indexOf(' ok?') }, thread));
  await x.g.restart();
  const later = await x.say(thread, TEXT);
  assert.equal(x.text(later.messageId), TEXT);
});

test('chip.put_back: it holds for that sentence in that thread, and for no other place of the value', async (t) => {
  const x = await vaultLab(t);
  const [here, there] = [x.g.thread(), x.g.thread()];
  const back = async (text: string): Promise<void> => {
    const { messageId } = await x.say(here, text);
    for (const { item } of chipsOf(x, messageId)) await putBack(x, item, { messageId });
    assert.equal(x.text(messageId), text);
  };
  const taken = async (thread: string, text: string): Promise<void> => {
    const { messageId } = await x.say(thread, text);
    assert.match(x.text(messageId), /\[vault: /, text);
  };
  await back('the wifi password is sunshine');
  await back('the gate code is 4471');
  await x.g.restart();
  for (const round of [1, 2]) {
    const { messageId } = await x.say(here, 'the wifi password is sunshine');
    assert.equal(x.text(messageId), 'the wifi password is sunshine', `the same again, ${round}`);
  }
  await taken(there, 'the wifi password is sunshine');
  await taken(here, 'my bank password is sunshine');
  await taken(there, 'my atm pin is 4471');
  // Of a note that is put back whole, no word is free in another sentence.
  const threadId = x.g.thread();
  const note = 'the blue boat, marmaladejar, 5582 and the pier';
  const kept = await x.phone.change('POST', '/vault/save', {
    message: { threadId, blocks: [{ type: 'text', text: note, inputKind: 'typed' }] },
  });
  await putBack(x, kept['item'] as string, { messageId: kept['messageId'] });
  assert.equal(x.text(kept['messageId'] as string), note);
  await taken(threadId, 'the alarm code is 5582');
  await taken(threadId, 'my password is marmaladejar');
});

test('chip.put_back: a second tap of the same request answers the same, another one finds nothing', async (t) => {
  const x = await vaultLab(t);
  const { messageId } = await x.say(x.g.thread(), TEXT);
  const [item] = x.items();
  const body = { clientOpId: 'tap', messageId };
  const path = `/vault/items/${item?.id}/put-back`;
  const first = await x.phone.call('POST', path, body);
  assert.deepEqual(await x.phone.call('POST', path, body), first);
  await assert.rejects(putBack(x, item?.id, { messageId }), refusedAs('not_found'));
  assert.equal(x.text(messageId), TEXT);
});

test('chip.put_back: after ten minutes, and after Xinu Host was started again, only the device opens it', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const { messageId } = await x.say(thread, TEXT);
  const [item] = x.items();
  const stood = x.text(messageId);
  await x.g.clock.advance(10 * 60_000 - 1);
  const late = await x.say(thread, 'the door code is 4471');
  await x.g.clock.advance(1);
  await assert.rejects(putBack(x, item?.id, { messageId }), refusedAs('needs_device'));
  assert.equal(x.text(messageId), stood);
  x.mac.vault.restart();
  const door = x.items().find((i) => i.kind === 'code');
  await assert.rejects(putBack(x, door?.id, { messageId: late.messageId }), refusedAs('needs_device'));
  assert.equal(door?.state, 'provisional');
  assert.deepEqual(door?.fields(), { code: '4471' });
});

test('chip.put_back: with Xinu Host away nothing changes, and it can be tapped again', async (t) => {
  const x = await vaultLab(t);
  const { messageId } = await x.say(x.g.thread(), TEXT);
  const [item] = x.items();
  const stood = x.text(messageId);
  x.mac.exit();
  await assert.rejects(putBack(x, item?.id, { messageId }), refusedAs('vault_unavailable'));
  assert.equal(x.text(messageId), stood);
  assert.equal(x.items()[0]?.state, 'provisional');
});

test('chip.put_back: of a value that stands in two messages only the one place goes back', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  const one = await x.say(thread, 'the door code is 4471');
  const two = await x.say(thread, 'as I said, the door code is 4471');
  const [item] = x.items();
  await putBack(x, item?.id, { messageId: one.messageId });
  assert.equal(x.text(one.messageId), 'the door code is 4471');
  assert.equal(x.text(two.messageId), 'as I said, the door code is [vault: Door code]');
  assert.deepEqual(x.items()[0]?.fields(), { code: '4471' });
  await putBack(x, item?.id, { messageId: two.messageId });
  assert.equal(x.text(two.messageId), 'as I said, the door code is 4471');
  assert.equal(x.items()[0]?.state, 'removed');
});

test('chip.put_back: a new password that was none leaves the old one in force', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread();
  await x.say(thread, 'netflix.com sam@example.com / Trout77!x');
  const { messageId } = await x.say(thread, 'I changed my netflix.com password to Salmon88!y');
  const [item] = x.items();
  assert.equal(item?.version, 2);
  await putBack(x, item?.id, { messageId });
  const [now] = x.items();
  assert.deepEqual([now?.version, now?.versions], [1, [1]]);
  assert.equal(now?.fields()['password'], 'Trout77!x');
  assert.equal(x.text(messageId), 'I changed my netflix.com password to Salmon88!y');
});

test('chip: the owner’s words on a question go the same way, and come back the same way', async (t) => {
  const x = await vaultLab(t);
  const card = putCard(x.g, x.g.thread(), question('What is the door code?'));
  await x.phone.answer(card, { text: 'it is door code 4471, thanks' });
  const body = (): QuestionCard =>
    JSON.parse(String(x.g.rows('SELECT body FROM cards WHERE id = ?', card)[0]?.['body'])) as QuestionCard;
  assert.equal(body().answer, 'it is door code [vault: Door code], thanks');
  const [item] = x.items();
  assert.equal(body().answerRanges?.[0]?.item, item?.id);
  // A digest or an id may hold the four digits by chance; the code stands alone.
  assert.ok(!/(?<![\w-])4471(?![\w-])/.test(x.database()));
  await putBack(x, item?.id, { cardId: card });
  assert.equal(body().answer, 'it is door code 4471, thanks');
  assert.equal(body().answerRanges?.[0]?.kind, 'kept_plain');
  assert.equal(x.items()[0]?.state, 'removed');
});

test('chip.save: a message without a find is kept whole as a note, before and after it was sent', async (t) => {
  const x = await vaultLab(t);
  const threadId = x.g.thread();
  const words = 'the key is under the blue pot';
  const blocks = [{ type: 'text', text: words, inputKind: 'typed' }];
  const made = await x.phone.change('POST', '/vault/save', { message: { threadId, blocks } });
  assert.equal(x.text(made['messageId'] as string), '[vault: Note]');
  assert.equal(typeof made['runId'], 'string');
  assert.deepEqual(x.items()[0]?.fields(), { text: words });
  assert.equal(x.items()[0]?.id, made['item']);
  assert.ok(!x.database().includes('blue pot'));

  const sent = await x.say(threadId, 'the ladder is behind the shed');
  assert.ok(x.database().includes('behind the shed'));
  const kept = await x.phone.change('POST', '/vault/save', { messageId: sent.messageId });
  assert.equal(x.text(sent.messageId), '[vault: Note]');
  assert.equal(kept['messageId'], sent.messageId);
  assert.ok(!x.database().includes('behind the shed'));
  await assert.rejects(
    x.phone.change('POST', '/vault/save', { messageId: sent.messageId }),
    refusedAs('conflict'),
  );
  await putBack(x, kept['item'] as string, { messageId: sent.messageId });
  assert.equal(x.text(sent.messageId), 'the ladder is behind the shed');
});

test('chip.save: the engine hears of the words that went, in the same transaction', async (t) => {
  const heard: string[] = [];
  const x = await vaultLab(t, {
    wire: (h) =>
      h.provide('signals', {
        reworded: (tx: Tx, id: string) =>
          heard.push(String(tx.prepare('SELECT blocks FROM messages WHERE id = ?').get([id])?.['blocks'])),
      } as never),
  });
  const sent = await x.say(x.g.thread(), 'the ladder is behind the shed');
  assert.deepEqual(heard, []);
  await x.phone.change('POST', '/vault/save', { messageId: sent.messageId });
  assert.equal(heard.length, 1);
  assert.match(heard[0] ?? '', /\[vault: Note\]/);
});

test('chip.save: what is left of a message that is in the vault in part goes there too (LC-25)', async (t) => {
  const x = await vaultLab(t);
  const threadId = x.g.thread();
  const { messageId } = await x.say(
    threadId,
    'my netflix password is Trout77!x, the club calls me otter lake',
  );
  const [login] = x.items();
  const first = x.text(messageId);
  assert.match(first, /^my netflix password is \[vault: Netflix\], the club calls me otter lake$/);
  const kept = await x.phone.change('POST', '/vault/save', { messageId });
  assert.notEqual(kept['item'], login?.id);
  assert.equal(x.text(messageId), 'my netflix password is [vault: Netflix][vault: Note]');
  assert.ok(!x.database().includes('otter lake'));
  assert.deepEqual(
    x
      .message(messageId)
      .blocks.flatMap((b) => (b.type === 'text' ? (b.ranges ?? []).map((r) => r.item) : [])),
    [login?.id, kept['item']],
  );
  // Nothing is left that says anything.
  await assert.rejects(x.phone.change('POST', '/vault/save', { messageId }), refusedAs('conflict'));
  await putBack(x, kept['item'] as string, { messageId });
  assert.equal(x.text(messageId), first);
  assert.equal(x.items().find((i) => i.id === login?.id)?.state, 'provisional');
});

test('chip.save: a message with two codes of a sign-in is kept once, in whatever order they stand (SD-8)', async (t) => {
  const x = await vaultLab(t);
  const threadId = x.g.thread();
  const codes = ['your verification code is 402913', 'G-448213 is your Google verification code'];
  const removed = '[removed: one_time_code]';
  for (const [first, last] of [codes, codes.toReversed()]) {
    const text = `${first}, the blue heron sings, ${last}`;
    const blocks = [{ type: 'text', text, inputKind: 'typed' }];
    const made = await x.phone.change('POST', '/vault/save', { message: { threadId, blocks } });
    const [item, messageId] = [made['item'] as string, made['messageId'] as string];
    const kept = JSON.stringify(
      x
        .items()
        .find((i) => i.id === item)
        ?.fields(),
    );
    assert.equal(kept.split('the blue heron sings').length, 2, kept);
    assert.doesNotMatch(kept, /402913|448213/);
    await putBack(x, item, { messageId });
    assert.equal(x.text(messageId), text.replace('402913', removed).replace('G-448213', removed));
  }
});

test('chip.forget: the item goes with every word of it, and a marker stays where it stood', async (t) => {
  const x = await vaultLab(t, { ledger: true });
  const thread = x.g.thread();
  const { messageId } = await x.say(thread, TEXT);
  const [item] = x.items();
  const { tombstoneId } = await forget(x, item?.id);
  assert.equal(x.text(messageId), 'my netflix login is [vault: removed] ok?');
  assert.equal(x.items()[0]?.state, 'removed');
  assert.deepEqual(x.mac.vault.forgets, [item?.id]);
  // Neither its name nor its user is left, also not in the events that told of it.
  const left = x.database();
  assert.ok(!left.includes('sam@example.com') && !left.includes('Netflix') && !left.includes('Trout77'));
  assert.deepEqual(chipsOf(x, messageId), []);
  const [line] = x.g.ledger.lines.filter((l) => l.kind === 'purge');
  assert.deepEqual([line?.id, line?.refs], [tombstoneId, [item?.id]]);
  assert.deepEqual(told(x).at(-1), ['vault.removed', { item: item?.id, why: 'forgotten' }]);
  await assert.rejects(putBack(x, item?.id, { messageId }), refusedAs('not_found'));
  await assert.rejects(forget(x, item?.id), refusedAs('not_found'));
  // The same said again is a new item.
  await x.say(thread, TEXT);
  assert.equal(x.items().filter((i) => i.state !== 'removed').length, 1);
});

test('chip: a device sees and changes nothing of a thread that is private to another one', async (t) => {
  const x = await vaultLab(t);
  const other = await x.add('mac');
  await isTheirs(x, other);
  const { messageId } = await x.say(x.g.thread({ privateTo: x.phone.id }), TEXT);
  const [item] = x.items();
  await assert.rejects(putBack(x, item?.id, { messageId }, other), refusedAs('not_found'));
  await assert.rejects(other.change('POST', `/vault/items/${item?.id}/forget`), refusedAs('not_found'));
  await assert.rejects(other.change('POST', '/vault/save', { messageId }), refusedAs('not_found'));
  await other.sync();
  assert.ok(!JSON.stringify(other.applied()).includes('Netflix'));
  assert.equal(x.items()[0]?.state, 'provisional');
});

test('chip: a better name comes only from words of the owner', async (t) => {
  const x = await vaultLab(t);
  const thread = x.g.thread({ space: 'work' });
  await x.say(thread, '4111 1111 1111 1111');
  const [item] = x.items();
  const said = await x.say(thread, "that's Dana's travel card");
  const vault = x.g.host.port('vault');
  const by = { item: item?.id ?? '', threadId: thread, messageId: said.messageId };
  x.g.host.store.tx((tx) => vault.rename(tx, { ...by, title: 'Travel card', person: 'Dana' }));
  assert.deepEqual([x.items()[0]?.title, x.items()[0]?.person], ['Travel card', 'Dana']);
  assert.throws(() => x.g.host.store.tx((tx) => vault.rename(tx, { ...by, title: 'Company card' })), {
    code: 'invalid_argument',
  });
  const rows = x.g.audit.entries.filter((e) => e.body['what'] === 'renamed');
  const body = { item: item?.id, kind: 'card', by: 'model', what: 'renamed', message: said.messageId };
  assert.deepEqual(rows, [{ kind: 'vault', body }]);
});

test('chip.rename: a model names no item of another thread, and none that the owner has named', async (t) => {
  const x = await vaultLab(t);
  const [here, there] = [x.g.thread(), x.g.thread()];
  await x.say(here, 'my netflix login is sam@example.com / Trout77!x');
  const other = await x.say(there, 'I moved my money to the bank of herons');
  const [item] = x.items();
  const rename = (threadId: string, messageId: string): unknown =>
    x.g.host.store.tx((tx) =>
      x.g.host
        .port('vault')
        .rename(tx, { item: item?.id ?? '', threadId, messageId, title: 'bank of herons' }),
    );
  assert.throws(() => rename(there, other.messageId), { code: 'not_found' });
  assert.throws(() => rename(here, other.messageId), { code: 'not_found' });
  const own = await x.say(here, 'call it bank of herons');
  x.g.host.store.tx((tx) => tx.prepare("UPDATE vault_items SET title_by = 'owner'").run([]));
  assert.throws(() => rename(here, own.messageId), { code: 'policy_blocked' });
  assert.equal(x.items()[0]?.title, 'Netflix');
});

test('intake: a transaction that fails leaves no item, no message and nothing at Xinu Host', async (t) => {
  const x = await vaultLab(t);
  x.g.audit.fails = true;
  await assert.rejects(x.say(x.g.thread(), TEXT), Refused);
  assert.deepEqual(x.items(), []);
  assert.equal(x.g.rows('SELECT id FROM messages').length, 0);
  assert.equal(x.mac.vault.forgets.length, 1);
  assert.ok(!x.log().includes('Trout77'));
  x.g.audit.fails = false;
  await x.phone.resend(x.phone.outbox()[0] ?? '');
  assert.equal(x.items().length, 1);
});
