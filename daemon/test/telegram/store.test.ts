import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { expire } from '../../src/connectors/telegram/bot/age.ts';
import type { BotMessage } from '../../src/connectors/telegram/bot/methods.ts';
import { telegramPlace } from '../../src/connectors/telegram/bot/purge.ts';
import {
  chatRef,
  chatsIn,
  digestsOf,
  dropDeleted,
  dropMessages,
  editMessage,
  hasWithheld,
  keepMessage,
  lastFromThem,
  messagesIn,
  messagesSince,
  newestSeq,
  searchIn,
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
    keep(m: BotMessage, isOwn = false, most?: number): boolean {
      const o = { isOwn, mask, now: s.clock.now(), ...(most === undefined ? {} : { most }) };
      return tx((x) => keepMessage(x, A, m, o));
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
  // Each chat says it of itself.
  assert.deepEqual(
    ['1', '2'].map((chat) => x.tx((r) => hasWithheld(r, A.id, chat))),
    [false, true],
  );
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

test('tg.zero_days_firing: with no days the words go once all that they started is over, and not before', async (t) => {
  const x = lab(t);
  const [asked, both, nobodys] = ['Asked.', 'Asked twice.', 'Of nobody.'].map((s) => x.message('1', s));
  for (const m of [asked, both, nobodys]) if (m !== undefined) x.keep(m);
  const occ = (n: number): string => `occ_${String(n).padStart(26, '0')}`;
  const put = (
    id: number,
    m: BotMessage | undefined,
    state: string,
    more: { by?: string; into?: number } = {},
  ) =>
    x.tx((r) =>
      r
        .prepare(
          `INSERT INTO occurrences (id, bot, automation, trigger_key, due_at, state, folded_into, created_at)
           VALUES (?, 'primary', ?, ?, 1, ?, ?, ?)`,
        )
        .run([
          ...[occ(id), more.by ?? 'one', `m1:telegram:${A.id}:1:${m?.id ?? ''}`, state],
          ...[more.into === undefined ? null : occ(more.into), x.s.clock.now()],
        ]),
    );
  const state = (id: number, to: string): void =>
    x.tx((r) => void r.prepare('UPDATE occurrences SET state = ? WHERE id = ?').run([to, occ(id)]));
  put(1, asked, 'running');
  put(2, both, 'coalesced', { into: 1 });
  put(3, both, 'done', { by: 'two' });
  const after = async (ms: number): Promise<unknown[]> => {
    await x.s.clock.advance(ms);
    x.tx((r) => {
      expire(r, { id: A.id, keepDays: 0 }, x.s.clock.now());
    });
    return x.texts();
  };
  assert.deepEqual(await after(2 * 60_000), ['Asked.', 'Asked twice.', 'Of nobody.']);
  state(1, 'done');
  assert.deepEqual(await after(0), ['', '', 'Of nobody.']);
  // Whatever still runs, and without any firing: an hour at the latest, looked at each minute.
  assert.deepEqual(await after(56 * 60_000 + 1), ['', '', '']);
});

test('tg.store_size: never more than the limit is kept, not even until the night, and the oldest go first', (t) => {
  const x = lab(t);
  const first = x.message('1', '1'.repeat(1000));
  x.keep(first, false, 10_000);
  for (const n of [2, 3, 4, 5]) {
    x.keep(x.message('1', `${n}`.repeat(1000)), false, 10_000);
    assert.ok(x.texts().length <= 2, 'more than the limit was kept');
  }
  assert.deepEqual(
    x.texts().map((s) => String(s)[0]),
    ['4', '5'],
  );
  assert.equal(x.keep(first, false, 10_000), true, 'what went is not known any more');
});

test('tg.store_pages: what a message is counted for is no less than what the file grows by', (t) => {
  const x = lab(t);
  const pages = (): number =>
    x.tx((r) => {
      const [n, free, size] = ['page_count', 'freelist_count', 'page_size'].map((name) =>
        Number(r.prepare(`SELECT * FROM pragma_${name}`).get([])?.[name] ?? 0),
      );
      return ((n ?? 0) - (free ?? 0)) * (size ?? 0);
    });
  const before = pages();
  const words = Array.from({ length: 4000 }, (_, n) => `w${((n * 7919) % 104_729).toString(36)}`);
  x.tx((r) => {
    for (let n = 0; n < 4000; n += 1) {
      const text = Array.from({ length: 1 + (n % 90) }, (_, k) => words[(n * 31 + k * 17) % 4000]).join(' ');
      keepMessage(r, A, x.message(String(1 + (n % 9)), text), { isOwn: n % 3 === 0, mask, now: n });
    }
  });
  const counted = Number(
    x.tx((r) => r.prepare("SELECT value FROM meta WHERE key = 'telegram.size'").get([]))?.['value'],
  );
  const grown = pages() - before;
  assert.ok(grown > 1_000_000 && counted >= grown, `counted ${counted} for ${grown}`);
});

test('tg.forget_chat_rows: a chat is forgotten with its rows and its name, by a ref that says neither', async (t) => {
  const x = lab(t);
  x.keep(x.message('1', 'Canary one.'));
  x.keep(x.message('2', 'Stays.'));
  x.tx((r) => {
    withholdAll(r, A.id);
  });
  const place = telegramPlace(() => x.s.store);
  const ref = x.tx((r) => chatRef(r, A.id, '1'));
  assert.doesNotMatch(ref, /acc_|:1$/);
  const { items } = (await place.derived?.([ref])) ?? { items: [] };
  assert.deepEqual(
    items.map((i) => [i.kind, i.title ?? i.preview]),
    [
      ['chat', 'The Telegram chat with Friend 1'],
      ['message', 'Canary one.'],
    ],
  );
  await place.remove([ref], 'tmb_1', []);
  await place.remove([ref], 'tmb_1', []);
  assert.deepEqual([x.texts(), x.found('canary')], [['Stays.'], []]);
  const titles = x.tx((r) => r.prepare('SELECT chat_title FROM telegram_messages').all([]));
  assert.deepEqual(
    titles.map((r) => r['chat_title']),
    ['Friend 2'],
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
