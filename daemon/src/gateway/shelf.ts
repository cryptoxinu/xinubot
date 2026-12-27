import type { ThreadAnswer, ThreadPlaceRequest } from '@xinu/proto';
import { noticeThread, putNotice } from '../engine/health.ts';
import { registerSystemJob } from '../engine/registry.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { type RouteInput, mount } from '../routes.ts';
import { wallAt } from '../scheduler/cron.ts';
import { type Row, type Tx, cardRecord, cardWaits } from '../store/index.ts';
import { threadRecord } from '../store/thread-record.ts';
import { endReplies } from '../voices/reply-to.ts';
import { openFirst } from './open-thread.ts';
import type { Parts } from './parts.ts';
import { Visibility, hidden } from './private.ts';

/** The notice with which a talk comes back that slept until its day. */
export const AWAKE = 'talk_awake';
/** A talk comes back in the morning of its day, on the owner's clock. */
const MORNING = '08:00';

type Place = Pick<ThreadPlaceRequest, 'place' | 'until' | 'restoreUntil' | 'pinned'>;
interface Stands {
  archived: number | null;
  pinned: number | null;
  asleep: number | null;
}

const time = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const standsNow = (r: Row): Stands => ({
  archived: time(r['archived_at']),
  pinned: time(r['pinned_at']),
  asleep: time(r['asleep_until']),
});

const wrong = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field });
};

/** When a talk that sleeps until this day comes back. */
function morningOf(day: string, zone: string, now: number): number {
  let at: number;
  try {
    Temporal.PlainDate.from(day, { overflow: 'reject' });
    at = wallAt(`${day}T${MORNING}`, zone);
  } catch {
    return wrong(`"${day}" is no day such as 2027-01-19`, 'until');
  }
  return at > now ? at : wrong('choose a later day', 'until');
}

/**
 * Whether something is still being done for this talk, by its own bot or by one that it asked. What such work brings is
 * told in the talk, and nobody looks into one that is put away.
 */
const isAtWork = (t: Tx, id: string): boolean =>
  t
    .prepare(
      `SELECT 1 AS n FROM runs WHERE state IN ('queued', 'running', 'needs_owner') AND (thread_id = ?1
         OR parent_id IN (SELECT id FROM runs WHERE thread_id = ?1)
         OR root_id IN (SELECT id FROM runs WHERE thread_id = ?1)) LIMIT 1`,
    )
    .get([id]) !== undefined;

const waitingIn = (t: Tx, id: string): number =>
  t
    .prepare("SELECT * FROM cards WHERE thread_id = ? AND state = 'open'")
    .all([id])
    .filter((c) => cardWaits(cardRecord(c))).length;

/** What asks for the owner stands in the inbox, and that shows nothing of a talk that is put away. */
function assertIsDone(t: Tx, id: string): void {
  if (isAtWork(t, id))
    throw new XinuError('conflict', 'Something is still being done in this talk. Wait for it, or stop it.', {
      reason: 'at_work',
    });
  const count = waitingIn(t, id);
  if (count > 0)
    throw new XinuError(
      'conflict',
      `${count === 1 ? 'Something' : `${count} things`} in this talk still ${count === 1 ? 'waits' : 'wait'} for you.`,
      { reason: 'waits', count },
    );
}

/** Where it stands after this. */
function placed(t: Tx, now: number, was: Stands, { place, until, restoreUntil, pinned }: Place): Stands {
  if (place === undefined && pinned === undefined) return wrong('say where the talk belongs', 'place');
  if (restoreUntil !== undefined) {
    if (place !== 'asleep' || until !== undefined)
      wrong('restore a wake time only in place of a sleep day', 'restoreUntil');
    if (restoreUntil <= now) wrong('the old wake time has passed', 'restoreUntil');
  } else if ((until !== undefined) !== (place === 'asleep')) {
    wrong('only a talk that sleeps has a day', 'until');
  }
  const next = { ...was };
  if (place === 'list') Object.assign(next, { archived: null, asleep: null });
  if (place === 'away') Object.assign(next, { archived: was.archived ?? now, asleep: null, pinned: null });
  if (place === 'asleep')
    Object.assign(next, {
      archived: null,
      asleep: restoreUntil ?? morningOf(until ?? '', ownerZone(t), now),
    });
  if (pinned === true && next.archived !== null) wrong('a talk that is put away cannot be pinned', 'pinned');
  if (pinned !== undefined) next.pinned = pinned ? (was.pinned ?? now) : null;
  return next;
}

function write(t: Tx, id: string, s: Stands): void {
  t.prepare('UPDATE threads SET archived_at = ?, pinned_at = ?, asleep_until = ? WHERE id = ?').run([
    ...[s.archived, s.pinned, s.asleep],
    id,
  ]);
  const thread = threadRecord(t.prepare('SELECT * FROM threads WHERE id = ?').get([id]) ?? {});
  t.append({ type: 'thread.updated', threadId: id, payload: { thread } });
}

/** Puts a talk away, back, to sleep or on top. */
export function mountShelf({ host: h }: Parts): void {
  mount<RouteInput<ThreadPlaceRequest>, ThreadAnswer>('PUT /threads/{id}/place', {
    handle(t, { params, body }, c) {
      const id = params['id'] ?? '';
      const read = (): Row | undefined => t.prepare('SELECT * FROM threads WHERE id = ?').get([id]);
      const row = read();
      if (row === undefined || !new Visibility(t, c.deviceId).thread(id)) return hidden('thread');
      const was = standsNow(row);
      const next = placed(t, h().clock.now(), was, body);
      if (body.place !== undefined) {
        // That it came back is known by whoever moves it on.
        const told = t
          .prepare(
            `SELECT id FROM cards WHERE thread_id = ? AND state = 'open' AND kind = 'notice'
               AND json_extract(body, '$.code') = ?`,
          )
          .all([id, AWAKE]);
        for (const card of told)
          t.updateCard(String(card['id']), { state: 'resolved', resolvedBy: c.deviceId });
      }
      if (next.archived !== null && was.archived === null) {
        assertIsDone(t, id);
        endReplies(t, [id]);
      }
      const isOther = (Object.keys(next) as (keyof Stands)[]).some((k) => next[k] !== was[k]);
      if (isOther) write(t, id, next);
      // What a part of the host has to say needs a talk that every device sees.
      if (next.archived !== null && row['private_to'] === null && noticeThread(t) === null) openFirst(t, h());
      return { status: 200, response: { thread: threadRecord(read() ?? {}) } };
    },
  });
}

/** Brings the talks back whose day has come, each with a notice of its own. */
export function wakeTalks({ host: h }: Pick<Parts, 'host'>): void {
  const { store, clock } = h();
  const due = store.readTx((r) =>
    r.prepare('SELECT id FROM threads WHERE asleep_until <= ? ORDER BY asleep_until').all([clock.now()]),
  );
  for (const { id } of due)
    store.tx((t) => {
      const threadId = String(id);
      const row = t
        .prepare('SELECT * FROM threads WHERE id = ? AND asleep_until <= ?')
        .get([threadId, clock.now()]);
      if (row === undefined) return;
      const was = standsNow(row);
      write(t, threadId, { ...was, asleep: null });
      const day = new Intl.DateTimeFormat('en-GB', {
        ...{ weekday: 'long', day: 'numeric', month: 'long', timeZone: ownerZone(t) },
      }).format(was.asleep ?? clock.now());
      putNotice(t, { code: AWAKE, threadId, text: `This talk slept until ${day}. Here it is again.` });
    });
}

export const registerWaking = (p: Pick<Parts, 'host'>): void =>
  registerSystemJob('talks.wake', 'every@1m', () => Promise.try(() => wakeTalks(p)));
