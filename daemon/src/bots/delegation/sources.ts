import type { Json, JsonObject, MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { startOf } from '../../memory/dates.ts';
import { ownWords } from '../../memory/pass/own-words.ts';
import { fromOwner } from '../../runtime/history.ts';
import type { Opening } from '../../runtime/session.ts';
import type { StoredCall } from '../../tools/stored.ts';
import { holds, placesOf, plain, wordsOnly } from '../../memory/tombstones.ts';
import { TALK } from '../../store/forks.ts';
import type { Row } from '../../store/index.ts';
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
  for (const { call, value } of resultsOf(r, runId, blob)) {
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
  runId: string,
  blob: (sha256: string) => Buffer | null,
): Generator<{ call: string; value: JsonObject }> {
  const steps = r
    .prepare(
      `SELECT result_blob FROM steps WHERE run_id = ? AND kind = 'tool' AND status = 'done'
         AND tool IN ('memory', 'session_search', 'files') AND result_blob IS NOT NULL ORDER BY n`,
    )
    .all([runId]);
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
 * Whether a fact was shown to this run: it came with its prompt, a tool of it found it, the owner told it in a message
 * that still stands in its prompt, or the notes there say it. What was shown to an earlier run of the chat is not: a long
 * chat would come to have been shown everything. A round of another chat shows what was told in it, and a note what
 * stands in it (R-543).
 */
export function shownTo(
  r: Reader,
  run: { id: string; threadId: string },
  blob: (sha256: string) => Buffer | null,
): (fact: KeptFact) => boolean {
  const refs = new Set(
    r
      .prepare(
        "SELECT DISTINCT i.value ->> 'ref' AS ref FROM recall_log l, json_each(l.items) i WHERE l.run_id = ?",
      )
      .all([run.id])
      .map((x) => String(x['ref'])),
  );
  const add = (ref: Json | undefined): void => {
    if (typeof ref === 'string') refs.add(ref);
  };
  for (const { call, value } of resultsOf(r, run.id, blob)) {
    if (call === 'memory')
      for (const i of listed(value['items'])) {
        add(i['ref']);
        // What was said of the same thing besides.
        if (Array.isArray(i['beside'])) i['beside'].forEach(add);
      }
    if (call === 'session_search')
      for (const m of [...listed(value['hits']), ...listed(value['messages'])]) add(m['messageId']);
  }
  const inRound = r.prepare(
    `SELECT 1 FROM messages m JOIN chunks c ON c.kind = 'round' AND c.file_sha = m.run_id
     WHERE m.id = ? AND c.id IN (SELECT value FROM json_each(?))`,
  );
  const given = JSON.stringify([...refs]);
  const texts = r
    .prepare("SELECT text FROM chunks WHERE id IN (SELECT value FROM json_each(?)) AND kind <> 'round'")
    .all([given])
    .map((c) => plain(String(c['text'])));
  const { stands, isNoted } = standing(r, run.threadId, blob);
  return (f) =>
    refs.has(f.id) ||
    (f.sourceMsg !== null &&
      (refs.has(f.sourceMsg) || stands(f.sourceMsg) || inRound.get([f.sourceMsg, given]) !== undefined)) ||
    isNoted(f.value) ||
    texts.some((text) => holds(text, plain(f.value)));
}

/**
 * What a run of this thread works with. `stands`: the messages of the owner that are still in it, all since the last
 * reset, and of what a summary has replaced only those that it gives word for word. `isNoted`: what its notes say.
 *
 * The words that a session keeps beside for its next notes (`Opening.words`) do not count: no model has read them yet.
 */
function standing(
  r: Reader,
  threadId: string,
  blob: (sha256: string) => Buffer | null,
): { stands: (messageId: string) => boolean; isNoted: (text: string) => boolean } {
  const session = r
    .prepare(
      `SELECT s.from_seq, s.started_at, s.observation_blob FROM sessions s JOIN threads t ON t.id = s.thread_id
       WHERE s.thread_id = ? AND s.session_no = t.session_no LIMIT 1`,
    )
    .get([threadId]);
  const fromSeq = Number(session?.['from_seq'] ?? 0);
  const shortened = session?.['observation_blob'] ?? null;
  const data = shortened === null ? null : blob(String(shortened));
  const opening = data === null ? null : (JSON.parse(data.toString()) as Partial<Opening>);
  const entries = opening?.entries ?? [];
  const runs = new Set(entries.flatMap((e) => (e.run !== undefined && fromOwner(e) ? [e.run] : [])));
  const noted = entries.flatMap((e) =>
    e.parts.flatMap((p) => (p.kind === 'notes' && p.block.type === 'text' ? [p.block.text] : [])),
  );
  const notes = ` ${wordsOnly(plain(noted.join('\n')))} `;
  const isNoted = (text: string): boolean => placesOf(notes, wordsOnly(plain(text))).length > 0;
  const find = r.prepare('SELECT thread_id, run_id, created_at, blocks FROM messages WHERE id = ?');
  // Nothing else of the daemon runs meanwhile, and a chat may be years old. What stands is among its last ones, so this goes
  // from the newest back.
  const isSinceReset = r.prepare(
    `SELECT 1 FROM events WHERE thread_id = ? AND type = 'message.created' AND seq > ?
       AND json_extract(payload, '$.message.id') = ?
     ORDER BY seq DESC LIMIT 1`,
  );
  // Of the talk that this one goes on from: until a reset, and as far as its session still has it.
  const isBefore = r.prepare(
    `${TALK} SELECT 1 FROM talk JOIN messages m ON m.thread_id = talk.thread AND m.n <= talk.last
     WHERE m.id = ?2 AND talk.thread <> ?1`,
  );
  const isKept = (m: Row): boolean => {
    if (shortened === null || Number(m['created_at']) >= Number(session?.['started_at'])) return true;
    return (
      runs.has(String(m['run_id'])) || isNoted(ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]))
    );
  };
  // Of most messages their own row says that they do not stand. Only for the others the events are looked through.
  const stands = (messageId: string): boolean => {
    const m = find.get([messageId]);
    if (m === undefined || !isKept(m)) return false;
    return m['thread_id'] === threadId
      ? isSinceReset.get([threadId, fromSeq, messageId]) !== undefined
      : fromSeq === 0 && shortened !== null && isBefore.get([threadId, messageId]) !== undefined;
  };
  return { stands, isNoted };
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
