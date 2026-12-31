import type { MeetingLine, MeetingNotes, MeetingRecord, MeetingSound, MeetingState } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/** A meeting with what only code needs to know of it. */
export interface Meeting extends MeetingRecord {
  /** How many lines there were when the bot was last told to write the notes. */
  told: number;
  /** When the owner ended it on another device. The Mac that listens has not said yet that it has heard of it. */
  stopAskedAt?: number;
}

const SELECT = `SELECT x.*, (SELECT count(*) FROM meeting_lines l WHERE l.meeting_id = x.id) AS lines FROM meetings x`;
/** Those that a bot may read in this talk (`?2`): of its space, without what the owner keeps to one device in another talk. */
const FOR_BOT = `x.space = ?1 AND (x.thread_id = ?2 OR EXISTS (
  SELECT 1 FROM threads h WHERE h.id = x.thread_id AND h.private_to IS NULL))`;

function rowOf(r: Record<string, unknown>): Meeting {
  const text = (name: string): string => String(r[name]);
  return {
    ...{ id: text('id'), threadId: text('thread_id'), deviceId: text('device_id') },
    ...{ bot: text('bot'), space: text('space'), title: text('title') },
    ...{ state: text('state') as MeetingState, sound: text('sound') as MeetingSound },
    ...{ startedAt: Number(r['started_at']), lines: Number(r['lines']), told: Number(r['told']) },
    ...(r['ended_at'] === null ? {} : { endedAt: Number(r['ended_at']) }),
    ...(r['notes'] === null ? {} : { notes: JSON.parse(text('notes')) as MeetingNotes }),
    ...(r['stop_asked_at'] === null ? {} : { stopAskedAt: Number(r['stop_asked_at']) }),
  };
}
export function recordOf(m: Meeting): MeetingRecord {
  const { told, stopAskedAt, ...record } = m;
  void told;
  void stopAskedAt;
  return record;
}

export function readMeeting(r: Reader, id: string): Meeting | null {
  const row = r.prepare(`${SELECT} WHERE x.id = ?`).get([id]);
  return row === undefined ? null : rowOf(row);
}
/** The newest first. `before`: older than this one. */
export function listMeetings(
  r: Reader,
  o: { before?: string; limit: number; sees: (threadId: string) => boolean },
): { meetings: Meeting[]; more: boolean } {
  const all = r
    .prepare(`${SELECT} WHERE ?1 IS NULL OR x.id < ?1 ORDER BY x.id DESC`)
    .all([o.before ?? null])
    .map(rowOf)
    .filter((m) => o.sees(m.threadId));
  return { meetings: all.slice(0, o.limit), more: all.length > o.limit };
}
export const meetingsForBot = (
  r: Reader,
  o: { space: string; threadId: string; before?: string; limit: number },
): Meeting[] =>
  r
    .prepare(`${SELECT} WHERE ${FOR_BOT} AND (?3 IS NULL OR x.id < ?3) ORDER BY x.id DESC LIMIT ?4`)
    .all([o.space, o.threadId, o.before ?? null, o.limit])
    .map(rowOf);
/** Those whose notes this run was told to write, in the order in which it was told. */
export const orderedIn = (r: Reader, runId: string): { meeting: Meeting; isDone: boolean }[] =>
  r
    .prepare(
      `SELECT x.*, o.is_done, (SELECT count(*) FROM meeting_lines l WHERE l.meeting_id = x.id) AS lines
       FROM meeting_runs o JOIN meetings x ON x.id = o.meeting_id
       WHERE o.run_id = ? AND o.is_order = 1 ORDER BY o.created_at, o.rowid`,
    )
    .all([runId])
    .map((row) => ({ meeting: rowOf(row), isDone: row['is_done'] === 1 }));
export function orderNotes(t: Tx, meetingId: string, runId: string, now: number): void {
  t.prepare(
    `INSERT INTO meeting_runs (meeting_id, run_id, is_order, is_done, created_at) VALUES (?, ?, 1, 0, ?)
     ON CONFLICT DO UPDATE SET is_order = 1, is_done = 0`,
  ).run([meetingId, runId, now]);
}
/** Before a run is given something of these: what it says afterwards may repeat it. */
export function noteReader(t: Tx, meetingIds: readonly string[], runId: string, now: number): void {
  const add = t.prepare(
    `INSERT INTO meeting_runs (meeting_id, run_id, is_order, is_done, created_at) VALUES (?, ?, 0, 1, ?)
     ON CONFLICT DO NOTHING`,
  );
  for (const id of meetingIds) add.run([id, runId, now]);
}

/** The one that is meant: the one named, else the newest of this talk, else the newest that the bot may read. */
export function meetingForBot(
  r: Reader,
  o: { space: string; threadId: string; id?: string },
): Meeting | null {
  const row = r
    .prepare(
      `${SELECT} WHERE ${FOR_BOT} AND (?3 IS NULL OR x.id = ?3) ORDER BY x.thread_id = ?2 DESC, x.id DESC LIMIT 1`,
    )
    .get([o.space, o.threadId, o.id ?? null]);
  return row === undefined ? null : rowOf(row);
}
/**
 * The one that a stop in this talk means: what is being taken for it, else the newest of those that it may see. Another
 * space, and a talk that the owner keeps to one device, have none here (R-680).
 */
export function takingForBot(r: Reader, o: { space: string; threadId: string }): Meeting | null {
  const row = r
    .prepare(
      `${SELECT} WHERE ${FOR_BOT} AND x.state = 'taking' ORDER BY x.thread_id = ?2 DESC, x.id DESC LIMIT 1`,
    )
    .get([o.space, o.threadId]);
  return row === undefined ? null : rowOf(row);
}
/** The newest of a talk, for the line that its bot reads before each message there. */
export function newestIn(r: Reader, threadId: string): Meeting | null {
  const row = r.prepare(`${SELECT} WHERE x.thread_id = ? ORDER BY x.id DESC LIMIT 1`).get([threadId]);
  return row === undefined ? null : rowOf(row);
}
export const openOn = (r: Reader, deviceId: string): Meeting[] =>
  r.prepare(`${SELECT} WHERE x.device_id = ? AND x.state = 'taking'`).all([deviceId]).map(rowOf);

export const linesOf = (r: Reader, id: string, from = 1): MeetingLine[] =>
  r
    .prepare('SELECT n, at, who, text FROM meeting_lines WHERE meeting_id = ? AND n >= ? ORDER BY n')
    .all([id, from])
    .map((l) => ({
      ...{ n: Number(l['n']), at: Number(l['at']) },
      ...{ who: l['who'] as MeetingLine['who'], text: String(l['text']) },
    }));

export function addMeeting(
  t: Tx,
  m: Omit<MeetingRecord, 'state' | 'lines' | 'endedAt' | 'notes'>,
  now: number,
): void {
  t.prepare(
    `INSERT INTO meetings (id, thread_id, device_id, bot, space, title, state, sound, told, started_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'taking', ?, 0, ?, ?)`,
  ).run([
    ...[m.id, m.threadId, m.deviceId, m.bot, m.space, t.clean(m.title, m.threadId)],
    ...[m.sound, m.startedAt, now],
  ]);
  changed(t, m.threadId, m.id, 'taking');
}
/** Each goes through the filter of the store, as any words of this talk do. One that is there already stays as it is. */
export function addLines(t: Tx, m: Meeting, lines: readonly MeetingLine[], now: number): void {
  const add = t.prepare(
    `INSERT INTO meeting_lines (meeting_id, n, at, who, text, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
  );
  for (const l of lines) add.run([m.id, l.n, l.at, l.who, t.clean(l.text, m.threadId), now]);
}
/** `told`: its bot is told of so many lines in the same transaction. */
export function endMeeting(t: Tx, m: Meeting, o: { at: number; told: number }): void {
  t.prepare(
    `UPDATE meetings SET state = iif(state = 'taking', 'ended', state), ended_at = ifnull(ended_at, ?), told = ?
     WHERE id = ?`,
  ).run([Math.max(o.at, m.startedAt), o.told, m.id]);
  if (m.state === 'taking') changed(t, m.threadId, m.id, 'ended');
}

/** The owner has ended it elsewhere. It stands until the Mac that listens says itself that it is over. */
export function askStop(t: Tx, id: string, now: number): void {
  t.prepare('UPDATE meetings SET stop_asked_at = ifnull(stop_asked_at, ?) WHERE id = ?').run([now, id]);
}
export function stopHeard(t: Tx, id: string): void {
  t.prepare('UPDATE meetings SET stop_asked_at = NULL WHERE id = ?').run([id]);
}
export const stopsFor = (r: Reader, deviceId: string): Meeting[] =>
  r
    .prepare(`${SELECT} WHERE x.device_id = ? AND x.stop_asked_at IS NOT NULL ORDER BY x.id`)
    .all([deviceId])
    .map(rowOf);

/** Stores the notes in the place of earlier ones. Refuses a place that is not in the transcript, and says which. */
export function writeNotes(t: Tx, runId: string, m: Meeting, notes: MeetingNotes, title?: string): void {
  if (m.state === 'taking')
    throw new XinuError('conflict', 'the meeting still goes on. Its notes are written once it is over');
  // Reading a transcript never assigns its notes. Check the assignment in the write transaction.
  if (!orderedIn(t, runId).some((o) => o.meeting.id === m.id))
    throw new XinuError('invalid_argument', 'write the notes only for the meeting assigned to this run', {
      field: 'id',
    });
  const there = new Set(linesOf(t, m.id).map((l) => l.n));
  const named = [notes.decisions, notes.tasks, notes.questions].flat().flatMap((p) => p.lines);
  const wrong = [...new Set(named.filter((n) => !there.has(n)))];
  if (wrong.length > 0)
    throw new XinuError(
      'invalid_argument',
      `the transcript has no line ${wrong.slice(0, 20).join(', ')}. Name the numbers in square brackets that \`read\` gives, and only where it was said`,
      { field: 'lines' },
    );
  const clean = (text: string): string => t.clean(text, m.threadId);
  const point = <P extends { text: string }>(p: P): P => ({ ...p, text: clean(p.text) });
  const stored: MeetingNotes = {
    ...{ at: notes.at, summary: clean(notes.summary) },
    ...{ decisions: notes.decisions.map(point), questions: notes.questions.map(point) },
    tasks: notes.tasks.map((k) => ({
      ...point(k),
      ...(k.who === undefined ? {} : { who: clean(k.who) }),
      ...(k.due === undefined ? {} : { due: clean(k.due) }),
    })),
  };
  // A name that the owner gave stays.
  t.prepare(
    `UPDATE meetings SET notes = ?, state = 'written', title = iif(title = '', ?, title) WHERE id = ?`,
  ).run([JSON.stringify(stored), clean(title ?? ''), m.id]);
  t.prepare('UPDATE meeting_runs SET is_done = 1 WHERE meeting_id = ?').run([m.id]);
  changed(t, m.threadId, m.id, 'written');
}

function changed(t: Tx, threadId: string, meetingId: string, state: MeetingState): void {
  t.append({ type: 'meeting.changed', threadId, payload: { meetingId, state } });
}
