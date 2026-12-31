import type { CardRecord, Json, Labels, NoticeAction, NoticeCard } from '@xinu/proto';
import { isSilent } from '../policy/host-view.ts';
import { inForce, readMandate } from '../policy/mandates/rows.ts';
import { sameJson } from '../policy/case.ts';
import { ceilingOf, findItem, limitKey, limitNow, runLimit } from '../policy/signed-items.ts';
import { type Tx, openOf } from '../store/index.ts';
import {
  CLOCK,
  LIMIT_WORDS,
  PLACE,
  type Refused,
  dollars,
  isUnset,
  leftToday,
  offerMore,
  waitReason,
  whyClosed,
} from './budget.ts';
import { orderRun, runsOfOrder, takesUp } from './again.ts';
import { cancelTree, finishStops } from './cancel.ts';
import type { Engine } from './engine.ts';
import { tellUnheard } from './found.ts';
import { putNotice } from './health.ts';
import { closeLeg, legsOf, letGo, openLeg, presentLeg } from './legs.ts';
import { legOf } from './limits.ts';
import { wasStopped } from './links.ts';
import { attendedTime } from './periods.ts';
import { isPlanWait } from './plan-busy.ts';
import { automationGate } from './registry.ts';
import { OF_ACTIVE, findRun, isPaused, readRun, runsWhere } from './rows.ts';
import type { End } from './run-end.ts';
import { moveRun, pushInput, storedInputs, writeInputs } from './run-states.ts';
import { type Said, saidLimits } from './said-limits.ts';
import { type HoldReason, PROVIDER, type ResumedBy, type Run } from './types.ts';
import { ofTree, settled, spent, worstLeg } from './usage.ts';
import type { Wait } from './waits.ts';
import { noteWrongClock } from './wrong-clock.ts';
import { ownerZone } from './zone.ts';

// How long work goes on, or waits for the owner (L87, rules 4, 5 and 15). All of it is decided from rows, by code.

type Reader = Pick<Tx, 'prepare'>;

const HOUR_MS = 60 * 60_000;
/** After so long it is looked at whether long work still brings something new. What "Go on" gives it again. */
export const LEG_DEADLINE_MS = 8 * HOUR_MS;
/** So long work of nobody's own order waits for the owner, and then it is over. */
export const LIMIT_WAIT_MS = 24 * HOUR_MS;
const NO_END = Number.MAX_SAFE_INTEGER;
/** The code of the one card with which it waits. */
export const LONG_WORK = 'long_work_waits';
const TASK_CHARS = 60;
const TITLE = 'SELECT title FROM threads WHERE id = ?';
/** What follows the name of the work on its card. */
const WAITS = '” waits for you after ';
const DOLLAR = 1_000_000;

/** When its time is over. The time that it waits for the owner does not count, unless they named the hour. */
function deadlineNow(r: Reader, run: Run, now: number): number {
  const row = r.prepare('SELECT waiting_since FROM runs WHERE id = ?').get([run.id]);
  const since = row?.['waiting_since'];
  const waited = typeof since === 'number' && run.waitRef !== PROVIDER ? Math.max(0, now - since) : 0;
  return Math.min((run.deadlineAt ?? Infinity) + waited, run.untilAt ?? Infinity);
}
export const isOverdue = (r: Reader, run: Run, now: number): boolean => deadlineNow(r, run, now) <= now;
/**
 * The hours of long work are ours and not the owner's, so they end nothing (R-707): it has as many again, up to the day on
 * which the mandate behind it ends. An hour that the owner has named stays. Whether it still brings something new, and what
 * it may cost, is asked at each leg all the same (`whyNot`).
 */
export function takeTime(t: Tx, run: Run, now: number): Run {
  if (run.leg === undefined || run.untilAt !== undefined || !isOverdue(t, run, now)) return run;
  const ends = run.mandate === undefined ? Infinity : readMandate(t, run.mandate).notAfter;
  if (ends <= now) return run;
  t.prepare(
    'UPDATE runs SET deadline_at = ?, waiting_since = iif(waiting_since IS NULL, NULL, ?) WHERE id = ?',
  ).run([Math.min(now + LEG_DEADLINE_MS, ends), now, run.id]);
  return readRun(t, run.id);
}

/**
 * What the refused request, or one more leg like the dearest so far, would take. A leg that waited for money kept nothing
 * meanwhile, so it goes on only when there is room again for the rest of what it had reserved.
 */
function needed(e: Engine, r: Reader, run: Run): number {
  if (presentLeg(r, run)?.endedBy !== undefined) return worstLeg(r, run.id);
  const refused = storedInputs(r, run.id).findLast((i) => i.kind === 'limit');
  return Math.max(refused?.amountMicro ?? 0, e.budget.restOf(r, run));
}

/** What the run says of the limit that it waits for. The smallest sum tells whether anything is left at all. */
export function limitReason(e: Engine, r: Reader, run: Run): string {
  const no = e.budget.refusal(r, run.id, Math.max(needed(e, r, run), 1));
  return no === null ? 'budget' : waitReason(no);
}

/**
 * How a routine without a mandate ends where long work would wait for the owner: what one time of it may cost was agreed, and
 * its next time comes anyway. Null: it waits, as when it is paused.
 */
export function endOfFiring(e: Engine, t: Tx, run: Run, why: string): End | null {
  if (run.leg === undefined || run.automation === undefined || run.mandate !== undefined) return null;
  if (why === 'no_progress') return { state: 'failed', reason: why };
  // It was taken away, or the time that the owner gave it is over.
  if (why === 'mandate') return { state: 'cancelled', reason: 'owner' };
  if (why !== 'budget') return null;
  const no = e.budget.refusal(t, run.id, Math.max(needed(e, t, run), 1));
  return { state: 'out_of_budget', reason: e.budget.reasonFor(t, run.id, no?.limit ?? 'run') };
}

/** What has become of the mandate and of the automation that a run began under. */
function orderStands(t: Tx, run: Run, now: number): HoldReason | null {
  if (run.mandate !== undefined && !inForce(t, run.mandate, attendedTime(t, now))) return 'mandate';
  if (run.automation === undefined) return null;
  const gate = automationGate();
  // Nobody can say whether its order still stands, so it waits.
  if (gate === undefined) return 'paused';
  const no = gate(t, run);
  return no === null ? null : no === 'removed' || no === 'over' ? 'mandate' : 'paused';
}
/**
 * Why a run in legs may not go on; null when it may (rule 4). `asked`: the owner has said that it shall, which counts for
 * one leg more after one that brought nothing, and for nothing else.
 */
export function whyNot(e: Engine, r: Tx, run: Run, asked: boolean): HoldReason | null {
  const held = isPaused(r) ? 'paused' : orderStands(r, run, e.clock.now());
  if (held !== null) return held;
  if (isOverdue(r, run, e.clock.now())) return 'deadline';
  const legs = legsOf(r, run.id);
  const last = legs.find((l) => l.leg === legOf(run));
  if (last?.endedBy !== undefined && !asked) {
    const before = legs.findLast((l) => l.leg < last.leg);
    const isStuck = last.endedBy === 'repeated_call' || last.endedBy === 'failure_limit';
    if (isStuck || last.digest === undefined || last.digest === before?.digest) return 'no_progress';
  }
  return e.budget.hasRoom(r, run.id, needed(e, r, run)) ? null : 'budget';
}
export const hasAsked = (r: Reader, runId: string): boolean =>
  storedInputs(r, runId).some((i) => i.kind === 'go_on');

// -- What the owner said

/** Everything that this run may still spend today, with what it has spent. */
const mostToday = (r: Reader, run: Run, now: number): number =>
  leftToday(r, run, now) + spent(r, ofTree(run.id));
/**
 * The limit that the owner reads: never more than today still lets the run spend, also of one that they signed. It is
 * worked out each time and stored nowhere, so what another run took for a while comes back by itself.
 */
const shownLimit = (r: Reader, run: Run, now: number): number =>
  Math.min(runLimit(r, run), mostToday(r, run, now));

/**
 * Takes the money and the hour from messages of the owner's (rule 15). It is called with the messages that this run reads,
 * so the words of a page, of a file or of a model never get here.
 */
export function takeSaid(e: Engine, t: Tx, run: Run, messageIds: readonly string[]): void {
  if (run.leg === undefined) return;
  const zone = ownerZone(t);
  for (const id of messageIds) {
    const own = wordsOf(e, t, id);
    if (own === null) continue;
    const said = saidLimits(own.text, own.at, zone);
    takeAmount(t, run.id, id, said);
    // An hour that is over when the order is taken up again was for the first time: the owner has just asked anew.
    if (said.until !== undefined && (said.until > e.clock.now() || isOwn(t, run, id)))
      t.prepare('UPDATE runs SET deadline_at = ?, until_at = ? WHERE id = ?').run([
        ...[said.until, said.until, run.id],
      ]);
  }
}
/**
 * An amount is stored as they named it, with the number of the message: what the day has left holds for each request anyway,
 * and `runLimit` finds out whether something was signed since.
 */
function takeAmount(t: Tx, runId: string, messageId: string, said: Said): void {
  if (said.micro === undefined) return;
  const run = readRun(t, runId);
  const [micro, seq] = [leftOf(t, run, messageId, said.micro), saidSeq(t, messageId)];
  // What one run of an automation may cost was agreed with it, so words in its thread only make that less.
  const onlyLess = said.onlyLess === true || run.automation !== undefined;
  if (seq < (run.limitSeq ?? 0) || (onlyLess && micro >= runLimit(t, run))) return;
  t.prepare('UPDATE runs SET budget_micro = ?, limit_seq = ? WHERE id = ?').run([micro, seq, runId]);
}
/** The number of the event with which this message came. */
const saidSeq = (r: Reader, messageId: string): number =>
  Number(
    r
      .prepare(
        `SELECT e.seq FROM messages m JOIN events e ON e.thread_id = m.thread_id AND e.type = 'message.created'
           AND e.payload ->> '$.message.id' = m.id WHERE m.id = ? LIMIT 1`,
      )
      .get([messageId])?.['seq'] ?? 0,
  );
const LIMIT_UNREAD = `${OF_ACTIVE} leg IS NOT NULL AND limit_seq IS NULL`;
/** Whether `signedAnew` has work left that it can do now: Xinu Host gives its first answer only after a start. */
export const isLimitUnread = (r: Reader): boolean => !isSilent(r) && runsWhere(r, LIMIT_UNREAD).length > 0;
/**
 * For work from before `limit_seq` was there: its limit may have been cut to what one day had left, and nothing says so. Where the owner has signed one for every run it is taken from there again, and then from what they said for this
 * work. Else it stays as it is, since nobody can tell a cut one from one that was meant so.
 */
export function signedAnew(e: Engine, t: Tx): void {
  for (const run of runsWhere(t, LIMIT_UNREAD)) {
    if (ceilingOf(t, 'run') === null) {
      // One that does not count at this moment, as Xinu Host is silent, is looked at again when that answers.
      if (findItem(t, 'limit', 'run') !== null) continue;
      t.prepare('UPDATE runs SET limit_seq = 0 WHERE id = ?').run([run.id]);
      continue;
    }
    const planned = e.planner.planFor(t, { ...run, budgetMicro: 0 }).budgetMicro;
    t.prepare('UPDATE runs SET budget_micro = ?, limit_seq = 0 WHERE id = ?').run([
      ...[Math.max(planned, run.budgetMicro), run.id],
    ]);
    for (const id of ownersOf(t, run)) {
      const own = wordsOf(e, t, id);
      if (own !== null) takeAmount(t, run.id, id, saidLimits(own.text, own.at, 'UTC'));
    }
  }
}
/** A run that takes an order up again reads no message, so what the owner said in that order is taken as it starts. */
export function takeOrder(e: Engine, t: Tx, run: Run): void {
  if (takesUp(run)) takeSaid(e, t, run, ownersOf(t, run));
}
const isOwn = (r: Reader, run: Run, messageId: string): boolean =>
  !takesUp(run) ||
  r.prepare('SELECT run_id FROM messages WHERE id = ?').get([messageId])?.['run_id'] === run.id;
/** Of an amount that was said for the order, what the runs before this one have left of it. */
function leftOf(r: Reader, run: Run, messageId: string, micro: number): number {
  if (isOwn(r, run, messageId)) return micro;
  const before = runsWhere(
    r,
    `id IN ${runsOfOrder('?1')} AND rowid < (SELECT rowid FROM runs WHERE id = ?2)`,
    [run.rootId, run.id],
  );
  return Math.max(
    0,
    before.reduce((left, b) => left - spent(r, ofTree(b.id)), micro),
  );
}
/** Whether the day has less left than the limit that they named for this run, or that they signed for every run. */
function isCut(e: Engine, r: Reader, run: Run): boolean {
  if (run.automation !== undefined || runLimit(r, run) <= mostToday(r, run, e.clock.now())) return false;
  return (
    ceilingOf(r, 'run') !== null ||
    ownersOf(r, run).some((id) => {
      const own = wordsOf(e, r, id);
      const { micro, onlyLess } = own === null ? {} : saidLimits(own.text, own.at, 'UTC');
      return micro !== undefined && onlyLess !== true;
    })
  );
}
const wordsOf = (e: Engine, r: Reader, messageId: string): { text: string; at: number } | null =>
  e.h.optional('planner')?.words?.(r, messageId) ?? null;
/** What the owner wrote for this work, also to the runs that had the order before this one. */
const ownersOf = (r: Reader, run: Run): string[] =>
  r
    .prepare(
      `SELECT m.id FROM messages m JOIN runs r ON r.id = m.run_id
       WHERE r.id IN ${runsOfOrder(orderRun('?1'))} AND r.rowid <= (SELECT rowid FROM runs WHERE id = ?1)
         AND m.role = 'owner' ORDER BY m.n`,
    )
    .all([run.id])
    .map((m) => String(m['id']));
const unreadOf = (r: Reader, run: Run): string[] =>
  r
    .prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL ORDER BY n")
    .all([run.threadId])
    .map((m) => String(m['id']));
/**
 * Whether the owner wrote since this run began to wait. The last event of its state says when that was, and a message came
 * after it when its own event did: no time says that once the clock was put back.
 */
const wroteSince = (r: Reader, run: Run): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM events e JOIN messages m ON m.id = e.payload ->> '$.message.id'
       WHERE e.thread_id = ?1 AND e.type = 'message.created' AND m.role = 'owner' AND m.run_id IS NULL
         AND e.seq > (SELECT w.seq FROM events w WHERE w.thread_id = ?1 AND w.type = 'run.state'
           AND w.payload ->> '$.runId' = ?2 ORDER BY w.tseq DESC LIMIT 1) LIMIT 1`,
    )
    .get([run.threadId, run.id]) !== undefined;

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const cut = (s: string, chars: number): string => {
  const text = [...flat(s)];
  return text.length <= chars
    ? text.join('')
    : `${text
        .slice(0, chars - 1)
        .join('')
        .trimEnd()}…`;
};
/** The start of what the owner asked for, in their own words. */
function taskWords(e: Engine, r: Reader, run: Run): string {
  for (const id of ownersOf(r, run)) {
    const own = wordsOf(e, r, id);
    if (own !== null && flat(own.text) !== '') return cut(own.text, TASK_CHARS);
  }
  // The talk of a task has the name of the task.
  const talk = run.link !== 'handoff' ? undefined : r.prepare(TITLE).get([run.threadId])?.['title'];
  if (typeof talk === 'string' && flat(talk) !== '') return cut(talk, TASK_CHARS);
  return 'Long work';
}

// -- One line for each leg

/** Tells the owner of a leg that is over (rule 6). The first line says so when the day has less left than their limit. */
export function tellLeg(e: Engine, t: Tx, run: Run, line: string): void {
  const limitMicro = shownLimit(t, run, e.clock.now());
  const cutTo =
    legOf(run) === 1 && isCut(e, t, run)
      ? `The limit is ${dollars(limitMicro)}, which is all that is left of today. `
      : '';
  t.append({
    ...{ type: 'run.leg', threadId: run.threadId },
    payload: {
      ...{ runId: run.id, leg: legOf(run), line: cut(cutTo + line, 400), task: taskWords(e, t, run) },
      ...{ spentMicro: settled(t, ofTree(run.id)), limitMicro },
      startedAt: legsOf(t, run.id)[0]?.startedAt ?? run.createdAt,
      ...(run.deadlineAt === undefined
        ? {}
        : { deadlineAt: Math.min(run.deadlineAt, run.untilAt ?? Infinity) }),
    },
  });
}
const lastLine = (r: Reader, run: Run): string | null => {
  const row = r
    .prepare(
      `SELECT json_extract(payload, '$.line') AS line FROM events
       WHERE thread_id = ? AND type = 'run.leg' AND json_extract(payload, '$.runId') = ? ORDER BY seq DESC LIMIT 1`,
    )
    .get([run.threadId, run.id]);
  return typeof row?.['line'] === 'string' ? row['line'] : null;
};

/** What the end of a run leaves of its legs: the last one is closed, and of long work there is a last line. */
export function endLegs(e: Engine, t: Tx, was: Run, ended: Run): void {
  if (was.leg === undefined) return;
  closeLeg(t, was, 'end', e.clock.now());
  dropHold(t, was.id);
  if (was.leg === 1) return;
  const isStopped = wasStopped({ state: ended.state, reason: ended.stateReason });
  const isDone = ended.state === 'succeeded' || ended.state === 'nothing_to_do';
  tellLeg(e, t, was, isDone ? 'The work is over.' : isStopped ? 'Stopped.' : 'It ended before it was done.');
}

// -- Waiting for the owner

const WHY: Readonly<Record<Exclude<HoldReason, 'budget'>, string>> = {
  deadline: 'Its time is over.',
  no_progress: 'The last stretch brought nothing new, so it does not go on by itself.',
  paused: 'The standing order behind it is on hold. It goes on when that does.',
  mandate: 'The standing order behind it is no longer in force.',
};
const FREE = 'It goes on by itself as soon as another task has made room for it.';
/** What the button gives, for the two reasons that a word of the owner ends. Not one of them says more than the tap does. */
const GOES: Readonly<Record<'deadline' | 'no_progress', Record<'free' | 'raise' | 'short', string>>> = {
  deadline: {
    free: '“Go on” gives it 8 hours more.',
    raise: '“Raise” gives it the money and 8 hours more.',
    short: '“Go on” gives it 8 hours more, and then it waits for the money.',
  },
  no_progress: {
    free: '“Go on” lets it try again.',
    raise: '“Raise” gives it the money and lets it try again.',
    short: '“Go on” lets it try again as soon as there is money.',
  },
};
const time = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
};

type Raise = NonNullable<NoticeCard['raise']>;
type OneRaise = Omit<Raise, 'also'>;
/**
 * What the owner would sign of this limit so that it goes on: whole dollars, with room for two legs like the dearest below
 * the mark at which work of its priority stops. Null for one that no signature on this card opens.
 */
function raised(e: Engine, r: Reader, run: Run, no: Refused): OneRaise | null {
  if (no.limit !== 'run' && no.limit !== 'day' && no.limit !== 'month') return null;
  if (no.mark === undefined && whyClosed(no) !== null) return null;
  const wanted = Math.max(((no.spent + 2 * needed(e, r, run)) * 100) / (no.mark ?? 100), no.ceiling + DOLLAR);
  return {
    ...{ limit: no.limit, ceilingMicro: Math.ceil(wanted / DOLLAR) * DOLLAR },
    ...(no.limit === 'run' ? { runId: run.id } : {}),
  };
}
/** All that one signature has to raise so that the work goes on. Nothing when it would still stand in front of another limit. */
function offerOf(e: Engine, r: Reader, run: Run, all: readonly Refused[]): Raise | undefined {
  const each = all.flatMap((no) => raised(e, r, run, no) ?? []);
  const [first, ...also] = each;
  if (first === undefined || each.length < all.length) return undefined;
  return also.length === 0 ? first : { ...first, also };
}
const partsOf = (raise: Raise): OneRaise[] => [raise, ...(raise.also ?? [])];
/** Whether as much may be spent by now as each part of it says. */
const isGiven = (r: Reader, raise: Raise): boolean =>
  partsOf(raise).every(({ limit, runId, ceilingMicro }) => {
    const key = limitKey(limit, runId);
    return key !== null && (limitNow(r, key) ?? 0) >= ceilingMicro;
  });

const HOLDS = `SELECT id FROM cards WHERE run_id = ? AND kind = 'notice' AND state = 'open'
  AND json_extract(body, '$.code') IN (SELECT value FROM json_each(?))`;
function dropCards(t: Tx, runId: string, codes: readonly string[]): void {
  for (const c of t.prepare(HOLDS).all([runId, JSON.stringify(codes)]))
    t.updateCard(String(c['id']), { state: 'resolved', resolvedBy: null });
}
function openHold(r: Reader, runId: string): { id: string; body: NoticeCard } | null {
  const row = r
    .prepare(`SELECT id, body FROM cards WHERE id IN (${HOLDS})`)
    .get([runId, JSON.stringify([LONG_WORK])]);
  return row === undefined
    ? null
    : { id: String(row['id']), body: JSON.parse(String(row['body'])) as NoticeCard };
}
export const dropHold = (t: Tx, runId: string): void => dropCards(t, runId, [LONG_WORK]);

/**
 * The one card with which long work waits (rule 5). `null`: the engine has told of a limit that was never set, and that
 * card is the one.
 */
export function showHold(e: Engine, t: Tx, run: Run, why: HoldReason): string | null {
  const all = why === 'budget' ? tooNarrow(e, t, run) : [];
  dropHold(t, run.id);
  if (all.some(isUnset)) return null;
  for (const no of all) offerMore(t, run, no);
  if (all.some((no) => no.scope === CLOCK)) noteWrongClock(t, e.clock.now());
  dropCards(t, run.id, ['budget_reached']);
  const labels = t.prepare('SELECT labels FROM threads WHERE id = ?').get([run.threadId])?.['labels'];
  return putNotice(t, {
    ...{ code: LONG_WORK, threadId: run.threadId, runId: run.id },
    ...holdBody(e, t, run, why),
    labels: JSON.parse(String(labels)) as Labels,
  });
}
/** Every limit that has too little left for one more stretch. */
const tooNarrow = (e: Engine, r: Reader, run: Run): Refused[] =>
  e.budget.refusals(r, run.id, needed(e, r, run));
const shortOf = (all: readonly Refused[]): string =>
  all
    .map(
      (no, i) =>
        whyClosed(no) ??
        `${LIMIT_WORDS[no.limit]} has too little left ${i === 0 ? 'for one more stretch' : 'as well'}: ${dollars(no.spent)} of ${dollars(no.ceiling)}.`,
    )
    .join(' ');
/** Why it waits, what stands in its way besides, and what the button gives. Null: nothing but a free worker is missing. */
function reasonOf(why: HoldReason | null, all: readonly Refused[], isOffered: boolean): string {
  if (why === null) return FREE;
  if (why === 'budget') return all.length === 0 ? 'There is not enough left for it.' : shortOf(all);
  if (why !== 'deadline' && why !== 'no_progress') return WHY[why];
  const goes = GOES[why];
  if (all.length === 0) return `${WHY[why]} ${goes.free}`;
  return `${WHY[why]} ${shortOf(all)} ${isOffered ? goes.raise : goes.short}`;
}
/** What the card says and offers at this moment. */
function holdBody(
  e: Engine,
  t: Tx,
  run: Run,
  why: HoldReason | null,
): Pick<NoticeCard, 'text' | 'raise'> & { actions: NoticeAction[] } {
  const legs = legsOf(t, run.id);
  const began = legs[0]?.startedAt ?? run.createdAt;
  const line = lastLine(t, run);
  const isTheirs = why === 'deadline' || why === 'no_progress';
  const all = isTheirs || why === 'budget' ? tooNarrow(e, t, run) : [];
  const raise = offerOf(e, t, run, all);
  const text = [
    `“${taskWords(e, t, run)}${WAITS}${time(e.clock.now() - began)}.`,
    ...(line === null ? [] : [`So far: ${line}`]),
    `It has spent ${dollars(settled(t, ofTree(run.id)))} of ${dollars(shownLimit(t, run, e.clock.now()))}.`,
    reasonOf(why, all, raise !== undefined),
  ].join(' ');
  const goes: NoticeAction[] = raise !== undefined ? ['raise'] : isTheirs ? ['go_on'] : [];
  return { text, actions: [...goes, 'stop_here'], ...(raise === undefined ? {} : { raise }) };
}

/**
 * A message of this run says something else now, as when the owner has put it into the vault. Its first words are the name
 * of the work, so they change in every line and card that has them, and in the events that told of those.
 */
export function reworded(e: Engine, t: Tx, messageId: string): void {
  const runId = t.prepare('SELECT run_id FROM messages WHERE id = ?').get([messageId])?.['run_id'];
  if (typeof runId !== 'string') return;
  // An order that is taken up again gives its name to each run that has it.
  for (const run of runsWhere(t, `id IN ${runsOfOrder(orderRun('?1'))}`, [runId]))
    if (run.leg !== undefined) nameAnew(e, t, run);
}
function nameAnew(e: Engine, t: Tx, run: Run): void {
  const task = taskWords(e, t, run);
  const isObject = (v: Json | undefined): v is Record<string, Json> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  t.rewriteEvents(run.id, (p) =>
    isObject(p) && p['runId'] === run.id && 'leg' in p && 'task' in p ? { ...p, task } : p,
  );
  const named = (text: string): string => {
    const at = text.lastIndexOf(WAITS);
    return at === -1 ? `“${task}” waits for you.` : `“${task}${text.slice(at)}`;
  };
  const cards = t
    .prepare("SELECT id, body FROM cards WHERE run_id = ? AND json_extract(body, '$.code') = ?")
    .all([run.id, LONG_WORK]);
  for (const c of cards) {
    const id = String(c['id']);
    t.rewriteEvents(id, (p) => {
      const card = isObject(p) ? p['card'] : undefined;
      if (!isObject(p) || !isObject(card) || card['id'] !== id) return p;
      const { body } = card;
      if (!isObject(body) || typeof body['text'] !== 'string') return p;
      return { ...p, card: { ...card, body: { ...body, text: named(body['text']) } } };
    });
    const body = JSON.parse(String(c['body'])) as NoticeCard;
    t.updateCard(id, { body: { ...body, text: named(body.text) } });
  }
}

/** Long work leaves its worker and waits, with `limit`, for what `ref` names. */
export function waitFor(e: Engine, t: Tx, run: Run, w: { ref: string; until: number; tells?: true }): void {
  e.budget.settleLeft(t, run.id);
  // One that waits for money keeps none, else two of them could wait for each other. For a model it waits by itself.
  if (w.ref !== PROVIDER) letGo(t, run.id);
  // The row waits for the limit all the same; only what the owner reads tells little from nothing.
  const reason = w.ref === 'budget' ? limitReason(e, t, run) : w.ref;
  moveRun(t, run, 'needs_owner', {
    ...{ needs: 'limit', reason, ...(w.tells === undefined ? {} : { until: w.until }) },
    set: {
      ...{ lease_owner: null, lease_until: null, wait_ref: w.ref, wait_until: w.until },
      waiting_since: e.clock.now(),
    },
  });
  tellUnheard(t, run);
}
/** It waits for the owner, with the one card. */
export function hold(e: Engine, t: Tx, run: Run, why: HoldReason): void {
  // What the owner has ordered waits for them, however long they are away. A firing makes room for the next one.
  const { attended, automation } = run.link === 'handoff' ? readRun(t, run.parentId ?? run.id) : run;
  const isTheirs = attended && automation === undefined;
  waitFor(e, t, run, { ref: why, until: isTheirs ? NO_END : e.clock.now() + LIMIT_WAIT_MS });
  showHold(e, t, readRun(t, run.id), why);
}
/**
 * Work that goes on after a break has its claim again, from the transaction in which it does (rule 4). With no room for that
 * it waits, as for any money. False: it waits. What is closed for another reason meets its next request.
 */
export function claimsAgain(e: Engine, t: Tx, run: Run): boolean {
  const no = e.budget.claim(t, run);
  if (no === null || whyClosed(no) !== null) return true;
  hold(e, t, run, 'budget');
  return false;
}

/** After the owner's word: as much time again as long work has, and no hour named before counts any more. */
function moreTime(t: Tx, run: Run, now: number): void {
  t.prepare('UPDATE runs SET deadline_at = ?, until_at = NULL, waiting_since = ? WHERE id = ?').run([
    ...[now + LEG_DEADLINE_MS, now, run.id],
  ]);
}

/**
 * What becomes of a run in legs that waits with `limit`: it goes on, it ends, or it waits on (null). What the owner writes
 * is their word that it shall. When that is not enough, as with money, the run is over and their words begin the next one,
 * so that nothing they write stays unanswered.
 */
export function endOfHold(e: Engine, t: Tx, was: Run, w: Wait): { by: ResumedBy } | { end: End } | null {
  const now = e.clock.now();
  if (w.ref === PROVIDER) {
    if (wroteSince(t, was)) return { by: 'owner_message' };
    return w.until !== null && w.until <= now ? { by: 'limit' } : null;
  }
  const { run, why, asked, unread } = lookAt(e, t, was);
  if (why === null) {
    if (asked && !hasAsked(t, run.id)) pushInput(t, run, { kind: 'go_on' });
    // Before anybody else asks for what is left.
    e.budget.claim(t, run);
    dropHold(t, run.id);
    return { by: unread.length > 0 ? 'owner_message' : 'limit' };
  }
  if (unread.length > 0 || (w.until !== null && w.until <= now))
    return { end: { state: 'out_of_budget', reason: why } };
  waitsOn(e, t, run, why);
  return null;
}
/** Whether this work may go on now, with every word of the owner's that has come meanwhile. */
function lookAt(
  e: Engine,
  t: Tx,
  was: Run,
): { run: Run; why: HoldReason | null; asked: boolean; unread: string[] } {
  const now = e.clock.now();
  const unread = unreadOf(t, was);
  takeSaid(e, t, was, unread);
  const asked = unread.length > 0 || hasAsked(t, was.id);
  if (asked && isOverdue(t, readRun(t, was.id), now)) moreTime(t, was, now);
  const run = takeTime(t, readRun(t, was.id), now);
  // Those at work since yesterday come before one that waits.
  e.budget.renew(t);
  return { run, why: whyNot(e, t, run, asked), asked, unread };
}
/** Whether a run waits for money, time or a worker. A plan and room on the Mac each have a wake-up condition of their own. */
export const isBudgetWait = (wait: Pick<Wait, 'needs' | 'ref'>): boolean =>
  wait.needs === 'limit' && !isPlanWait(wait.ref) && !wait.ref.startsWith('mac_room:');
/**
 * While no worker is free nothing goes on, but money comes and goes: the card says how it stands, and never offers less
 * than the owner has given meanwhile.
 */
export function lookAgain(e: Engine, t: Tx, was: Run): void {
  if (was.leg === undefined || was.waitRef === PROVIDER) return;
  // Any other wait keeps its name, for it is by that name that it ends.
  if (!isBudgetWait({ needs: was.needs ?? 'question', ref: was.waitRef ?? '' })) return;
  const { run, why } = lookAt(e, t, was);
  waitsOn(e, t, run, why);
}
/** It waits on. For another reason, or when all that was asked is given and is too little, the owner gets a new card. */
function waitsOn(e: Engine, t: Tx, run: Run, why: HoldReason | null): void {
  const ref = why ?? PLACE;
  if (ref !== run.waitRef) t.prepare('UPDATE runs SET wait_ref = ? WHERE id = ?').run([ref, run.id]);
  if (why !== null && (ref !== run.waitRef || asksTooLittle(t, run))) showHold(e, t, run, why);
  else drawAnew(e, t, run, why);
}
/** The owner has given what the card asked for, and there is still no room. */
function asksTooLittle(t: Tx, run: Run): boolean {
  const raise = openHold(t, run.id)?.body.raise;
  return raise !== undefined && isGiven(t, raise);
}

/**
 * Any figure on it may have changed, as when a limit was lowered or other work has spent something: then the same card says
 * how it stands now. How long the work took was right when the card came, and is no reason by itself.
 */
function drawAnew(e: Engine, t: Tx, run: Run, why: HoldReason | null): void {
  const card = openHold(t, run.id);
  if (card === null) return;
  const said = holdBody(e, t, run, why);
  const now: NoticeCard = { ...card.body, ...said };
  if (said.raise === undefined) delete now.raise;
  const figures = ({ text, actions, raise }: NoticeCard): Json =>
    [text.slice(text.lastIndexOf(WAITS)).replace(/^.*?\. /, ''), actions, raise ?? null] as unknown as Json;
  if (!sameJson(figures(now), figures(card.body))) t.updateCard(card.id, { body: now });
}

/** The buttons of that card, in the transaction of the tap. A limit is raised by a signature alone, and never here. */
export function answerHold(
  e: Engine,
  t: Tx,
  card: CardRecord,
  action: 'go_on' | 'stop_here',
  by: string,
): void {
  const run = card.runId === undefined ? null : findRun(t, card.runId);
  t.updateCard(card.id, { state: 'resolved', resolvedBy: by });
  if (run?.state !== 'needs_owner' || run.needs !== 'limit') return;
  if (action === 'go_on') {
    pushInput(t, run, { kind: 'go_on' });
    openOf(t).afterCommit.push(() => e.queue.pulse());
    return;
  }
  const stopped = cancelTree(e, t, run, by);
  openOf(t).afterCommit.push(() => void finishStops(e, stopped));
}

/**
 * The button `raise` of that card, after what it signs is stored, or was not needed any more. For work that waits for a word
 * besides, the tap is that word once every part of the amount is there.
 */
export function raiseTapped(t: Tx, card: CardRecord): void {
  const raise = card.kind === 'notice' ? card.body.raise : undefined;
  const run = card.runId === undefined ? null : findRun(t, card.runId);
  if (card.state !== 'open' || raise === undefined || !isGiven(t, raise)) return;
  if (run?.state !== 'needs_owner' || run.needs !== 'limit' || hasAsked(t, run.id)) return;
  if (run.waitRef === 'deadline' || run.waitRef === 'no_progress') pushInput(t, run, { kind: 'go_on' });
}

/** The next leg of this run, which the caller has decided on. It keeps its money from this transaction on (rule 4). */
export function openNext(e: Engine, t: Tx, run: Run): number {
  const now = e.clock.now();
  closeLeg(t, run, 'step_limit', now);
  const leg = legOf(run) + 1;
  t.prepare('UPDATE runs SET leg = ?, recoveries = 0 WHERE id = ?').run([leg, run.id]);
  openLeg(t, run.id, leg, now);
  e.budget.claim(t, readRun(t, run.id));
  writeInputs(
    t,
    run.id,
    storedInputs(t, run.id).filter((i) => i.kind !== 'go_on' && i.kind !== 'limit'),
  );
  return leg;
}
