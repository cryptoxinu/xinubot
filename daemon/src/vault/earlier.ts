import type { MessageBlock } from '@xinu/proto';
import { sitesIn } from '../policy/named-sites.ts';
import type { SqlDriver } from '../store/index.ts';
import { contextOf } from './followup.ts';
import { gather } from './gather.ts';
import { type Kind, KINDS } from './kinds.ts';
import type { Before } from './recognise.ts';

/** How long a message is read together with the next one. */
const TOGETHER_MS = 5 * 60_000;

/** `item`: what that message gave last. `site`: the only one that it names for a value that comes now (TK-35). */
export type Earlier = Before & { title: string; item?: string; site?: string };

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
  const sites = [...sitesIn(block)];
  return before.gave && item !== undefined
    ? { ...before, title: item.title, item: item.id }
    : { ...before, title: nameIn(block.text, before), ...(sites.length === 1 ? { site: sites[0] } : {}) };
}

/** The name that the words give to a value that is still to come: "Cabin" in "the wifi password at the cabin is". */
function nameIn(text: string, { kind, field }: Before): string {
  const [start, end] = [text.length + 1, text.length + 2];
  const [thing] = gather([`${text} 0`], [[{ start, end, kind, field, by: 'word' }]]);
  return thing?.title ?? '';
}
