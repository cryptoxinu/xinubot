import type { Reader } from '../../../engine/rows.ts';
import type { BlobStore, Tx } from '../../../store/index.ts';
import { forgetInput, handedIn, putInput } from '../handed.ts';
import type { ImportReport, ReportItem } from '../types.ts';
import { type Counted, asCounted, countedIn } from './counted.ts';
import { shortOf } from './gone.ts';

/*
 * What a conversation was called stands in the report of the import that has kept it, and in what the first look has
 * counted. It says something of what was in it, so it goes with the conversation.
 */

type Blobs = Pick<BlobStore, 'addRef' | 'dropNow' | 'putIn' | 'readNow'>;
const REMOVED = 'one that was removed';

/** The conversations that were removed whole, by the short form of their keys. */
const goneWhole = (r: Reader): Set<string> =>
  new Set(
    r
      .prepare(
        'SELECT DISTINCT chat FROM imported_chats_gone WHERE from_position = 0 AND to_position IS NULL',
      )
      .all()
      .map((x) => String(x['chat'])),
  );

function withoutNames(item: ReportItem, gone: ReadonlySet<string>): ReportItem {
  const { chats = [], ...rest } = item;
  const names = chats.filter(([chat]) => gone.has(chat)).map(([, name]) => JSON.stringify(name));
  if (names.length === 0) return item;
  const left = chats.filter(([chat]) => !gone.has(chat));
  return {
    ...rest,
    notes: item.notes.map((note) => names.reduce((x, name) => x.replaceAll(name, REMOVED), note)),
    ...(left.length === 0 ? {} : { chats: left }),
  };
}
function inReports(t: Tx, gone: ReadonlySet<string>): void {
  const rows = t
    .prepare(
      `SELECT id, report FROM imports i WHERE EXISTS (
         SELECT 1 FROM json_each(i.report, '$.items') x WHERE json_type(x.value, '$.chats') = 'array')`,
    )
    .all();
  const put = t.prepare('UPDATE imports SET report = ? WHERE id = ?');
  for (const { id, report } of rows) {
    const was = JSON.parse(String(report)) as ImportReport;
    const items = was.items.map((i) => withoutNames(i, gone));
    if (items.some((i, n) => i !== was.items[n])) put.run([JSON.stringify({ ...was, items }), String(id)]);
  }
}

/** The same without the names of these. Null: it names none of them. */
function unnamed(counted: Counted, gone: ReadonlySet<string>): Counted | null {
  let isChanged = false;
  const all = [...counted].map(([path, { chats, beyond }]) => {
    const left = chats.map((c) => {
      if (c.name === '' || !gone.has(shortOf(c.key))) return c;
      isChanged = true;
      return { ...c, name: '' };
    });
    return [path, { chats: left, beyond }] as const;
  });
  return isChanged ? new Map(all) : null;
}
/** What was counted, as it may be written down now. */
export const withoutGone = (r: Reader, counted: Counted): Counted =>
  unnamed(counted, goneWhole(r)) ?? counted;
/** What was handed over is a file that never changes, so another one takes its place. */
function inHanded(t: Tx, blobs: Blobs, gone: ReadonlySet<string>): void {
  const rows = t.prepare('SELECT id, source_blob FROM imports WHERE source_blob IS NOT NULL').all();
  for (const { id, source_blob: blob } of rows) {
    const handed = handedIn(blobs, String(blob));
    const counted = countedIn(handed?.more ?? {});
    const left = counted === null ? null : unnamed(counted, gone);
    if (handed === null || left === null) continue;
    const now = putInput(t, blobs, { ...handed, more: { ...handed.more, ...asCounted(left) } });
    t.prepare('UPDATE imports SET source_blob = ? WHERE id = ?').run([now, String(id)]);
    blobs.dropNow(t, String(blob));
  }
}

/** Forgets what the conversations were called that were removed whole, wherever an import has written it. */
export function forgetNames(t: Tx, blobs: Blobs): void {
  const gone = goneWhole(t);
  if (gone.size === 0) return;
  // No tap can begin with such a list any more, so nothing has a use for what it had counted.
  const over = t
    .prepare(
      "SELECT id FROM imports WHERE state <> 'reading' AND source_blob IS NOT NULL AND report ->> '$.chatsGone' = 1",
    )
    .all();
  for (const { id } of over) forgetInput(t, blobs, String(id));
  inReports(t, gone);
  inHanded(t, blobs, gone);
}
