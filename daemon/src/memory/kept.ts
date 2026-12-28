import type { Labels } from '@xinu/proto';
import { ownerZone } from '../engine/zone.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { lineOf } from './retrieve/block.ts';
import type { HybridRetriever } from './retrieve/retriever.ts';
import { HIDDEN } from './tombstones.ts';
import type { Reader, SpaceContext } from './types.ts';

const MOST = 40;
const DAY = /\d{4}-\d{2}-\d{2}/g;
/** A number, a code, an address: what is worth nothing when it is nearly right. */
const EXACT = /(?=\S*\d)[\p{L}\d][\p{L}\d._/:-]{4,}|\S+@\S+|https?:\/\/\S+/u;

/**
 * What of a thread must not get lost when its words leave the prompt (rule 29): its open promises, the decisions in force
 * with their reasons, the preferences and the exact values that were said in it, each with its day. Code reads them from
 * the rows each time, so what was replaced or forgotten is not there, but what holds in its place, wherever that was
 * said. Two of which nobody knows which holds stand in one line, whichever of them was said here.
 */
export function keptOf(
  r: Reader,
  retriever: Pick<HybridRetriever, 'factsOf'>,
  ctx: SpaceContext,
): { text: string; labels: Labels } {
  const rows = r
    .prepare(
      `WITH RECURSIVE line(id) AS (
         SELECT f.id FROM facts f LEFT JOIN messages m ON m.id = f.source_msg
           WHERE m.thread_id = ?1 OR f.scope = 'thread:' || ?1
         UNION SELECT f.superseded_by FROM line JOIN facts f ON f.id = line.id WHERE f.superseded_by IS NOT NULL)
       SELECT f.id, f.kind, f.value FROM line JOIN facts f ON f.id = line.id
       WHERE f.valid_to IS NULL AND f.value <> '(none)'
         AND (f.kind <> 'promise' OR f.open = 1) AND f.id NOT IN (${HIDDEN})
       ORDER BY CASE f.kind WHEN 'promise' THEN 0 WHEN 'decision' THEN 1 WHEN 'preference' THEN 2 ELSE 3 END, f.n DESC`,
    )
    .all([ctx.threadId])
    .filter((f) => f['kind'] !== 'fact' || EXACT.test(String(f['value']).replace(DAY, ' ')))
    .slice(0, MOST)
    .map((f) => String(f['id']));
  // A group stands under its newest row, which need not be one of these.
  const items = retriever.factsOf(r, { ctx }, rows);
  const zone = ownerZone(r);
  return {
    text: items.map((i) => lineOf(i, zone)).join('\n'),
    labels: items.map((i) => i.labels).reduce(unionLabels, NONE),
  };
}
