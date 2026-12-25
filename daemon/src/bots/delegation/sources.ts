import type { Json, JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { startOf } from '../../memory/dates.ts';
import type { StoredCall } from '../../tools/stored.ts';
import { holds, plain } from '../../memory/tombstones.ts';
import { MAX_SOURCES, type PeerAnswer } from './peer-block.ts';

type Source = PeerAnswer['sources'][number];
const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const listed = (v: Json | undefined): JsonObject[] => (Array.isArray(v) ? v.filter(isObject) : []);
const SAFE = /^[\w.:@/ -]{1,200}$/;

/** What a run has read that has a date: with the date of the thing itself, and not when it was read (rule 20). */
export function sourcesOf(r: Reader, runId: string, blob: (sha256: string) => Buffer | null): Source[] {
  const found = new Map<string, number>();
  const add = (ref: Json | undefined, at: number): void => {
    if (typeof ref === 'string' && SAFE.test(ref) && Number.isFinite(at)) found.set(ref, at);
  };
  const zone = ownerZone(r);
  // What came by itself with the prompt.
  const recalled = r
    .prepare(
      `SELECT i.value ->> 'ref' AS ref, coalesce(f.valid_from, m.created_at, c.created_at) AS at
       FROM recall_log l, json_each(l.items) i
         LEFT JOIN facts f ON f.id = i.value ->> 'ref' LEFT JOIN chunks c ON c.id = i.value ->> 'ref'
         LEFT JOIN messages m ON m.id = c.path
       WHERE l.run_id = ?`,
    )
    .all([runId]);
  for (const x of recalled) if (x['at'] !== null) add(String(x['ref']), Number(x['at']));
  for (const { call, value } of resultsOf(r, 'run_id = ?', runId, blob)) {
    if (call === 'memory') for (const i of listed(value['items'])) add(i['ref'], dayStart(i['since'], zone));
    if (call === 'session_search')
      for (const m of [...listed(value['hits']), ...listed(value['messages'])])
        add(m['messageId'], Number(m['at']));
    // The name alone: where a file lies is nobody else's to know.
    if (call === 'files' && typeof value['path'] === 'string')
      add(value['path'].split('/').at(-1), Number(value['modifiedAt'] ?? NaN));
  }
  return [...found]
    .map(([ref, at]) => ({ ref, at }))
    .sort((a, b) => b.at - a.at || (a.ref < b.ref ? -1 : 1))
    .slice(0, MAX_SOURCES);
}

/** What the tools that read what is kept have given. */
function* resultsOf(
  r: Reader,
  where: 'run_id = ?' | 'run_id IN (SELECT id FROM runs WHERE thread_id = ?)',
  id: string,
  blob: (sha256: string) => Buffer | null,
): Generator<{ call: string; value: JsonObject }> {
  const steps = r
    .prepare(
      `SELECT result_blob FROM steps WHERE ${where} AND kind = 'tool' AND status = 'done'
         AND tool IN ('memory', 'session_search', 'files') AND result_blob IS NOT NULL ORDER BY run_id, n`,
    )
    .all([id]);
  for (const s of steps) {
    const { call, value } = read(blob(String(s['result_blob'])), blob);
    if (value !== null) yield { call, value };
  }
}

/** A fact that is kept, with the message that it came from. */
export interface KeptFact {
  id: string;
  value: string;
  sourceMsg: string | null;
}
/**
 * Whether one of these facts was shown in a thread: it came with a prompt there, a tool found it, or the owner told it
 * there. A round of another chat shows what was told in it, and a note what stands in it (R-543).
 */
export function isAnyShown(
  r: Reader,
  threadId: string,
  facts: readonly KeptFact[],
  blob: (sha256: string) => Buffer | null,
): boolean {
  if (facts.length === 0) return false;
  const refs = new Set(
    r
      .prepare(
        `SELECT DISTINCT i.value ->> 'ref' AS ref FROM recall_log l JOIN runs r ON r.id = l.run_id, json_each(l.items) i
         WHERE r.thread_id = ?`,
      )
      .all([threadId])
      .map((x) => String(x['ref'])),
  );
  const add = (ref: Json | undefined): void => {
    if (typeof ref === 'string') refs.add(ref);
  };
  for (const { call, value } of resultsOf(
    ...([r, 'run_id IN (SELECT id FROM runs WHERE thread_id = ?)', threadId, blob] as const),
  )) {
    if (call === 'memory') for (const i of listed(value['items'])) add(i['ref']);
    if (call === 'session_search')
      for (const m of [...listed(value['hits']), ...listed(value['messages'])]) add(m['messageId']);
  }
  const inRound = r.prepare(
    `SELECT 1 FROM messages m JOIN chunks c ON c.kind = 'round' AND c.file_sha = m.run_id
     WHERE m.id = ? AND c.id IN (SELECT value FROM json_each(?))`,
  );
  const toldIn = r.prepare('SELECT 1 FROM messages WHERE id = ? AND thread_id = ?');
  const given = JSON.stringify([...refs]);
  const texts = r
    .prepare("SELECT text FROM chunks WHERE id IN (SELECT value FROM json_each(?)) AND kind <> 'round'")
    .all([given])
    .map((c) => plain(String(c['text'])));
  return facts.some(
    (f) =>
      refs.has(f.id) ||
      (f.sourceMsg !== null &&
        (refs.has(f.sourceMsg) ||
          toldIn.get([f.sourceMsg, threadId]) !== undefined ||
          inRound.get([f.sourceMsg, given]) !== undefined)) ||
      texts.some((text) => holds(text, plain(f.value))),
  );
}

const dayStart = (day: Json | undefined, zone: string): number =>
  typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? startOf(day, zone) : NaN;

function read(
  data: Buffer | null,
  blob: (sha256: string) => Buffer | null,
): { call: string; value: JsonObject | null } {
  if (data === null) return { call: '', value: null };
  const { call, result } = JSON.parse(data.toString()) as StoredCall;
  const first = result?.content[0];
  // A long one was cut, and the whole of it is kept beside.
  const text =
    result?.full === undefined ? (first?.type === 'text' ? first.text : '') : blob(result.full)?.toString();
  try {
    const value = JSON.parse(text ?? '') as Json;
    return { call: call.name, value: isObject(value) ? value : null };
  } catch {
    return { call: call.name, value: null };
  }
}
