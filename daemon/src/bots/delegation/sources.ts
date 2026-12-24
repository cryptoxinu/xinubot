import type { Json, JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { startOf } from '../../memory/dates.ts';
import type { StoredCall } from '../../tools/stored.ts';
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
  const steps = r
    .prepare(
      `SELECT result_blob FROM steps WHERE run_id = ? AND kind = 'tool' AND status = 'done'
         AND tool IN ('memory', 'session_search', 'files') AND result_blob IS NOT NULL ORDER BY n`,
    )
    .all([runId]);
  for (const s of steps) {
    const { call, value } = read(blob(String(s['result_blob'])), blob);
    if (value === null) continue;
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
