import type { MessageBlock } from '@xinu/proto';
import type { SqlDriver } from '../store/index.ts';
import { contextOf } from './followup.ts';
import { gather } from './gather.ts';
import { type Kind, KINDS } from './kinds.ts';
import type { Before } from './recognise.ts';

/** How long a message is read together with the next one. */
const TOGETHER_MS = 5 * 60_000;

/** `item`: what that message gave last. */
export type Earlier = Before & { title: string; item?: string };

/** What the owner's last message in this thread leaves open for the next one, and what the thing is called. */
export function earlier(r: Pick<SqlDriver, 'prepare'>, thread: string, now: number): Earlier | undefined {
  const last = r
    .prepare(
      `SELECT id, blocks FROM messages WHERE thread_id = ? AND source = 'owner' AND created_at > ?
       AND NOT EXISTS (SELECT 1 FROM vault_kept WHERE source = messages.id) ORDER BY id DESC LIMIT 1`,
    )
    .get([thread, now - TOGETHER_MS]);
  if (last === undefined) return undefined;
  const block = (JSON.parse(String(last['blocks'])) as MessageBlock[]).findLast((b) => b.type === 'text');
  if (block === undefined) return undefined;
  const chips = (block.ranges ?? []).flatMap((x) =>
    x.kind === 'vault' && x.item !== undefined ? [x.item] : [],
  );
  const items = chips.flatMap((id) => {
    const item = r.prepare('SELECT kind, title FROM vault_items WHERE id = ?').get([id]);
    return item === undefined ? [] : [{ id, kind: item['kind'] as Kind, title: String(item['title']) }];
  });
  const gave = items.map(({ kind }) => ({ kind, field: KINDS[kind].secret[0] ?? '' }));
  const before = contextOf(block.text, gave);
  if (before === undefined) return undefined;
  const item = items.at(-1);
  return before.gave && item !== undefined
    ? { ...before, title: item.title, item: item.id }
    : { ...before, title: nameIn(block.text, before) };
}

/** So many messages back, and so much of each, a reader is told to understand the one that comes now. */
const MOST_SAID = 3;
const MOST_OF_EACH = 300;

/**
 * What was said in this thread just before: the owner's last messages, and the question of the bot when that came last.
 * It is told to the reader on this Mac alone, and values that were taken out of it are stand-ins in it.
 */
export function saidBefore(r: Pick<SqlDriver, 'prepare'>, thread: string, now: number): string | undefined {
  const rows = r
    .prepare(
      `SELECT role, blocks FROM messages WHERE thread_id = ? AND role IN ('owner', 'bot') AND created_at > ?
       ORDER BY id DESC LIMIT ?`,
    )
    .all([thread, now - TOGETHER_MS, 2 * MOST_SAID]);
  const texts = rows.map(({ role, blocks }) => ({
    isOwner: role === 'owner',
    text: (JSON.parse(String(blocks)) as MessageBlock[])
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join('\n')
      .slice(-MOST_OF_EACH)
      .toWellFormed()
      .trim(),
  }));
  const asked = texts[0]?.isOwner === false ? (/[^.!?\n]*\?\s*$/.exec(texts[0].text)?.[0].trim() ?? '') : '';
  const own = texts.flatMap((x) => (x.isOwner && x.text !== '' ? [x.text] : [])).slice(0, MOST_SAID);
  const said = [...own.reverse(), ...(asked === '' ? [] : [asked])].join('\n');
  return said === '' ? undefined : said;
}

/** The name that the words give to a value that is still to come: "Cabin" in "the wifi password at the cabin is". */
function nameIn(text: string, { kind, field }: Before): string {
  const [start, end] = [text.length + 1, text.length + 2];
  const [thing] = gather([`${text} 0`], [[{ start, end, kind, field, by: 'word' }]]);
  return thing?.title ?? '';
}
