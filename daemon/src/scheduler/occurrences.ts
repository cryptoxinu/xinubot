import type { JsonObject, Labels } from '@xinu/proto';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { jsonBlob } from '../tools/stored.ts';
import type { Automation, AutomationId } from './automation.ts';
import { followsOwner, isTimed } from './automation.ts';
import { type Firing as DueTime, decide } from './missed.ts';
import type { Parts } from './parts.ts';
import { isByHand } from './registries.ts';
import {
  OVER,
  type Occurrence,
  type OccurrenceState,
  type Stored,
  findAutomation,
  occurrencesWhere,
  patchStored,
  readOccurrence,
} from './rows.ts';
import { tappedOf } from './tag.ts';

FAULT: defineFaultPoints(
  'scheduler',
  ['fire', 'start', 'answer', 'settle'].flatMap((p) => [`before_occ_${p}`, `after_occ_${p}`]),
);

/** What starts an automation once. The key is unique for each automation, so the same thing starts it once. */
export interface Firing {
  key: string;
  event?: JsonObject;
  labels: Labels;
  /** Now, when absent. */
  dueAt?: number;
  /** It is over before it began, for this reason: it gets its row and no work. */
  over?: string;
  /** It stands for itself, whatever waits: what the owner typed is one entry, and the next one is another. */
  alone?: true;
}
export type Fired = 'created' | 'folded' | 'repeat' | 'skipped';

/** So many firings one occurrence stands for (rule 11). */
const MOST_FOLDED = 20;
/** So long after a member of a group fired the others wait, for one follow-up together (rule 35). */
const GROUP_WINDOW_MS = 60_000;
/** A follow-up has no event of its own. Keep new mail out of it, even while it waits for budget. */
const BOOKING_RETRY = 'booking-retry:';
const RETRY_AFTER_MS = 60_000;
/** Whether a firing still holds has to be known within a day. After that it is over, and the owner is told. */
const KNOWN_WITHIN_MS = 24 * 3_600_000;
/** So often in a row, since this Mac woke up or came back to the network. */
const FEWEST_TRIES = 3;
/** It is asked about every hour at least. What lies further apart is time in which nobody asked. */
const MOST_APART_MS = 2 * 3_600_000;
const MAX_RETRY_MS = 15 * RETRY_AFTER_MS;
export const retryOf = (o: Occurrence | undefined): string | undefined =>
  o?.key.startsWith(BOOKING_RETRY) === true ? o.key.slice(BOOKING_RETRY.length) : undefined;
export const isBooking = (a: Automation): boolean =>
  a.brief !== true && a.gate !== undefined && 'builtin' in a.gate && a.gate.builtin === 'booking.candidate';

/** The original firings pair each mailbox check with the event it vouches for. */
export function triggerOccurrences(
  r: Reader,
  a: Automation,
  all: readonly Occurrence[],
): readonly Occurrence[] {
  const [first] = all;
  const prior = retryOf(first);
  if (prior === undefined) return all;
  if (first === undefined || !isBooking(a)) return [];
  const [old] = occurrencesWhere(r, "id = ? AND bot = ? AND automation = ? AND reason = 'out_of_budget'", [
    prior,
    first.bot,
    first.slug,
  ]);
  return old === undefined ? [] : foldedIn(r, old).filter((o) => o.eventBlob !== undefined);
}

export const triggerKeys = (r: Reader, a: Automation, all: readonly Occurrence[]): string[] =>
  triggerOccurrences(r, a, all).map((o) => o.key);

/** The failed run keeps its own result and cost. True if its one follow-up is still waiting to begin. */
export function retryBooking(
  p: Parts,
  t: Tx,
  s: Stored,
  a: Automation,
  o: Occurrence,
  noRequest: boolean,
): boolean {
  if (!isBooking(a) || !s.enabled) return false;
  const followUp = retryOf(o) !== undefined;
  if (followUp && !noRequest) return false;
  const pending = t
    .prepare(
      `SELECT 1 FROM extracted_items WHERE space = ? AND extractor = 'booking' AND state = 'open'
       AND listed_by = ? LIMIT 1`,
    )
    .get([s.space, o.id]);
  if (pending === undefined) return false;
  if (followUp) {
    // The priority check admitted it but its first reservation did not fit. Keep its lease and
    // original trigger keys. Double the time since creation up to a quarter hour between attempts.
    const delay = Math.min(MAX_RETRY_MS, Math.max(RETRY_AFTER_MS, o.dueAt - o.createdAt));
    t.prepare(
      `UPDATE occurrences SET state = 'due', started_at = NULL, run_id = NULL, due_at = ? WHERE id = ?`,
    ).run([p.clock.now() + delay, o.id]);
    return true;
  }
  fire(
    p,
    t,
    s,
    {
      key: `${BOOKING_RETRY}${o.id}`,
      dueAt: p.clock.now() + RETRY_AFTER_MS,
      labels: o.labels ?? s.labels,
    },
    { alone: true },
  );
  return false;
}

export const STATE_STREAM = 'state';
/** What a job has found for the run of this firing, until that run is over. */
export const wakeKey = (occurrenceId: string): string => `wake:${occurrenceId}`;
export const stateAccount = ({ bot, slug }: AutomationId): string => `aut:${bot}/${slug}`;

const isThere = (r: Reader, id: AutomationId, key: string): boolean =>
  r
    .prepare('SELECT 1 AS n FROM occurrences WHERE bot = ? AND automation = ? AND trigger_key = ?')
    .get([id.bot, id.slug, key]) !== undefined;

/** The keys of the firings that wait or are at work, with those that are one with them. */
export const openKeys = (r: Reader, id: AutomationId): string[] =>
  r
    .prepare(
      `SELECT o.trigger_key FROM occurrences o LEFT JOIN occurrences head ON head.id = o.folded_into
       WHERE o.bot = ? AND o.automation = ?
         AND (o.state IN ('due', 'running') OR (o.state = 'coalesced' AND head.state IN ('due', 'running')))`,
    )
    .all([id.bot, id.slug])
    .map((row) => String(row['trigger_key']));

/** The later step of a firing, by the occurrence that it belongs to. It speaks of nothing that can have changed. */
const LATER = 'n:then:';
export const firstOf = (key: string): string | null =>
  key.startsWith(LATER) ? key.slice(LATER.length) : null;

/** The one that waits for its turn and has room for another firing. One of a later time stands for itself. */
function waiting(r: Reader, id: AutomationId, until: number): string | null {
  const row = r
    .prepare(
      `SELECT id, (SELECT count(*) FROM occurrences f WHERE f.folded_into = o.id) AS n FROM occurrences o
       WHERE bot = ? AND automation = ? AND state = 'due' AND started_at IS NULL AND due_at <= ?
         AND trigger_key NOT GLOB '${BOOKING_RETRY}*' AND trigger_key NOT GLOB '${LATER}*'
       ORDER BY due_at DESC, id DESC LIMIT 1`,
    )
    .get([id.bot, id.slug, until]);
  return row === undefined || Number(row['n']) + 1 >= MOST_FOLDED ? null : String(row['id']);
}

/** The end of the window that a firing of this group has opened, or null. Only one that began at once opens one. */
function windowEnd(r: Reader, id: AutomationId, now: number): number | null {
  const opened = r
    .prepare(
      `SELECT max(created_at) AS at FROM occurrences
       WHERE bot = ? AND automation = ? AND created_at > ? AND created_at <= ? AND due_at <= created_at
         AND state NOT IN ('coalesced', 'skipped') AND substr(trigger_key, 1, 2) <> 'n:'`,
    )
    .get([id.bot, id.slug, now - GROUP_WINDOW_MS, now])?.['at'];
  return typeof opened === 'number' ? opened + GROUP_WINDOW_MS : null;
}

interface Entry {
  state: OccurrenceState;
  key: string;
  dueAt: number;
  into?: string;
  reason?: string;
  firing?: Firing;
}
function insert(p: Parts, t: Tx, id: AutomationId, e: Entry): string {
  const now = p.clock.now();
  const own = p.newId('occ');
  const { event, labels } = e.firing ?? {};
  // Whoever starts it by hand wants the version that is in force now, and no other one in its place.
  const s = isByHand(e.key) ? findAutomation(t, id) : null;
  const blob =
    event === undefined ? null : jsonBlob(p.blobs(), event, { origin: 'untrusted', labels: labels ?? NONE });
  blob?.put(t);
  t.prepare(
    `INSERT INTO occurrences (id, bot, automation, trigger_key, due_at, state, folded_into, event_blob, reason, labels,
       ended_at, created_at, tapped)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[
      own,
      id.bot,
      id.slug,
      e.key,
      e.dueAt,
      e.state,
      e.into ?? null,
      blob?.sha256 ?? null,
      e.reason ?? null,
    ],
    ...[labels === undefined ? null : JSON.stringify(labels), OVER.includes(e.state) ? now : null, now],
    s === null ? null : tappedOf(s),
  ]);
  return own;
}

/** A rental can come back at the same hour. Keep the old attempt, but let a fresh look claim its
 * key if the whole firing it belonged to was turned away before delivery. */
function releaseChangedRental(t: Tx, id: AutomationId, f: Firing): boolean {
  const key = f.key.replace(/^m\d+:/, '');
  if (f.over !== undefined || !key.startsWith('car:') || f.event?.['key'] !== key) return false;
  return (
    t
      .prepare(
        `UPDATE occurrences AS o SET trigger_key = 'changed:' || id
       WHERE bot = ? AND automation = ? AND trigger_key = ?
         AND (state = 'gated_out' OR (state = 'coalesced' AND reason = 'folded'))
         AND EXISTS (
           SELECT 1 FROM occurrences head WHERE head.id = ifnull(o.folded_into, o.id)
             AND head.state = 'gated_out' AND head.reason = 'changed' AND head.run_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM deliveries WHERE occurrence_id IN (o.id, head.id)))`,
      )
      .run([id.bot, id.slug, f.key]).changes === 1
  );
}

/**
 * Rules 9 and 11, in the transaction of whoever noticed it. `alone`: it stands for itself, whatever waits. `inGroup`: what
 * follows the first within its window waits for the end of that.
 */
export function fire(
  p: Parts,
  t: Tx,
  id: AutomationId,
  f: Firing,
  { alone = false, inGroup = false } = {},
): Fired {
  if (isThere(t, id, f.key) && !releaseChangedRental(t, id, f)) return 'repeat';
  const now = p.clock.now();
  if (f.over !== undefined) {
    insert(p, t, id, { key: f.key, dueAt: f.dueAt ?? now, state: 'skipped', reason: f.over, firing: f });
    return 'skipped';
  }
  const end = inGroup ? windowEnd(t, id, now) : null;
  const dueAt = end ?? f.dueAt ?? now;
  const into = alone || (end === null && dueAt > now) ? null : waiting(t, id, end ?? now);
  insert(p, t, id, {
    ...{ key: f.key, dueAt, firing: f, state: into === null ? 'due' : 'coalesced' },
    ...(into === null ? {} : { into, reason: 'folded' }),
  });
  return into === null ? 'created' : 'folded';
}

/** In the transaction of the first step. What comes anew takes the place of a later step that still waits (R-480). */
export function fireLater(
  p: Parts,
  t: Tx,
  id: AutomationId,
  { of, ...f }: Pick<Firing, 'dueAt' | 'labels'> & { of: string },
): void {
  const key = `${LATER}${of}`;
  if (isThere(t, id, key)) return;
  const old = occurrencesWhere(
    t,
    `bot = ? AND automation = ? AND state = 'due' AND started_at IS NULL AND trigger_key GLOB '${LATER}*'`,
    [id.bot, id.slug],
  );
  for (const o of old) move(p, t, o.id, 'skipped', { reason: 'replaced' });
  fire(p, t, id, { ...f, key }, { alone: true });
}

/**
 * A time trigger whose time has come: every firing up to now gets its row, at most one of them runs, and the next time is
 * written, all in one transaction (rules 9 and 13). True when it came too late for any of them.
 */
export function advance(p: Parts, t: Tx, s: Stored, a: Automation, owner: string): boolean {
  if (!isTimed(a.trigger) || s.nextDueAt === null) return false;
  const now = p.clock.now();
  FAULT: fault('before_occ_fire');
  const first: DueTime = { at: s.nextDueAt, key: s.nextKey ?? `t:${s.nextDueAt}`, zone: s.zone ?? owner };
  const m = decide(a, first, owner, now);
  let into: string | null = null;
  if (
    m.run !== undefined &&
    fire(p, t, s, { key: m.run.key, dueAt: m.run.at, labels: s.labels }) !== 'repeat'
  ) {
    const row = occurrencesWhere(t, 'bot = ? AND automation = ? AND trigger_key = ?', [
      s.bot,
      s.slug,
      m.run.key,
    ])[0];
    into = row?.foldedInto ?? row?.id ?? null;
  }
  const leave = (f: DueTime, e: Pick<Entry, 'state' | 'into' | 'reason'>): void => {
    if (!isThere(t, s, f.key)) insert(p, t, s, { ...e, key: f.key, dueAt: f.at });
  };
  for (const f of m.folded)
    leave(
      f,
      into === null ? { state: 'skipped', reason: 'missed' } : { state: 'coalesced', into, reason: 'missed' },
    );
  for (const f of m.skipped) leave(f, { state: 'skipped', reason: 'missed' });
  setNext(t, s, a, m.next);
  return m.run === undefined;
}

/**
 * Writes when the clock starts it next. One that goes with its owner keeps the zone in which that was worked out. A
 * reminder has no time after its last one: it stays until it is done, as it may have been put off beyond that.
 */
export function setNext(t: Tx, id: AutomationId, a: Automation, then: DueTime | null): void {
  const isOver = then !== null && a.expiresAt !== undefined && then.at >= a.expiresAt;
  const next = isOver && a.job?.runner === 'reminder' ? null : then;
  patchStored(t, id, {
    ...{ nextDueAt: next?.at ?? null, nextKey: next?.key ?? null },
    zone: next !== null && followsOwner(a.trigger) ? next.zone : null,
  });
}

/** Everything that this one stands for, itself first, the oldest before the newer. */
export const foldedIn = (r: Reader, o: Occurrence): Occurrence[] => [
  o,
  ...occurrencesWhere(r, 'folded_into = ?', [o.id]),
];
/**
 * Those of which nobody can say yet whether they hold wait by themselves from now on, as one, and the others go on without
 * them. The one that is at work keeps its row: where it is among those that wait, it takes the place of one that goes on.
 */
export function splitOff(t: Tx, all: readonly Occurrence[], later: readonly string[]): Occurrence[] {
  const waits = (o: Occurrence): boolean => later.includes(o.key);
  const [first] = all;
  const stays = all.find((o) => !waits(o));
  if (first === undefined || stays === undefined || !all.some(waits)) return [...all];
  if (waits(first)) {
    const put = t.prepare(
      `UPDATE occurrences SET trigger_key = ?, due_at = ?, event_blob = ?, labels = ?, unknown_since = ?, unknown_at = ?,
         unknown_tries = ?, tapped = ? WHERE id = ?`,
    );
    const lay = (id: string, o: Occurrence): void =>
      void put.run([
        ...[o.key, o.dueAt, o.eventBlob ?? null, o.labels === undefined ? null : JSON.stringify(o.labels)],
        ...[o.unknownSince ?? null, o.unknownAt ?? null, o.unknownTries ?? null, o.tapped ?? null, id],
      ]);
    // A confirmed move may have updated the event while the group was being checked.
    const [current, waiting] = [readOccurrence(t, stays.id), readOccurrence(t, first.id)];
    // A key is there once, so the one that is taken over is let go of first.
    lay(stays.id, { ...current, key: `moves:${stays.id}` });
    lay(first.id, current);
    lay(stays.id, waiting);
  }
  const now = all.map((o) => readOccurrence(t, o.id));
  const [next, ...others] = now.filter(waits);
  if (next !== undefined) {
    t.prepare(
      "UPDATE occurrences SET state = 'due', folded_into = NULL, reason = NULL, ended_at = NULL WHERE id = ?",
    ).run([next.id]);
    const put = t.prepare('UPDATE occurrences SET folded_into = ? WHERE id = ?');
    for (const o of others) put.run([next.id, o.id]);
  }
  return now.filter((o) => !waits(o));
}
/** Somebody was asked whether a firing holds, and could not say it. */
export interface Tried {
  now: number;
  /** Since when this Mac is awake and this process there. */
  awakeSince: number;
  isOffline: boolean;
}
/**
 * Writes since when nobody can say whether these hold, for each by itself. Only time in which it was really asked again
 * and again counts. What this Mac slept, was off or had no network in between is taken out, by moving the beginning.
 */
export function markUnknown(t: Tx, all: readonly Occurrence[], tried: Tried): Occurrence[] {
  const { now, awakeSince, isOffline } = tried;
  const put = t.prepare(
    'UPDATE occurrences SET unknown_since = ?, unknown_at = ?, unknown_tries = ? WHERE id = ?',
  );
  for (const { id } of all) {
    const { unknownSince: since, unknownAt: at, unknownTries: tries = 0 } = readOccurrence(t, id);
    if (since === undefined || at === undefined) {
      put.run([now, now, isOffline ? 0 : 1, id]);
      continue;
    }
    const goesOn = !isOffline && tries > 0 && at >= awakeSince && now >= at && now - at <= MOST_APART_MS;
    put.run([goesOn ? since : now - (at - since), now, isOffline ? 0 : goesOn ? tries + 1 : 1, id]);
  }
  return all.map((o) => readOccurrence(t, o.id));
}
/**
 * One that waits for its sandbox can be full, or at work just when its next time comes. Then that one stands beside it, and
 * waits for both, since the older one began to. False when there is none.
 */
export function handOn(t: Tx, id: AutomationId, all: readonly Occurrence[]): boolean {
  const waited = all.filter((o) => o.unknownSince !== undefined);
  if (waited.length === 0) return false;
  const newer = occurrencesWhere(
    t,
    `bot = ? AND automation = ? AND state = 'due' AND due_at > ?
       AND trigger_key NOT GLOB '${BOOKING_RETRY}*' AND trigger_key NOT GLOB '${LATER}*'`,
    [id.bot, id.slug, Math.max(...all.map((o) => o.dueAt))],
    'due_at DESC, id DESC LIMIT 1',
  )[0];
  if (newer === undefined) return false;
  if (newer.unknownSince !== undefined) waited.push(newer);
  // It goes on where the older one was, so its next try counts on from there.
  t.prepare('UPDATE occurrences SET unknown_since = ?, unknown_at = ?, unknown_tries = ? WHERE id = ?').run([
    Math.min(...waited.map((o) => o.unknownSince ?? Infinity)),
    Math.max(...waited.map((o) => o.unknownAt ?? 0)),
    Math.max(...waited.map((o) => o.unknownTries ?? 0)),
    newer.id,
  ]);
  return true;
}
/** For a day nobody could say it. One failed try after a long sleep is no sign of that. */
export const isUnknownTooLong = ({ unknownSince, unknownTries = 0 }: Occurrence, now: number): boolean =>
  unknownSince !== undefined && now - unknownSince >= KNOWN_WITHIN_MS && unknownTries >= FEWEST_TRIES;
/** Somebody could say it. */
export function markKnown(t: Tx, all: readonly Occurrence[]): void {
  const put = t.prepare(
    'UPDATE occurrences SET unknown_since = NULL, unknown_at = NULL, unknown_tries = NULL WHERE id = ?',
  );
  for (const o of all) if (o.unknownSince !== undefined) put.run([o.id]);
}
/** Those that somebody started by hand when another version was in force. One from before this was written counts. */
export const staleIn = (all: readonly Occurrence[], s: Stored): Occurrence[] =>
  all.filter((o) => o.tapped !== undefined && o.tapped !== tappedOf(s));
export const labelsOfAll = (all: readonly Occurrence[], base: Labels): Labels =>
  all.flatMap((o) => o.labels ?? []).reduce(unionLabels, base);

/** Its code is at work from now on. False when somebody else has it, or it is over. */
export const begin = (p: Parts, t: Tx, id: string): boolean =>
  t
    .prepare("UPDATE occurrences SET started_at = ? WHERE id = ? AND state = 'due' AND started_at IS NULL")
    .run([p.clock.now(), id]).changes === 1;
const OF_TASK = 'task:';
/**
 * Code does this task in it, without a run that would say so. It stays with the firing, whatever its routine does later.
 * Where a model takes over, that run has its own word for it (`startRun`).
 */
export const beginsTask = (t: Tx, id: string, task: string): void =>
  void t
    .prepare("UPDATE occurrences SET begun_as = ? WHERE id = ? AND state = 'due'")
    .run([OF_TASK + task, id]);
/** Whether code has done this task in a firing since then, or is still at it. */
export const didTaskSince = (r: Reader, task: string, at: number): boolean =>
  r
    .prepare("SELECT 1 FROM occurrences WHERE begun_as = ? AND (state = 'due' OR ended_at >= ?) LIMIT 1")
    .get([OF_TASK + task, at]) !== undefined;
/** It waits for its turn again, with whatever is one with it. */
export const giveBack = (t: Tx, id: string): void =>
  void t.prepare("UPDATE occurrences SET started_at = NULL WHERE id = ? AND state = 'due'").run([id]);
/** Its run counts for nothing: it waits for another one. */
export const runAgain = (t: Tx, id: string): void =>
  void t
    .prepare("UPDATE occurrences SET state = 'due', started_at = NULL, run_id = NULL WHERE id = ?")
    .run([id]);
/** What was at work when the daemon stopped begins again. */
export function takeBack(t: Tx): void {
  t.prepare("UPDATE occurrences SET started_at = NULL WHERE state = 'due' AND started_at IS NOT NULL").run(
    [],
  );
}
export function move(
  p: Parts,
  t: Tx,
  id: string,
  state: OccurrenceState,
  more: { reason?: string; runId?: string } = {},
): void {
  t.prepare(
    `UPDATE occurrences SET state = ?, reason = ?, run_id = ifnull(?, run_id), ended_at = ? WHERE id = ?`,
  ).run([state, more.reason ?? null, more.runId ?? null, OVER.includes(state) ? p.clock.now() : null, id]);
  // Nobody asks for its run any more. One that only waits again keeps what was found for it.
  if (OVER.includes(state))
    t.prepare(
      `DELETE FROM cursors WHERE stream = ?1
         AND account_id = (SELECT 'aut:' || bot || '/' || automation FROM occurrences WHERE id = ?2)`,
    ).run([wakeKey(id), id]);
}
/** It waits again, for a later time. */
export function putOff(t: Tx, id: string, dueAt: number): void {
  t.prepare("UPDATE occurrences SET due_at = ?, started_at = NULL WHERE id = ? AND state = 'due'").run([
    ...[dueAt, id],
  ]);
}
/** A firing that is over before it came, so that the clock does not bring it any more. */
export const settleAhead = (
  p: Parts,
  t: Tx,
  id: AutomationId,
  f: Pick<DueTime, 'at' | 'key'>,
  reason: string,
): string => insert(p, t, id, { key: f.key, dueAt: f.at, state: 'skipped', reason });
/** The latest time at which one was written down. */
export const latestOccurrence = (r: Reader): number => {
  const newest = r.prepare('SELECT max(created_at) AS at FROM occurrences').get()?.['at'];
  return typeof newest === 'number' ? newest : 0;
};
/** Those that waited and will not run any more. */
export function skipWaiting(p: Parts, t: Tx, id: AutomationId, reason: string): void {
  for (const o of occurrencesWhere(t, "bot = ? AND automation = ? AND state = 'due' AND started_at IS NULL", [
    id.bot,
    id.slug,
  ]))
    move(p, t, o.id, 'skipped', { reason });
}

/** What it saved, for the next look at the same thing (rule 17). */
export function stateOf(r: Reader, id: AutomationId): unknown {
  const row = r
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([stateAccount(id), STATE_STREAM]);
  return row === undefined ? null : (JSON.parse(String(row['position'])) as unknown);
}
export function saveState(p: Parts, t: Tx, id: AutomationId, state: unknown): void {
  t.prepare(
    `INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, stream) DO UPDATE SET position = excluded.position`,
  ).run([stateAccount(id), STATE_STREAM, t.clean(JSON.stringify(state), null), p.clock.now()]);
}
