import type { Labels } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { labelled } from '../../memory/retrieve/block.ts';
import type { BlobStore } from '../../store/index.ts';
import type { StoredCall } from '../../tools/stored.ts';
import { hasOfSamples } from '../../voices/from-samples.ts';
import { ownerWords } from '../../voices/relations.ts';
import type { Draft } from '../../voices/types.ts';

/** So far back a chat is looked at. A card is drawn within one transaction. */
const MOST_READ = 40;
const MOST_ASKED = 20;

interface Read {
  sources: readonly string[];
  text: string;
}
/** What the tools have read of private things in the chat of this draft, the newest first. */
function readIn(r: Reader, blobs: Pick<BlobStore, 'readNow'>, threadId: string): Read[] {
  return r
    .prepare(
      `SELECT s.result_blob, s.labels FROM runs x JOIN steps s ON s.run_id = x.id
       WHERE x.thread_id = ? AND s.kind = 'tool' AND s.status = 'done' AND s.result_blob IS NOT NULL
         AND s.tool <> 'draft_message' AND s.labels ->> '$.private' = 1
       ORDER BY s.rowid DESC LIMIT ${MOST_READ}`,
    )
    .all([threadId])
    .flatMap((s) => {
      const bytes = blobs.readNow(String(s['result_blob']));
      if (bytes === null) return [];
      const { result } = JSON.parse(new TextDecoder().decode(bytes)) as Partial<StoredCall>;
      const text = (result?.content ?? []).flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
      const { privateSources } = JSON.parse(String(s['labels'])) as Labels;
      return [{ sources: privateSources, text }];
    });
}
/** What memory has given to that chat by itself, the newest first. */
const recalledIn = (r: Reader, threadId: string): Read[] =>
  r
    .prepare(
      `SELECT DISTINCT x.id, x.text, x.labels, x.space, x.sensitivity FROM (
         SELECT l.items FROM runs r JOIN recall_log l ON l.run_id = r.id
         WHERE r.thread_id = ? ORDER BY l.rowid DESC LIMIT ${MOST_READ}) l, json_each(l.items) i
       JOIN (SELECT id, concat_ws(' ', nullif(subject, 'owner'), value, reason) AS text, labels, space, sensitivity FROM facts
         UNION ALL SELECT id, text, labels, space, 'normal' FROM chunks) x ON x.id = i.value ->> 'ref'`,
    )
    .all([threadId])
    .map((x) => {
      const labels = JSON.parse(String(x['labels'])) as Labels;
      const space = x['space'] as string | null;
      const { privateSources } = labelled(labels, space, x['sensitivity'] === 'sensitive');
      return { sources: privateSources, text: String(x['text']) };
    });
/** The owner's own words in that chat. What they have said themself they may say to everybody. */
const saidIn = (r: Reader, threadId: string): string[] =>
  r
    .prepare(
      `SELECT run_id FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NOT NULL
       GROUP BY run_id ORDER BY max(rowid) DESC LIMIT ${MOST_ASKED}`,
    )
    .all([threadId])
    .map((m) => ownerWords(r, String(m['run_id'])));

/**
 * The private sources of which something stands in this text: a name, a figure, an address or a run of words that was read
 * or remembered there and that the owner has not said. That a chat has read something private says nothing yet of its next post.
 */
export function privateIn(
  r: Reader,
  blobs: Pick<BlobStore, 'readNow'>,
  { d, text, sources }: { d: Pick<Draft, 'threadId'>; text: string; sources: readonly string[] },
): string[] {
  if (sources.length === 0) return [];
  const read = [...readIn(r, blobs, d.threadId), ...recalledIn(r, d.threadId)];
  if (read.length === 0) return [];
  const about = { said: saidIn(r, d.threadId), names: [], people: [], language: 'en' };
  return sources.filter((s) => {
    const samples = read.filter((one) => one.sources.includes(s)).map((one) => one.text);
    return hasOfSamples({ text }, { ...about, samples });
  });
}
