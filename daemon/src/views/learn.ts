import type { Block, JsonObject, Labels, MessageBlock, View } from '@xinu/proto';
import { FOR_ONE_ELSE } from '../engine/unheard.ts';
import type { Tx } from '../store/index.ts';
import type { Example } from './help.ts';
import { isWorked, omit } from './rows.ts';
import type { StoredView } from './store.ts';
import { shortened } from './words.ts';

/**
 * What a bot learns from what the owner keeps (R-419): the view as an example, with the wish it came from. No model is
 * asked. Nothing that was read outside, nothing of a conversation that is private to one device, and nothing that was for
 * one model alone which never answered (R-736), becomes one.
 */

type Reader = Pick<Tx, 'prepare'>;

const MOST = 6;
const WISH_LENGTH = 200;
const ROWS_SHOWN = 3;
/** An example that is longer costs more than it teaches. */
const LONGEST = 4_000;

export interface OwnExample extends Example {
  labels: Labels;
}

/** One more that the owner liked: kept, or brought back. */
export function learnFrom(t: Tx, view: StoredView, now: number): void {
  // One that a part of the daemon composes teaches a bot nothing: it has made none of it.
  if (view.untrusted || view.whole.ready !== undefined || view.whole.free || view.whole.sketch) return;
  const row = t
    .prepare(
      `SELECT m.id, m.blocks FROM cards c JOIN threads h ON h.id = c.thread_id JOIN messages m ON m.run_id = c.run_id
       WHERE c.id = ? AND h.private_to IS NULL AND m.role = 'owner' AND m.source = 'owner'
         AND NOT ${FOR_ONE_ELSE}
       ORDER BY m.n LIMIT 1`,
    )
    .get([view.cardId]);
  if (row === undefined) return;
  const blocks = JSON.parse(String(row['blocks'])) as MessageBlock[];
  const said = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ');
  const wish = shortened(said.replace(/\s+/g, ' ').trim(), WISH_LENGTH);
  if (wish === '') return;
  t.prepare(
    `INSERT INTO view_examples (view_id, bot, message_id, wish, worth, created_at) VALUES (?, ?, ?, ?, 1, ?)
     ON CONFLICT (view_id) DO UPDATE SET worth = worth + 1`,
  ).run([view.id, view.bot, String(row['id']), wish, now]);
  t.prepare(
    `DELETE FROM view_examples WHERE bot = ?1 AND view_id NOT IN (
       SELECT view_id FROM view_examples WHERE bot = ?1 ORDER BY created_at DESC, view_id DESC LIMIT ${MOST})`,
  ).run([view.bot]);
}

/** One that was made simpler, or removed at once: its form was not what the owner wanted. */
export function unlearn(t: Tx, viewId: string): void {
  t.prepare('DELETE FROM view_examples WHERE view_id = ? AND worth <= 1').run([viewId]);
  t.prepare('UPDATE view_examples SET worth = worth - 1 WHERE view_id = ?').run([viewId]);
}

/** What the bot has learnt in this space, the best first. */
export function examplesOf(r: Reader, o: { bot: string; space: string }): OwnExample[] {
  return r
    .prepare(
      `SELECT e.wish, v.body, v.labels FROM view_examples e JOIN views v ON v.id = e.view_id
       WHERE e.bot = ? AND v.space = ? AND v.origin = 'trusted' AND v.kept_at IS NOT NULL AND v.removed_at IS NULL
       ORDER BY e.worth DESC, e.created_at DESC, e.view_id DESC`,
    )
    .all([o.bot, o.space])
    .flatMap((row): OwnExample[] => {
      const view = asExample(JSON.parse(String(row['body'])) as View);
      if (JSON.stringify(view).length > LONGEST) return [];
      const labels = JSON.parse(String(row['labels'])) as Labels;
      return [{ wish: String(row['wish']), words: [], view, labels }];
    });
}

/** Its form: a few rows of each block, none where a source gives them, and nothing that code sets. */
function asExample(view: View): JsonObject {
  const blocks = view.blocks.filter((b) => b.type !== 'left_out').map(short);
  const form = { ...omit(view, 'v', 'id', 'rev', 'asOf', 'fixed', 'simple', 'ready'), blocks };
  // What code has worked out from a source is no part of the form, and the bot may not be allowed to read it by now.
  const bare = (_: string, v: unknown): unknown => (isWorked(v) ? omit(v, 'result') : v);
  return JSON.parse(JSON.stringify(form, view.sources === undefined ? undefined : bare)) as JsonObject;
}

function short(b: Block): JsonObject {
  const all = b as unknown as JsonObject;
  const sourced = 'source' in b && b.source !== undefined;
  const rows = Object.entries(all).flatMap(([key, list]): [string, JsonObject[]][] =>
    (key === 'rows' || key === 'events') && Array.isArray(list) && !sourced
      ? [[key, list.slice(0, ROWS_SHOWN) as JsonObject[]]]
      : [],
  );
  return { ...omit(all, 'rows', 'events', 'more'), ...Object.fromEntries(rows) };
}
