import type { CallAgreed, CallCosts, CallLine, CallNeed } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Row, Tx } from '../../store/index.ts';

/* The rows of a call that runs: how it stands, and what is said, line by line. Nothing here is a sound. */

export interface TalkRow {
  callId: string;
  way: 'out' | 'in';
  runId: string;
  threadId: string;
  cursor: number;
  rev: number;
  since: number | null;
  needs: CallNeed | null;
  needsUntil: number | null;
  owner: 'called' | 'on' | null;
  by: 'app' | 'phone' | null;
  waits: boolean;
  agreed: CallAgreed[];
  left: string[];
  isKept: boolean;
  costs: CallCosts | null;
  endedAt: number | null;
}
const nullable = <T extends string | number>(v: unknown): T | null => (v ?? null) as T | null;
const talkOf = (r: Row): TalkRow => ({
  ...{ callId: String(r['call_id']), way: r['way'] as TalkRow['way'], runId: String(r['run_id']) },
  ...{ threadId: String(r['thread_id']), cursor: Number(r['cursor']), rev: Number(r['rev']) },
  ...{ since: nullable<number>(r['since']), needs: nullable<CallNeed>(r['needs']) },
  ...{ needsUntil: nullable<number>(r['needs_until']), owner: nullable<'called' | 'on'>(r['owner']) },
  ...{ by: nullable<'app' | 'phone'>(r['owner_by']), waits: r['waits'] === 1, isKept: r['is_kept'] === 1 },
  ...{
    agreed: JSON.parse(String(r['agreed'])) as CallAgreed[],
    left: JSON.parse(String(r['left_open'])) as string[],
  },
  costs: r['costs'] === null ? null : (JSON.parse(String(r['costs'])) as CallCosts),
  endedAt: nullable<number>(r['ended_at']),
});

export function findTalk(r: Reader, callId: string): TalkRow | null {
  const row = r.prepare('SELECT * FROM call_talks WHERE call_id = ?').get([callId]);
  return row === undefined ? null : talkOf(row);
}
export function talkOfRun(r: Reader, runId: string): TalkRow | null {
  const row = r.prepare('SELECT * FROM call_talks WHERE run_id = ?').get([runId]);
  return row === undefined ? null : talkOf(row);
}
export const openTalks = (r: Reader): TalkRow[] =>
  r.prepare('SELECT * FROM call_talks WHERE ended_at IS NULL ORDER BY rowid').all([]).map(talkOf);

/**
 * Begins the talk of a call, once. Its run is one of its own that no worker has: a phone follows this call by it, and
 * what else runs in the chat stays as it is.
 */
export function beginTalk(
  t: Tx,
  o: { callId: string; way: 'out' | 'in'; threadId: string; newId: (kind: 'run') => string; now: number },
): TalkRow {
  const there = findTalk(t, o.callId);
  if (there !== null) return there;
  const runId = quietRun(t, o);
  t.prepare(
    'INSERT INTO call_talks (call_id, way, run_id, thread_id, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run([...[o.callId, o.way, runId, o.threadId, o.now]]);
  return findTalk(t, o.callId) as TalkRow;
}

/**
 * A run that no worker has. What is paid for stands under it, and a phone can follow it. `mostMicro`: what may be paid
 * under it, as a run without a sum of its own is refused every request. `attended`: the owner is waiting for it.
 */
export function quietRun(
  t: Tx,
  o: { threadId: string; newId: (kind: 'run') => string; now: number; mostMicro?: number; attended?: true },
): string {
  const runId = o.newId('run');
  t.prepare(
    `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
       spent_micro, generation, created_at, ended_at)
     SELECT ?1, ?1, id, bot, space, 'automation', 'ask', ?4, 'succeeded', '', 'native', ?5, 0, 0, ?2, ?2
     FROM threads WHERE id = ?3`,
  ).run([runId, o.now, o.threadId, Number(o.attended === true), o.mostMicro ?? 0]);
  return runId;
}

type Change = Partial<
  Pick<TalkRow, 'cursor' | 'since' | 'needs' | 'needsUntil' | 'owner' | 'by' | 'waits' | 'agreed' | 'left'>
>;
const COLUMN: Readonly<Record<keyof Change, string>> = {
  ...{ cursor: 'cursor', since: 'since', needs: 'needs', needsUntil: 'needs_until', owner: 'owner' },
  ...{ by: 'owner_by', waits: 'waits', agreed: 'agreed', left: 'left_open' },
};
const valueOf = (v: unknown): string | number | null =>
  typeof v === 'object' && v !== null
    ? JSON.stringify(v)
    : typeof v === 'boolean'
      ? Number(v)
      : (v as string | number | null);
export function setTalk(t: Tx, callId: string, change: Change): void {
  const all = Object.entries(change) as [keyof Change, unknown][];
  if (all.length === 0) return;
  t.prepare(
    `UPDATE call_talks SET ${all.map(([k]) => `${COLUMN[k]} = ?`).join(', ')} WHERE call_id = ? AND ended_at IS NULL`,
  ).run([...all.map(([, v]) => valueOf(v)), callId]);
}

export interface Said {
  /** The same for one line, however often it is told. */
  key: string;
  who: CallLine['who'];
  text: string;
  state: CallLine['state'];
  at: number;
}
const MOST_TEXT = 4000;

/** Writes a line, or what it is now. Nothing is written of a call whose words were purged, or that is over. */
export function putLine(t: Tx, callId: string, s: Said, now: number): void {
  const talk = findTalk(t, callId);
  if (talk === null || talk.endedAt !== null) return;
  const text = t.clean(s.text, talk.threadId).slice(0, MOST_TEXT);
  const old = t
    .prepare('SELECT n, text, state FROM call_lines_now WHERE call_id = ? AND line_key = ?')
    .get([callId, s.key]);
  if (old !== undefined && old['text'] === text && old['state'] === s.state) return;
  // A line that is whole does not become unsure again, however late the word of that comes.
  if (old !== undefined && old['state'] !== 'hearing' && s.state === 'hearing') return;
  const rev = talk.rev + 1;
  if (old === undefined) {
    if (text === '') return;
    const n = Number(
      t.prepare('SELECT count(*) AS n FROM call_lines_now WHERE call_id = ?').get([callId])?.['n'] ?? 0,
    );
    t.prepare(
      `INSERT INTO call_lines_now (call_id, n, rev, line_key, who, text, state, at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([callId, n, rev, s.key, s.who, text, s.state, s.at, now]);
  } else
    t.prepare(
      'UPDATE call_lines_now SET rev = ?, text = ?, state = ? WHERE call_id = ? AND line_key = ?',
    ).run([...[rev, text, s.state, callId, s.key]]);
  t.prepare('UPDATE call_talks SET rev = ? WHERE call_id = ?').run([rev, callId]);
}

const lineOf = (r: Row): CallLine => ({
  ...{ n: Number(r['n']), rev: Number(r['rev']), who: r['who'] as CallLine['who'], text: String(r['text']) },
  ...{ state: r['state'] as CallLine['state'], at: Number(r['at']) },
});
/** Every line that is another since this one, by its place. */
export function linesAfter(r: Reader, talk: TalkRow, after: number): CallLine[] {
  const table = talk.endedAt === null ? 'call_lines_now' : 'call_lines';
  return r
    .prepare(`SELECT * FROM ${table} WHERE call_id = ? AND rev > ? ORDER BY n`)
    .all([talk.callId, after])
    .map(lineOf);
}

/** All that the other side has said whole in a call that runs, in its order. */
export const saidByThem = (r: Reader, callId: string): string[] =>
  r
    .prepare(
      "SELECT text FROM call_lines_now WHERE call_id = ? AND who = 'them' AND state = 'said' ORDER BY n",
    )
    .all([callId])
    .map((x) => String(x['text']));

/**
 * Ends the talk. Its lines go, and are kept only where the owner wants that. What was still being heard then is not sure,
 * and says so. Gives all lines as they are now at the end, so that every app has the same last text.
 */
export function endTalk(
  t: Tx,
  callId: string,
  o: { keeps: boolean; costs: CallCosts | null; now: number },
): CallLine[] {
  const talk = findTalk(t, callId);
  if (talk === null || talk.endedAt !== null) return [];
  let { rev } = talk;
  for (const { n, state } of linesAfter(t, talk, 0)) {
    if (state !== 'hearing') continue;
    rev += 1;
    t.prepare("UPDATE call_lines_now SET state = 'cut', rev = ? WHERE call_id = ? AND n = ?").run([
      ...[rev, callId, n],
    ]);
  }
  const all = linesAfter(t, talk, 0);
  if (o.keeps)
    t.prepare(
      `INSERT INTO call_lines (call_id, n, rev, line_key, who, text, state, at, created_at)
       SELECT call_id, n, rev, line_key, who, text, state, at, created_at
       FROM call_lines_now WHERE call_id = ? AND text <> ''`,
    ).run([callId]);
  t.prepare('DELETE FROM call_lines_now WHERE call_id = ?').run([callId]);
  t.prepare(
    `UPDATE call_talks SET ended_at = ?, is_kept = ?, needs = NULL, needs_until = NULL, owner = NULL, owner_by = NULL,
       waits = 0, costs = ?, rev = ? WHERE call_id = ?`,
  ).run([o.now, Number(o.keeps), o.costs === null ? null : JSON.stringify(o.costs), rev, callId]);
  return all;
}
