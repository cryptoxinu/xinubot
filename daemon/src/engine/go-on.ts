import type { CardRecord, Json, Labels, NoticeAction, NoticeCard } from '@xinu/proto';
import { inForce } from '../policy/mandates/rows.ts';
import { ceilingOf } from '../policy/signed-items.ts';
import { type Tx, openOf } from '../store/index.ts';
import {
  CLOCK,
  LIMIT_WORDS,
  type Refused,
  dollars,
  isUnset,
  leftToday,
  offerMore,
  runLimit,
  waitReason,
  whyClosed,
} from './budget.ts';
import { orderRun, runsOfOrder, takesUp } from './again.ts';
import { cancelTree, finishStops } from './cancel.ts';
import type { Engine } from './engine.ts';
import { tellUnheard } from './found.ts';
import { putNotice } from './health.ts';
import { closeLeg, legsOf, openLeg, presentLeg, worstLeg } from './legs.ts';
import { legOf } from './limits.ts';
import { wasStopped } from './links.ts';
import { attendedTime, beganBoth, openPeriods } from './periods.ts';
import { automationGate } from './registry.ts';
import { findRun, isPaused, readRun, runsWhere } from './rows.ts';
import type { End } from './run-end.ts';
import { moveRun, pushInput, storedInputs, writeInputs } from './run-states.ts';
import { saidLimits } from './said-limits.ts';
import { type HoldReason, PROVIDER, type ResumedBy, type Run } from './types.ts';
import { ofTree, settled, spent } from './usage.ts';
import type { Wait } from './waits.ts';
import { noteWrongClock } from './wrong-clock.ts';
import { ownerZone } from './zone.ts';

// How long work goes on, or waits for the owner (L87, rules 4, 5 and 15). All of it is decided from rows, by code.

type Reader = Pick<Tx, 'prepare'>;

const HOUR_MS = 60 * 60_000;
/** What long work has without a word of the owner, and what "Go on" gives it again. */
export const LEG_DEADLINE_MS = 8 * HOUR_MS;
/** So long it waits for the owner, and then it is over. */
export const LIMIT_WAIT_MS = 24 * HOUR_MS;
/** The code of the one card with which it waits. */
export const LONG_WORK = 'long_work_waits';
const TASK_CHARS = 60;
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
 * so the words of a page, of a file or of a model never get here. An amount is stored as they named it: what the day has
 * left holds for each request anyway.
 */
export function takeSaid(e: Engine, t: Tx, run: Run, messageIds: readonly string[]): void {
  if (run.leg === undefined) return;
  const zone = ownerZone(t);
  for (const id of messageIds) {
    const own = wordsOf(e, t, id);
    if (own === null) continue;
    const said = saidLimits(own.text, own.at, zone);
    const micro = said.micro === undefined ? undefined : leftOf(t, run, id, said.micro);
    // What one run of an automation may cost was agreed with it, so words in its thread only make that less.
    const onlyLess = said.onlyLess === true || run.automation !== undefined;
    if (micro !== undefined && !(onlyLess && micro >= readRun(t, run.id).budgetMicro))
      t.prepare('UPDATE runs SET budget_micro = ? WHERE id = ?').run([micro, run.id]);
    // An hour that is over when the order is taken up again was for the first time: the owner has just asked anew.
    if (said.until !== undefined && (said.until > e.clock.now() || isOwn(t, run, id)))
      t.prepare('UPDATE runs SET deadline_at = ?, until_at = ? WHERE id = ?').run([
        ...[said.until, said.until, run.id],
      ]);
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
  deadline: 'Its time is over. “Go on” gives it 8 hours more.',
  no_progress: 'The last stretch brought nothing new, so it does not go on by itself.',
  paused: 'The standing order behind it is on hold. It goes on when that does.',
  mandate: 'The standing order behind it is no longer in force.',
};
const time = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
};

/**
 * What the owner would sign so that it goes on: whole dollars, with room for two legs like the dearest below the mark at
 * which work of its priority stops.
 */
function raised(e: Engine, r: Reader, run: Run, no: Refused): NoticeCard['raise'] {
  if (no.limit !== 'run' && no.limit !== 'day' && no.limit !== 'month') return undefined;
  if (no.mark === undefined && whyClosed(no) !== null) return undefined;
  const wanted = Math.max(((no.spent + 2 * needed(e, r, run)) * 100) / (no.mark ?? 100), no.ceiling + DOLLAR);
  return {
    ...{ limit: no.limit, ceilingMicro: Math.ceil(wanted / DOLLAR) * DOLLAR },
    ...(no.limit === 'run' ? { runId: run.id } : {}),
  };
}

const HOLDS = `SELECT id FROM cards WHERE run_id = ? AND kind = 'notice' AND state = 'open'
  AND json_extract(body, '$.code') IN (SELECT value FROM json_each(?))`;
function dropCards(t: Tx, runId: string, codes: readonly string[]): void {
  for (const c of t.prepare(HOLDS).all([runId, JSON.stringify(codes)]))
    t.updateCard(String(c['id']), { state: 'resolved', resolvedBy: null });
}
export const dropHold = (t: Tx, runId: string): void => dropCards(t, runId, [LONG_WORK]);

/**
 * The one card with which long work waits (rule 5). `null`: the engine has told of a limit that was never set, and that
 * card is the one.
 */
export function showHold(e: Engine, t: Tx, run: Run, why: HoldReason): string | null {
  const no = why === 'budget' ? e.budget.refusal(t, run.id, needed(e, t, run)) : null;
  dropHold(t, run.id);
  if (no !== null && isUnset(no)) return null;
  if (no !== null) offerMore(t, run, no);
  if (no?.scope === CLOCK) noteWrongClock(t, e.clock.now());
  dropCards(t, run.id, ['budget_reached']);
  const legs = legsOf(t, run.id);
  const began = legs[0]?.startedAt ?? run.createdAt;
  const line = lastLine(t, run);
  const raise = no === null ? undefined : raised(e, t, run, no);
  const text = [
    `“${taskWords(e, t, run)}${WAITS}${time(e.clock.now() - began)}.`,
    ...(line === null ? [] : [`So far: ${line}`]),
    `It has spent ${dollars(settled(t, ofTree(run.id)))} of ${dollars(shownLimit(t, run, e.clock.now()))}.`,
    why === 'budget'
      ? no === null
        ? 'There is not enough left for it.'
        : (whyClosed(no) ??
          `${LIMIT_WORDS[no.limit]} has too little left for one more stretch: ${dollars(no.spent)} of ${dollars(no.ceiling)}.`)
      : WHY[why],
  ].join(' ');
  const goes: NoticeAction[] =
    why === 'deadline' || why === 'no_progress' ? ['go_on'] : raise === undefined ? [] : ['raise'];
  const labels = t.prepare('SELECT labels FROM threads WHERE id = ?').get([run.threadId])?.['labels'];
  return putNotice(t, {
    ...{ code: LONG_WORK, text, actions: [...goes, 'stop_here'], threadId: run.threadId, runId: run.id },
    labels: JSON.parse(String(labels)) as Labels,
    ...(raise === undefined ? {} : { raise }),
  });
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
  waitFor(e, t, run, { ref: why, until: e.clock.now() + LIMIT_WAIT_MS });
  showHold(e, t, readRun(t, run.id), why);
}
/**
 * Work that goes on after a break keeps its money again, from the transaction in which it does (rule 4). With no room for
 * that it waits, as for any money. False: it waits. What is closed for another reason meets its next request.
 */
export function keepsAgain(e: Engine, t: Tx, run: Run): boolean {
  const no = e.budget.keep(t, run, { again: true });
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
  const unread = unreadOf(t, was);
  takeSaid(e, t, was, unread);
  const asked = unread.length > 0 || hasAsked(t, was.id);
  if (asked && isOverdue(t, readRun(t, was.id), now)) moreTime(t, was, now);
  const run = readRun(t, was.id);
  const why = whyNot(e, t, run, asked);
  if (why === null) {
    if (asked && !hasAsked(t, run.id)) pushInput(t, run, { kind: 'go_on' });
    // For the day and the month of now, before anybody else asks for what is left of them.
    e.budget.keep(t, run);
    dropHold(t, run.id);
    return { by: unread.length > 0 ? 'owner_message' : 'limit' };
  }
  if (unread.length > 0 || (w.until !== null && w.until <= now))
    return { end: { state: 'out_of_budget', reason: why } };
  if (why !== w.ref) t.prepare('UPDATE runs SET wait_ref = ? WHERE id = ?').run([why, run.id]);
  if (why !== w.ref || asksTooLittle(e, t, run)) showHold(e, t, run, why);
  return null;
}
/** The owner has signed what the card asked for, and now another limit has no room, or the same one still has none. */
function asksTooLittle(e: Engine, t: Tx, run: Run): boolean {
  const row = t.prepare(`SELECT body FROM cards WHERE id IN (${HOLDS})`).get([run.id, `["${LONG_WORK}"]`]);
  const { raise } = row === undefined ? {} : (JSON.parse(String(row['body'])) as NoticeCard);
  const no = raise === undefined ? null : e.budget.refusal(t, run.id, needed(e, t, run));
  return raise !== undefined && no !== null && (no.limit !== raise.limit || no.ceiling >= raise.ceilingMicro);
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

/** The next leg of this run, which the caller has decided on. It keeps its money from this transaction on (rule 4). */
export function openNext(e: Engine, t: Tx, run: Run): number {
  const now = e.clock.now();
  closeLeg(t, run, 'step_limit', now);
  const leg = legOf(run) + 1;
  t.prepare('UPDATE runs SET leg = ?, recoveries = 0 WHERE id = ?').run([leg, run.id]);
  const from = beganBoth(openPeriods(t, now, run.attended));
  openLeg(t, run.id, leg, now, { micro: worstLeg(t, run.id), from });
  writeInputs(
    t,
    run.id,
    storedInputs(t, run.id).filter((i) => i.kind !== 'go_on' && i.kind !== 'limit'),
  );
  return leg;
}
