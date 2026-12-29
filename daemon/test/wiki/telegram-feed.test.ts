import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account } from '../../src/connections/types.ts';
import type { TelegramMessage } from '../../src/connectors/telegram/backend.ts';
import type { TelegramConnector } from '../../src/connectors/telegram/connector.ts';
import { XinuError } from '../../src/errors.ts';
import { telegramFeed } from '../../src/wiki/feeds/telegram.ts';
import type { Source } from '../../src/wiki/types.ts';

const HOUR = 60 * 60_000;
const DAY = '2027-01-15';
/** 10 in the morning in Vienna. */
const TEN = Date.parse('2027-01-15T09:00:00Z');
const account = { id: 'acc_1', space: 'work' } as Account;

function message(chat: string, n: number, at: number, text: string, isOwn = false): TelegramMessage {
  return {
    ref: { channel: 'text', account: account.id, chat, messageId: String(n) },
    ...{ id: String(n), chat, chatTitle: 'Dana', kind: 'private', at, text },
    sender: isOwn ? 'owner' : { kind: 'text_chat', value: chat, accountId: account.id },
    ...{ senderName: isOwn ? '' : 'Dana', edited: false, hasAttachment: false },
  };
}
/** Chats as the back end keeps them, the newest first. */
function feedOf(chats: Record<string, TelegramMessage[]>) {
  const backend = {
    chats: () =>
      Promise.resolve(
        Object.entries(chats).map(([id, all]) => ({
          ...{ id, title: id, kind: 'private', lastAt: Math.max(...all.map((m) => m.at)) },
        })),
      ),
    history(_: Account, chat: string, before: string | null, limit: number) {
      const all = chats[chat];
      if (all === undefined) return Promise.reject(new XinuError('not_found', 'there is no such chat'));
      const newest = all.toSorted((a, b) => b.at - a.at);
      const from = before === null ? 0 : newest.findIndex((m) => m.id === before) + 1;
      return Promise.resolve({ items: newest.slice(from, from + limit) });
    },
  };
  const connector = { accounts: () => [account], of: () => backend } as unknown as TelegramConnector;
  return telegramFeed(
    () => connector,
    (text) => ({ text: text.replace('1234', '[hidden]'), hidden: false }) as never,
  );
}
const look = { last: DAY, zone: 'Europe/Vienna', hasPage: (h: { value: string }) => h.value === 'dana' };

test('feeds.telegram: one source for each writer and day, and a chat with nobody known counts where the owner wrote', async () => {
  const late = Array.from({ length: 130 }, (_, n) => message('dana', 100 + n, TEN + 30 * HOUR + n, 'later'));
  const feed = feedOf({
    dana: [
      message('dana', 1, TEN - 11 * HOUR, 'the day before'),
      message('dana', 2, TEN, 'The code is 1234.'),
      message('dana', 3, TEN + 1, 'Thank you.', true),
      message('dana', 4, TEN + 2, 'See you.'),
      ...late,
    ],
    kim: [message('kim', 1, TEN, 'Is somebody there?')],
    lee: [message('lee', 1, TEN, 'Which boat?'), message('lee', 2, TEN + 1, 'The Harbor boat.', true)],
  });
  const { items, isCut } = await feed.scan(account, DAY, {}, look);
  assert.equal(isCut, false);
  assert.deepEqual(
    items.map((i) => [i.by?.handle.value ?? 'owner', i.said, i.people.map((p) => p.handle.value)]),
    [
      ['dana', 'The code is [hidden].\nSee you.', []],
      ['owner', 'Thank you.', ['dana']],
      ['lee', 'Which boat?', []],
      ['owner', 'The Harbor boat.', ['lee']],
    ],
  );
  assert.deepEqual(
    items.map((i) => [i.labels.untrusted, i.begins]),
    items.map((i) => [i.by !== null, false]),
  );
  // It reads as it did, and one that nobody has any more is gone.
  const source = (ref: (typeof items)[number]['ref']): Source => ({ ref }) as Source;
  const [theirs, own] = items;
  assert.ok(own !== undefined && theirs !== undefined);
  assert.deepEqual(await feed.read(account, source(own.ref), {}), { text: 'Thank you.' });
  assert.equal(await feedOf({}).read(account, source(theirs.ref), {}), 'gone');
});
