import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { BotMessage } from '../../src/connectors/telegram/bot/methods.ts';
import {
  chatsIn,
  digestsOf,
  dropDeleted,
  dropMessages,
  editMessage,
  expire,
  keepMessage,
  lastFromThem,
  messagesIn,
  messagesSince,
  newestSeq,
  searchIn,
  shrink,
  withholdAll,
} from '../../src/connectors/telegram/bot/store.ts';
import { masker } from '../../src/connectors/shared/mask.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import type { Tx } from '../../src/store/index.ts';
import { tempStore } from '../support/temp-store.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const A = { id: 'acc_01JZ0000000000000000000000', space: 'personal' };
const mask = masker(new PatternRedactor());

function lab(t: TestContext) {
  const s = tempStore(t);
  t.after(() => s.close());
  let n = 100;
  const tx = <T>(fn: (t: Tx) => T): T => s.store.tx(fn);
  tx((x) =>
    x
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'personal', 'telegram', 'Telegram', 'ok', 0, 1, 1, 1, '{}', 1)`,
      )
      .run([A.id]),
  );
  const message = (chat: string, text: string, more: Partial<BotMessage> = {}): BotMessage => ({
    ...{ id: String(n++), connectionId: 'c', chat: { id: chat, type: 'private', title: `Friend ${chat}` } },
    ...{ from: { id: chat, name: `Friend ${chat}` }, isByBot: false, at: s.clock.now(), text, ...more },
  });
  return {
    ...{ s, tx, message },
    keep(m: BotMessage, isOwn = false): boolean {
      return tx((x) => keepMessage(x, A, m, { isOwn, mask, now: s.clock.now() }));
    },
    texts: (): unknown[] =>
      tx((x) => x.prepare('SELECT text FROM telegram_messages ORDER BY seq').all([])).map((r) => r['text']),
    found: (word: string): unknown[] =>
      tx((x) =>
        x.prepare('SELECT rowid FROM telegram_messages_fts WHERE telegram_messages_fts MATCH ?').all([word]),
      ),
  };
}

test('tg.store: a message is kept once, an edit takes its place, and no number is given twice', (t) => {
  const x = lab(t);
  const first = x.message('1', 'The red lamp.');
  assert.deepEqual([x.keep(first), x.keep(first)], [true, false]);
  x.tx((r) => {
    editMessage(r, A.id, { ...first, text: 'The blue lamp.' }, { mask, now: 5 });
    editMessage(r, A.id, x.message('1', 'Never seen.'), { mask, now: 5 });
  });
  assert.deepEqual([x.texts(), x.found('red'), x.found('blue').length], [['The blue lamp.'], [], 1]);
  const before = x.tx(newestSeq);
  x.tx((r) => {
    dropMessages(r, A.id, '1', [first.id]);
  });
  assert.deepEqual([x.texts(), x.found('blue')], [[], []]);
  x.keep(x.message('1', 'The next one.'));
  assert.equal(x.tx(newestSeq), before + 1);
  assert.equal(x.tx((r) => messagesSince(r, A.id, before, 10)).length, 1);
});

test('tg.store_withheld: what was set aside answers nothing until its own chat writes again', (t) => {
  const x = lab(t);
  x.keep(x.message('1', 'Canary one.'));
  x.keep(x.message('2', 'Canary two.'));
  x.tx((r) => {
    withholdAll(r, A.id);
  });
  const seen = (): unknown[] =>
    x.tx((r) => [
      chatsIn(r, A.id).map((c) => c.id),
      messagesIn(r, A.id, '1', { before: null, limit: 9 }).length,
      searchIn(r, A.id, 'canary', { chats: ['1', '2'], since: 0, limit: 9 }).length,
      messagesSince(r, A.id, 0, 9).length,
      lastFromThem(r, A.id, '1'),
    ]);
  assert.deepEqual(seen(), [[], 0, 0, 0, null]);
  x.keep(x.message('1', 'Again.'));
  assert.deepEqual(seen(), [['1'], 2, 1, 2, x.s.clock.now()]);
});

test('tg.retention: day 91 is gone; with no days the words go within the hour and the row within the day', async (t) => {
  const x = lab(t);
  const now = x.s.clock.now();
  x.keep(x.message('1', 'Of old.', { at: now - 91 * DAY }));
  x.keep(x.message('1', 'Of late.', { at: now - 89 * DAY }));
  x.tx((r) => {
    expire(r, { id: A.id, keepDays: 90 }, now);
  });
  assert.deepEqual([x.texts(), x.found('old')], [['Of late.'], []]);

  const y = lab(t);
  const m = y.message('1', 'Canary.');
  y.keep(m);
  await y.s.clock.advance(HOUR + 1);
  const expired = (): void =>
    y.tx((r) => {
      expire(r, { id: A.id, keepDays: 0 }, y.s.clock.now());
    });
  expired();
  assert.deepEqual([y.texts(), y.found('canary')], [[''], []]);
  // An edit that comes later brings no word back, and the message is no new one.
  y.tx((r) => {
    editMessage(r, A.id, { ...m, text: 'Canary again.' }, { mask, now: y.s.clock.now() });
  });
  assert.deepEqual([y.texts(), y.keep(m)], [[''], false]);
  await y.s.clock.advance(DAY);
  expired();
  assert.deepEqual(y.texts(), []);
});

test('tg.store_size: when there is too much the oldest go first', (t) => {
  const x = lab(t);
  for (const n of [1, 2, 3, 4]) x.keep(x.message('1', `${n}`.repeat(1000)));
  x.tx((r) => {
    shrink(r, 5000);
  });
  assert.deepEqual(
    x.texts().map((s) => String(s)[0]),
    ['3', '4'],
  );
});

test('tg.service_delete_restore: a set from before a deletion holds the message, and the line of the ledger takes it out again', (t) => {
  const x = lab(t);
  const [gone, stays] = [x.message('1', 'Canary.'), x.message('1', 'Stays.')];
  x.keep(gone);
  x.keep(stays);
  const digests = x.tx((r) => digestsOf(r, A.id, '1', [gone.id]));
  // Digests and nothing else. Three figures of an id can stand in one by chance, so their absence would say nothing.
  assert.equal(digests.length, 1);
  assert.match(digests.join(), /^[0-9a-f]{64}$/);
  assert.deepEqual(
    digests,
    x.tx((r) => digestsOf(r, A.id, '1', [gone.id])),
    'the same id is known again',
  );
  assert.notDeepEqual(
    digests,
    x.tx((r) => digestsOf(r, A.id, '1', [stays.id])),
  );
  x.tx((r) => {
    dropDeleted(r, { account: 'acc_01JZ0000000000000000000009', digests });
  });
  assert.equal(x.texts().length, 2);
  x.tx((r) => {
    dropDeleted(r, { account: A.id, digests });
  });
  assert.deepEqual([x.texts(), x.found('canary')], [['Stays.'], []]);
});
