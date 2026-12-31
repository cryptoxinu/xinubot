import { audienceOfRun } from '../../engine/automation-visibility.ts';
import { noticeThread } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import { threadRecord } from '../../store/thread-record.ts';
import { goesOnThere } from '../../voices/reply-to.ts';
import type { Draft } from './drafts.ts';
import type { MandateParts } from './parts.ts';
import { findMandate } from './rows.ts';

/** For whom a sheet is: the device whose private talk asked for it, or null for every device of the owner. */
export type For = string | null;

/** What a run asks for is for whoever its work is for. Where nobody can say, it is for those who see the talk of the run. */
export function forRun(r: Reader, runId: string): For {
  const its = audienceOfRun(r, runId);
  if (its === 'space') return null;
  if (its !== 'nobody') return its.device;
  const row = r
    .prepare('SELECT h.private_to FROM runs o JOIN threads h ON h.id = o.thread_id WHERE o.id = ?')
    .get([runId]);
  return typeof row?.['private_to'] === 'string' ? row['private_to'] : null;
}
/** A sheet that a private talk asked for, or that changes a mandate of one. */
export const forDraft = (r: Reader, d: Pick<Draft, 'mandateId' | 'runId'>): For =>
  (d.runId === undefined ? null : forRun(r, d.runId)) ?? findMandate(r, d.mandateId)?.privateTo ?? null;

/** Who reads the talk in which this card stands. Undefined: there is no such card. */
export function audienceOfCard(r: Reader, cardId: string): For | undefined {
  const row = r
    .prepare('SELECT h.private_to FROM cards c JOIN threads h ON h.id = c.thread_id WHERE c.id = ?')
    .get([cardId]);
  return row === undefined ? undefined : typeof row['private_to'] === 'string' ? row['private_to'] : null;
}

export const isShownTo = (whose: For | undefined, deviceId: string): boolean =>
  (whose ?? null) === null || whose === deviceId;

/** Whether the device that this is for is still one of the owner's. */
export const isThere = (r: Reader, whose: For): boolean =>
  whose === null ||
  r.prepare("SELECT 1 AS n FROM devices WHERE id = ? AND state = 'enrolled'").get([whose]) !== undefined;

/**
 * The talk in which the owner hears of a mandate by itself: a shared one of its space, or one of the device that it is
 * for. Null where there is none.
 */
export function talkFor(
  t: Pick<Tx, 'prepare'>,
  m: { privateTo?: string; bot: string; space: string },
): string | null {
  if (m.privateTo === undefined) return noticeThread(t, [m.space]);
  const row = t
    .prepare(
      `SELECT id FROM threads WHERE archived_at IS NULL AND private_to = ?
       ORDER BY space = ? DESC, bot = ? DESC, id DESC LIMIT 1`,
    )
    .get([m.privateTo, m.space, m.bot]);
  return row === undefined ? null : String(row['id']);
}

/**
 * The same, for what the owner has to hear or to sign: where they have put away every talk of the device that it is for, a
 * new one opens there. No other device is told in its place, and a device that was removed gets none.
 */
export function openTalkFor(
  p: Pick<MandateParts, 'clock' | 'newId'>,
  t: Tx,
  m: { privateTo?: string; bot: string; space: string },
): string | null {
  const there = talkFor(t, m);
  if (there !== null || m.privateTo === undefined || !isThere(t, m.privateTo)) return there;
  const id = p.newId('thr');
  const labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
  t.prepare(
    `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, private_to, created_at)
     VALUES (?, ?, ?, 'Notices', 1, ?, '[]', ?, ?)`,
  ).run([id, m.bot, m.space, JSON.stringify(labels), m.privateTo, p.clock.now()]);
  // It goes on from no other talk: it is there for what the owner hears of a mandate and signs of it.
  goesOnThere(t, id, null, p.clock.now());
  const thread = threadRecord(t.prepare('SELECT * FROM threads WHERE id = ?').get([id]) ?? {});
  t.append({ type: 'thread.created', threadId: id, payload: { thread } });
  return id;
}
