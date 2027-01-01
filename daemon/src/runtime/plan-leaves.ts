/**
 * The owner's signed leave under which runs the owner did not start may draw on a subscription plan (R-637, L39b). This
 * is the ONE place that decides. Everything else — the resolver's choice of a model, the plan lane's admission, the four
 * gates that keep unattended work off a plan — only asks, through `look` (which writes nothing) or through the
 * reservation it holds. Without a leave nothing changes: child runs, hand-overs and automations stay off the plan, and
 * an attended root turn of the owner (`isOwnersTurn`) needs none and is counted nowhere.
 *
 * The steps of one turn, each in its own transaction so a kill between them neither loses a turn nor counts one twice:
 *   look     — read only, for the choice of a model (R-637 point 5). Writes nothing.
 *   reserve  — the one write that reads the leave, counts the day and writes the reservation, by the identity
 *              (run, step, attempt). Checking again under the same identity finds the same reservation (point 5).
 *   send     — right before the prompt leaves, the durable mark: it looks once more (leave, revision, account, that no
 *              message of the owner waits) and only then may the prompt go out (point 6).
 *   settle   — the request got its answer: the turn is used.
 *   release  — nothing was sent: the turn is given back.
 *
 * The day is the owner's day as `periods` opened it (R-160); a turn counts in the day of its reservation whatever the
 * clock does before it is sent (point 8). Of several leaves the narrowest that FITS the work counts, and it alone — one
 * automation, then a mandate, then all of the owner's own work; when its share is used up no wider one steps in (point 7).
 */
import { randomUUID } from 'node:crypto';
import type { SignInCard } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import { type Doubt, openPeriods, periodAt, periodsNow, timeFor } from '../engine/periods.ts';
import {
  PLAN_BUSY_WAIT_MS,
  beginPlanWait,
  beginShareWait,
  dropPlanWait,
  ownerBusyOn,
} from '../engine/plan-busy.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';

/**
 * Why a leave does not cover a turn now. `waits`: the owner is being answered (it retries, it is not given back).
 * `already`: this identity's turn was marked or settled already, so it grants no fresh send (R-637 point 9).
 */
export type LeaveRefusal =
  'no_leave' | 'foreign_origin' | 'share_used' | 'waits' | 'account_changed' | 'already';
export interface ReservedTurn {
  id: string;
  leaveId: string;
  /** The scope the turn counts under: `all`, `<bot>/<slug>`, or `mandate:<id>`. */
  work: string;
}
export type ReserveResult = { turn: ReservedTurn } | { refused: LeaveRefusal };
export type SendResult = { ok: true } | { refused: LeaveRefusal };

/** What a turn needs reserving: its identity, the sign-in it would go through, and whether the owner is present. */
export interface ReserveInput {
  runId: string;
  stepId: string;
  attempt: number;
  /** The plan sign-in the turn would run on; a leave is bound to it. */
  account: string;
  attended: boolean;
}

/** What a leave can be bound to. */
export interface Work {
  bot: string;
  automation: string | null;
  mandate: string | null;
}
/** The run that began the work, across every step of handing on (the same way up as money by R-597). */
interface OriginRun extends Work {
  id: string;
  rootId: string;
  origin: 'owner' | 'job_fired' | 'other';
}
/** One scope a turn could draw on, narrowest first. `work` is its stored key; the rest finds its leave. */
interface Candidate {
  work: string;
  where: string;
  params: readonly (string | number)[];
}
interface Leave {
  id: string;
  turnsADay: number;
}

const NO_LEAVE_HERE = 'on the computer of another person a plan answers its owner and does no work by itself';
export const TODAY = 'today:';
const HELD_OR_USED = "('held', 'used')";
const NOTICING_SHARE = 5;

/** Read the same daily ledger in Today and Health. No event, card or message is needed. */
export function noticingLimits(r: Reader, now: number): { account: string; title: string; detail: string }[] {
  const { day } = periodsNow(r, now, false);
  if (day.unsure !== null) return [];
  return r
    .prepare(
      `SELECT l.account_id, a.label FROM plan_leaves l JOIN accounts a ON a.id = l.account_id
      JOIN plan_turns p ON p.account_id = l.account_id AND p.day = ? AND p.work = 'all'
      AND p.step_id GLOB 'today:*' AND p.state = 'used'
      WHERE l.work = 'all' AND l.mandate_id IS NULL AND l.ended_at IS NULL
      GROUP BY l.account_id HAVING count(*) >= CAST(l.turns_a_day / ? AS INTEGER) ORDER BY l.account_id`,
    )
    .all([day.name, NOTICING_SHARE])
    .map((row) => ({
      account: String(row['account_id']),
      title: String(row['label']),
      detail: 'I have used my share for noticing today; I go on tomorrow. What you ordered is not affected.',
    }));
}

/** The stable code of the one card that tells the owner work-without-them on a plan sign-in has stopped. */
const STOPPED_CODE = (account: string): string => `plan_leave_stopped:${account}`;
/**
 * How a leave came to its end, in the owner's words, for the card. Only the two ends the owner is NOT present for carry
 * a cause and so a notice: the vendor refusing the plan, and the startup sweep finding a sign-in gone while the daemon
 * was off. The ends the owner makes himself in the app — signing the account out, swapping another in, ending the
 * mandate — pass no cause: the answer or sheet there already tells him the leave went with it, so no notice follows (R-637
 * desk 2026-12-27).
 */
export type EndCause = 'vendor' | 'sign_in';
const WHY: Readonly<Record<EndCause, string>> = {
  vendor: 'the plan would not cover it',
  sign_in: 'this plan sign-in is gone',
};
/** The code of the one card that says for a sign-in that work waits for the next day (R-718). */
const USED_UP_CODE = (account: string): string => `plan_share_used:${account}`;
/** What a leave of the owner's allows, as the page of the models shows it. */
export interface LeaveNow {
  account: string;
  /** `all` or `<bot>/<slug>`. */
  work: string;
  turnsPerDay: number;
  usedToday: number;
}

/** The sentence folded into an open sign-in card (exception b) rather than posting a card of its own. */
const ALSO_STOPPED =
  ' Work Xinu Bot did for you on this plan without you has stopped too; allow it again on the Models page to let it run.';

/**
 * Tell the owner, once for a sign-in, that work Xinu Bot did for them on this plan without them has stopped and how to
 * let it run again (points 10, 14). Only one message stands for a sign-in at a time, however many causes end its leaves,
 * so a swap that also lapses the billing does not pile a second on the first (Q2 "no second card"). If a sign-in card for
 * the same account is already open — the owner is being asked to sign in again at that very moment — that card carries
 * the sentence and no separate notice is posted (exception b). Written in the caller's transaction, the same one that
 * ends the leave, so the message never outlives an end that was rolled back.
 */
export function notePlanLeaveStopped(t: Tx, account: string, cause: EndCause): void {
  // Exception (b): an open sign-in card for this account carries the sentence instead of a notice of its own.
  const signIn = t
    .prepare(
      "SELECT id, body FROM cards WHERE kind = 'sign_in' AND state = 'open' AND json_extract(body, '$.accountId') = ? ORDER BY id LIMIT 1",
    )
    .get([account]);
  if (signIn !== undefined) {
    const body = JSON.parse(String(signIn['body'])) as SignInCard;
    if (!body.reason.includes(ALSO_STOPPED.trim()))
      t.updateCard(String(signIn['id']), { body: { ...body, reason: body.reason + ALSO_STOPPED } });
    return;
  }
  if (isOpen(t, STOPPED_CODE(account))) return;
  putNotice(t, {
    code: STOPPED_CODE(account),
    text: `Work Xinu Bot did for you on this plan without you has stopped, because ${WHY[cause]}. Allow it again on the Models page to let it run.`,
  });
}

/** Whether a card with this code is open. */
const isOpen = (t: Tx, code: string): boolean =>
  t
    .prepare(
      "SELECT 1 FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ? LIMIT 1",
    )
    .get([code]) !== undefined;
function closeNotice(t: Tx, code: string): void {
  const open = t
    .prepare(
      "SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?",
    )
    .all([code]);
  for (const { id } of open) t.updateCard(String(id), { state: 'superseded' });
}
/** Says once for a sign-in that its turns of today are used up and that the work goes on by itself. */
function noteUsedUp(t: Tx, account: string, unsure: Doubt | null): void {
  if (isOpen(t, USED_UP_CODE(account))) return;
  const label = t.prepare('SELECT label FROM accounts WHERE id = ?').get([account])?.['label'];
  putNotice(t, {
    code: USED_UP_CODE(account),
    text:
      unsure === 'restore'
        ? `After the restore, the number of turns used today on “${String(label ?? 'your plan')}” is unknown. Work waits for the next day.`
        : unsure === 'clock'
          ? `Work on “${String(label ?? 'your plan')}” is waiting because the date on this computer is uncertain. Check its clock. Work resumes when the daily count is certain again.`
          : `Work in the background has used its turns for today on “${String(label ?? 'your plan')}”, and no other model may take over. It goes on by itself when the next day begins. To let it go on now, allow more turns on the Models page.`,
  });
}

/**
 * End the live leaves a cause reaches — of one sign-in, of one mandate, or narrowed to one scope — and, when `cause`
 * says the owner should hear of it and a leave truly ended, tell them once for each sign-in whose leaves ended (points
 * 10, 14). Returns those sign-ins. All in the caller's transaction, so the end and its one card stand or fall together.
 */
export function endPlanLeavesIn(
  t: Tx,
  o: {
    by: 'owner' | 'vendor' | 'sign_in';
    now: number;
    account?: string;
    mandateId?: string;
    work?: string;
    /** The one notice's cause; left out for an owner-made end on the sheet, which needs none. */
    cause?: EndCause;
  },
): string[] {
  const clauses = ['ended_at IS NULL'];
  const where: (string | number)[] = [];
  for (const [col, val] of [
    ['account_id', o.account],
    ['mandate_id', o.mandateId],
    ['work', o.work],
  ] as const)
    if (val !== undefined) {
      clauses.push(`${col} = ?`);
      where.push(val);
    }
  if (o.work === 'all' && o.mandateId === undefined) clauses.push('mandate_id IS NULL');
  const sql = clauses.join(' AND ');
  const accounts = [
    ...new Set(
      t
        .prepare(`SELECT DISTINCT account_id AS a FROM plan_leaves WHERE ${sql}`)
        .all(where)
        .map((r) => String(r['a'])),
    ),
  ];
  if (accounts.length === 0) return [];
  t.prepare(`UPDATE plan_leaves SET ended_at = ?, ended_by = ? WHERE ${sql}`).run([o.now, o.by, ...where]);
  for (const a of accounts) closeNotice(t, USED_UP_CODE(a));
  if (o.cause !== undefined) for (const a of accounts) notePlanLeaveStopped(t, a, o.cause);
  return accounts;
}

/**
 * The purge of an account reaches the leaves and turns that name it (R-637). A held turn is settled first, the engine's
 * own way: one whose prompt went out (marked) counts as used, one that was never sent is given back. Every live leave of
 * the sign-in then ends as the sign-in itself does (points 10, 14). What must stay — a used turn for the day's count, an
 * ended leave for the record — stays, but names the account no more: its `account_id` is blanked, the one trace of it.
 * Idempotent, so a re-apply on an older copy of the database does no harm (the memory purge runs it inside its own tx).
 */
export function endLeavesForPurge(t: Tx, accounts: readonly string[], now: number): void {
  if (accounts.length === 0) return;
  for (const a of accounts) closeNotice(t, USED_UP_CODE(a));
  const ids = JSON.stringify(accounts);
  const inAccounts = 'account_id IN (SELECT value FROM json_each(?))';
  // A marked turn's prompt reached the vendor, so it counts as used; an unmarked one sent nothing and is released.
  t.prepare(
    `UPDATE plan_turns SET state = CASE WHEN marked_at IS NOT NULL THEN 'used' ELSE 'released' END
       WHERE ${inAccounts} AND state = 'held'`,
  ).run([ids]);
  t.prepare(
    `UPDATE plan_leaves SET ended_at = ?, ended_by = 'sign_in' WHERE ${inAccounts} AND ended_at IS NULL`,
  ).run([now, ids]);
  // The rows stay for the count and the record, but name the account no more.
  t.prepare(`UPDATE plan_turns SET account_id = '' WHERE ${inAccounts}`).run([ids]);
  t.prepare(`UPDATE plan_leaves SET account_id = '' WHERE ${inAccounts}`).run([ids]);
  // A wait names the sign-in it waits for and nothing else; with the sign-in gone the wait is void, so it goes whole. The
  // run that waited no longer has a wait row, so the plan-busy check ends its wait with `limit` and it falls to its chain
  // (R-637 point 5).
  t.prepare(`DELETE FROM plan_waits WHERE ${inAccounts}`).run([ids]);
  // The sign-in a run's lane choice resolved to is the purged account's name; it is moot once the sign-in is gone and must
  // not survive, so it is blanked (as a native-lane run's is), by the column `runs.plan_account`.
  t.prepare(`UPDATE runs SET plan_account = NULL WHERE plan_account IN (SELECT value FROM json_each(?))`).run(
    [ids],
  );
}

export class PlanLeaves {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #isHosted: () => boolean;
  readonly #queuedBusy: ((account: string, exceptRunId: string) => boolean) | undefined;

  constructor(deps: {
    store: () => Store;
    clock: Clock;
    /**
     * Whether an attended owner run is QUEUED (not yet started, so no `plan_account` is stamped yet) whose model, as the
     * planner resolves it now, would go to a plan of the same company as the asking account — so a run the owner did not
     * start waits rather than take the sign-in out from under the owner's own next message (R-637 point 5). Resolved by
     * the planner (which needs other ports), so it is injected; where it is not wired the queued case is simply not
     * counted. Unsure which account of the company → counted (the error is a short wait the deadline still ends).
     */
    queuedBusy?: (account: string, exceptRunId: string) => boolean;
    /** On the computer of another person no leave counts (R-248), also one that came along with a copy. */
    isHosted?: () => boolean;
  }) {
    this.#store = deps.store;
    this.#clock = deps.clock;
    this.#queuedBusy = deps.queuedBusy;
    this.#isHosted = deps.isHosted ?? (() => false);
  }

  /**
   * Whether a leave COULD cover this run now, for the four gates and the resolver. Writes nothing (R-637 point 5). With
   * an account it asks of that sign-in; without one, of any, so a gate may pass before the model (and its sign-in) is
   * chosen. False for an attended root owner turn is not this function's business: `isOwnersTurn` guards that, and such a
   * turn needs no leave.
   */
  /** `look` on its own read transaction, for a caller that holds none (the plan runtime's model gate). */
  probe(run: { id: string; attended: boolean }, account?: string): boolean {
    return this.#store().readTx((r) => this.look(r, run, account));
  }

  /**
   * Whether the owner is working or waiting on this sign-in now, so a run the owner did not start must wait rather than
   * draw on it (R-637 point 5). Read-only; `runId` is the asking run, which never counts against itself. Covers a run on
   * its way or running on the sign-in (the SQL `ownerBusyOn`), AND — through the injected `queuedBusy` — an attended
   * owner run still QUEUED whose model the planner would now send to a plan of the same company, so an owner's just-typed
   * message in another thread holds the sign-in before its own run has even started.
   */
  ownerBusy(account: string, runId: string): boolean {
    return (
      this.#store().readTx((r) => ownerBusyOn(r, account, runId)) ||
      (this.#queuedBusy?.(account, runId) ?? false)
    );
  }

  /** Marks that a run first waited on a sign-in, keeping the earliest time, and returns the time its deadline counts
   * from (R-637 point 5). A later wait of the same run keeps the first time, so the deadline is never renewed. */
  beginWait(runId: string, account: string): number {
    return this.#store().tx((t) => beginPlanWait(t, runId, account, this.#clock.now()));
  }

  /** The run goes on or falls to its chain, so it will not wait again: its wait mark is dropped (R-637 point 5). */
  dropWait(runId: string): void {
    this.#store().tx((t) => dropPlanWait(t, runId));
  }

  /**
   * Whether the owner's signed work may draw on this sign-in at all, for work that has no run yet, as the sheet of a
   * routine names it before the owner signs: whatever today has used. The caller vouches that the work is the owner's own.
   */
  coversWork(r: Reader, work: Work, account?: string): boolean {
    return this.#covers(r, work, account);
  }

  /** The same day and remaining turns as look(), before the routine has a run of its own. */
  availableForWork(r: Reader, work: Work, account: string): boolean {
    const day = periodAt(r, 'day', timeFor(r, this.#clock.now(), false));
    return day.unsure === null && this.#covers(r, work, account, day.name);
  }

  #covers(r: Reader, work: Work, account?: string, day?: string): boolean {
    const seen = new Set<string>();
    for (const cand of this.#candidates(work)) {
      for (const leave of this.#leavesFor(r, cand, account)) {
        if (seen.has(leave.accountId)) continue;
        seen.add(leave.accountId);
        const used = day === undefined ? 0 : this.#usedToday(r, leave.accountId, cand.work, day);
        if (used < leave.turnsADay) return true;
      }
    }
    return false;
  }

  look(r: Reader, run: { id: string; attended: boolean }, account?: string): boolean {
    const o = this.#originRun(r, run.id);
    if (o === null || o.origin !== 'owner') return false;
    const day = periodAt(r, 'day', timeFor(r, this.#clock.now(), run.attended));
    if (day.unsure !== null) return false;
    return this.#covers(r, o, account, day.name);
  }

  /** Today can use at most one fifth of the blanket share. Other work gets the last turn and goes first. */
  canNotice(r: Reader, account: string, except = ''): boolean {
    if (this.#isHosted()) return false;
    const leave = this.#leaveForScope(r, account, 'all');
    const day = periodAt(r, 'day', timeFor(r, this.#clock.now(), false));
    if (leave === null || day.unsure !== null) return false;
    const counts = r
      .prepare(
        `SELECT count(*) AS n, count(*) FILTER (WHERE step_id GLOB 'today:*') AS quiet
      FROM plan_turns WHERE account_id = ? AND day = ? AND work = 'all' AND state IN ${HELD_OR_USED} AND id <> ?`,
      )
      .get([account, day.name, except]);
    if (
      Number(counts?.['n']) + 1 >= leave.turnsADay ||
      Number(counts?.['quiet']) >= Math.floor(leave.turnsADay / NOTICING_SHARE)
    )
      return false;
    return (
      r
        .prepare(
          `SELECT 1 FROM plan_turns WHERE account_id = ? AND state = 'held' AND id <> ?
      UNION ALL SELECT 1 FROM plan_waits WHERE account_id = ? AND opens_at IS NULL LIMIT 1`,
        )
        .get([account, except, account]) === undefined
    );
  }

  /**
   * The one write that decides. By the identity (run, step, attempt): a second call under the same identity returns the
   * same reservation and takes no second turn (point 5). A refusal names why; `waits` means retry, the others mean the
   * run falls to its next model.
   */
  reserve(input: ReserveInput): ReserveResult {
    if (this.#isHosted()) return { refused: 'no_leave' };
    return this.#store().tx((t) => {
      const had = t
        .prepare(
          'SELECT id, leave_id AS leaveId, work, state, marked_at AS marked FROM plan_turns WHERE run_id = ? AND step_id = ? AND attempt = ?',
        )
        .get([input.runId, input.stepId, input.attempt]);
      if (had !== undefined) {
        const state = String(had['state']);
        // Only a still-reserved turn (held, unmarked) is handed back as the same reservation (point 5). One that was
        // marked or settled already grants no fresh reservation and no second send (point 9); a released one is taken up
        // anew below under its unchanged identity.
        if (state === 'held' && had['marked'] === null)
          return {
            turn: { id: String(had['id']), leaveId: String(had['leaveId']), work: String(had['work']) },
          };
        if (state === 'used' || had['marked'] !== null) return { refused: 'already' };
      }

      const o = this.#originRun(t, input.runId);
      if (o === null) return { refused: 'no_leave' };
      if (o.origin !== 'owner') return { refused: 'foreign_origin' };
      // One turn by a leave at a time for each sign-in (point 11): a prompt already on its way holds the next back.
      if (this.#inFlightOther(t, input.account, input.runId)) return { refused: 'waits' };
      const { day } = openPeriods(t, this.#clock.now(), input.attended);
      if (day.unsure !== null) return { refused: 'share_used' };

      const found = this.#governing(t, o, input.account);
      if (found === null) return { refused: 'no_leave' };
      const { leave, work } = found;
      if (input.stepId.startsWith(TODAY) && (work !== 'all' || !this.canNotice(t, input.account)))
        return { refused: 'share_used' };
      if (this.#usedToday(t, input.account, work, day.name) >= leave.turnsADay)
        return { refused: 'share_used' };

      // It goes on, so what said that it waits is over.
      if (!input.stepId.startsWith(TODAY)) {
        closeNotice(t, USED_UP_CODE(input.account));
        if (
          t
            .prepare('SELECT 1 FROM plan_waits WHERE run_id = ? AND opens_at IS NOT NULL')
            .get([input.runId]) !== undefined
        )
          dropPlanWait(t, input.runId);
      }
      const id = `plt_${randomUUID()}`;
      const automation = o.automation === null ? null : `${o.bot}/${o.automation}`;
      const at = this.#clock.now();
      if (had === undefined)
        t.prepare(
          `INSERT INTO plan_turns
             (id, leave_id, account_id, work, day, run_id, root_id, step_id, attempt, automation, state, marked_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', NULL, ?)`,
        ).run([
          ...[
            id,
            leave.id,
            input.account,
            work,
            day.name,
            input.runId,
            o.rootId,
            input.stepId,
            input.attempt,
          ],
          ...[automation, at],
        ]);
      // A released reservation of the same identity is taken up again: the unique identity keeps one row.
      else
        t.prepare(
          `UPDATE plan_turns SET id = ?, leave_id = ?, account_id = ?, work = ?, day = ?, root_id = ?,
             automation = ?, state = 'held', marked_at = NULL, created_at = ?
           WHERE run_id = ? AND step_id = ? AND attempt = ?`,
        ).run([
          ...[id, leave.id, input.account, work, day.name, o.rootId, automation, at],
          ...[input.runId, input.stepId, input.attempt],
        ]);
      return { turn: { id, leaveId: leave.id, work } };
    });
  }

  /**
   * The durable mark, the ONE transition from reserved to sending, right before the prompt leaves (points 4, 6). Only a
   * still-reserved turn (held, unmarked) may take it; a turn already marked, settled or given back grants no fresh send
   * (`already`, point 9). It reads everything anew in one transaction and binds to the reservation: the sign-in is still
   * this account, no prompt of another run is on its way, the root origin is still the owner's (a missing ancestor means
   * no, point 4), the clock is still sure of the owner's day (point 8), and the SAME leave id and revision it reserved
   * against is still the narrowest in force for this work (points 4, 7). Anything different: nothing is sent and the
   * reservation goes back. The reserved `leave_id` is never swapped for another revision, so a re-signed or narrowed
   * leave can never carry a turn it did not grant.
   */
  send(turnId: string, account: string): SendResult {
    return this.#mayLeave(turnId, account, false);
  }

  /**
   * The same question once more for a turn with the mark, whose first request was a test of the program without a word of
   * the owner: may the words themselves follow? It changes nothing. After a no they stay here, and the turn is used.
   */
  goesOn(turnId: string, account: string): SendResult {
    return this.#mayLeave(turnId, account, true);
  }

  /** What `send` and `goesOn` ask. A turn with the mark is not given back by any no (`#release`). */
  #mayLeave(turnId: string, account: string, isMarked: boolean): SendResult {
    return this.#store().tx((t) => {
      const turn = t
        .prepare(
          `SELECT account_id AS acc, work, day, state, marked_at AS marked, run_id AS run, leave_id AS leave,step_id AS step
             FROM plan_turns WHERE id = ?`,
        )
        .get([turnId]);
      if (turn === undefined) return { refused: 'no_leave' };
      // Only reserved -> sending sends; every other state (marked already, settled, given back) permits none.
      if (String(turn['state']) !== 'held' || (turn['marked'] !== null) !== isMarked)
        return { refused: 'already' };
      if (String(turn['acc']) !== account) {
        this.#release(t, turnId);
        return { refused: 'account_changed' };
      }
      if (
        ownerBusyOn(t, account, String(turn['run'])) ||
        this.#queuedBusy?.(account, String(turn['run'])) === true
      )
        return { refused: 'waits' };
      const o = this.#originRun(t, String(turn['run']));
      if (o === null || o.origin !== 'owner') {
        this.#release(t, turnId);
        return { refused: 'foreign_origin' };
      }
      if (
        periodAt(t, 'day', timeFor(t, this.#clock.now(), this.#attendedOf(t, String(turn['run'])))).unsure !==
        null
      ) {
        this.#release(t, turnId);
        return { refused: 'share_used' };
      }
      if (String(turn['step']).startsWith(TODAY) && !this.canNotice(t, account, turnId))
        return { refused: 'waits' };
      const work = String(turn['work']);
      // The narrowest leave in force for this run now: it must be the very leave the turn reserved against, by its id.
      const gov = this.#governing(t, o, account);
      if (gov === null || gov.work !== work || gov.leave.id !== String(turn['leave'])) {
        this.#release(t, turnId);
        return { refused: 'no_leave' };
      }
      // `used` counts this still-held turn; a leave narrowed below it since the reservation no longer covers it.
      if (gov.leave.turnsADay < this.#usedToday(t, account, work, String(turn['day']))) {
        this.#release(t, turnId);
        return { refused: 'share_used' };
      }
      if (!isMarked)
        t.prepare(
          "UPDATE plan_turns SET marked_at = ? WHERE id = ? AND state = 'held' AND marked_at IS NULL",
        ).run([this.#clock.now(), turnId]);
      return { ok: true };
    });
  }

  /** The request got its answer: the turn is used. */
  settle(turnId: string): void {
    this.#store().tx((t) => this.settleIn(t, turnId));
  }

  settleIn(t: Tx, turnId: string): void {
    t.prepare("UPDATE plan_turns SET state = 'used' WHERE id = ? AND state = 'held'").run([turnId]);
  }

  /** Nothing was sent: the turn is given back. */
  release(turnId: string): void {
    this.#store().tx((t) => this.#release(t, turnId));
  }

  /**
   * A leave is taken back. The owner did it on a device, the vendor said no, or the sign-in was removed or became another
   * account (points 10, 14). Ends every live leave of the sign-in, or only those of one scope. A notice follows only when
   * the caller passes a `cause` — the vendor refusal does; a swap or an owner-made end on the sheet does not, since the
   * owner is right there and the answer there tells him the leave went with it.
   */
  end(account: string, by: 'owner' | 'vendor' | 'sign_in', work?: string, cause?: EndCause): void {
    // The vendor refusing is always a stop the owner is not present for, so it notices of its own; the owner's own ends
    // (`owner`) are silent. Only `sign_in` is told apart by the caller: a swap passes no cause (silent), the startup
    // sweep passes `sign_in` (notices). So a caller need name a cause only for the sweep.
    const how = cause ?? (by === 'vendor' ? 'vendor' : undefined);
    this.#store().tx((t) =>
      endPlanLeavesIn(t, {
        ...{ by, now: this.#clock.now(), account },
        ...(work === undefined ? {} : { work }),
        ...(how === undefined ? {} : { cause: how }),
      }),
    );
  }

  /** A leave that hangs on a mandate ends with it (point 3), in the mandate's own transaction. The owner ends the mandate
   * himself on the sheet, which tells him the leave went too, so no notice follows (desk 2026-12-27). */
  endForMandate(t: Tx, mandateId: string): void {
    endPlanLeavesIn(t, { by: 'owner', now: this.#clock.now(), mandateId });
  }

  /**
   * A leave scoped to one automation (work `<bot>/<slug>`) ends when that automation goes or is re-made under the same
   * slug without the owner's word (A2). The owner signed the leave for the work the automation was when he tapped it; a
   * removal, or a bot's own free edit that replaces it, is not that work, so the leave must not carry into it — it ends
   * (pauses) until the owner signs anew. Silent: either the owner did it himself (the sheet tells him) or no run the
   * owner attends is present to notice, and the end is written in the scheduler's own transaction. A blanket `all` leave
   * or a mandate's leave is untouched; only this automation's own scope ends. Idempotent.
   */
  endForAutomation(t: Tx, bot: string, slug: string): void {
    endPlanLeavesIn(t, { by: 'owner', now: this.#clock.now(), work: `${bot}/${slug}` });
  }

  /** What prevents this installation from granting a leave, also shown on the Models page. */
  get unavailable(): string | undefined {
    return this.#isHosted() ? NO_LEAVE_HERE : undefined;
  }

  /** Writes a signed leave, in its own transaction. */
  grant(o: { account: string; work: string; turnsPerDay: number; mandateId?: string }): string {
    return this.#store().tx((t) => this.grantIn(t, o));
  }

  /**
   * Writes a leave that the owner has signed (the route behind the sheet has verified the body). The one before it for the
   * same sign-in and the same work ends with it, as `look` counts every live one and a larger old one would go on. What
   * the day has used already stays used (point 7).
   */
  grantIn(
    t: Tx,
    o: {
      account: string;
      /** `all` or `<bot>/<slug>`. */
      work: string;
      turnsPerDay: number;
      mandateId?: string;
      /** The device whose key signed it. */
      by?: string;
    },
  ): string {
    const why = this.unavailable;
    if (why !== undefined) throw new XinuError('unsupported', why);
    const id = `pll_${randomUUID()}`;
    const now = this.#clock.now();
    const mandate = o.mandateId ?? null;
    t.prepare(
      `UPDATE plan_leaves SET ended_at = ?, ended_by = 'owner'
         WHERE account_id = ? AND work = ? AND mandate_id IS ? AND ended_at IS NULL`,
    ).run([now, o.account, o.work, mandate]);
    t.prepare(
      `INSERT INTO plan_leaves (id, account_id, work, turns_a_day, mandate_id, signed_at, created_at, signed_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([id, o.account, o.work, o.turnsPerDay, mandate, now, now, o.by ?? null]);
    closeNotice(t, USED_UP_CODE(o.account));
    closeNotice(t, STOPPED_CODE(o.account));
    return id;
  }

  /** Fewer turns than were signed, or with 0 none any more, which needs no signature (point 3). */
  narrowIn(t: Tx, o: { account: string; work: string; turnsPerDay: number }): void {
    const leave = this.#leaveForScope(t, o.account, o.work);
    // It is taken back already, by another device or by an end of its own.
    if (leave === null && o.turnsPerDay === 0) return;
    if (leave === null) throw new XinuError('not_found', 'nothing is allowed there any more');
    if (o.turnsPerDay > leave.turnsADay)
      throw new XinuError('needs_approval', 'more turns than were signed need the signature of the owner');
    if (o.turnsPerDay === 0)
      endPlanLeavesIn(t, { by: 'owner', now: this.#clock.now(), account: o.account, work: o.work });
    else t.prepare('UPDATE plan_leaves SET turns_a_day = ? WHERE id = ?').run([o.turnsPerDay, leave.id]);
  }

  /** What stands for each sign-in by the owner's own signature on the page of the models, all of their work first. */
  standing(r: Reader): LeaveNow[] {
    if (this.#isHosted()) return [];
    const { day } = periodsNow(r, this.#clock.now());
    return r
      .prepare(
        `SELECT account_id AS acc, work, turns_a_day AS turns FROM plan_leaves
           WHERE ended_at IS NULL AND mandate_id IS NULL ORDER BY work <> 'all', signed_at, rowid`,
      )
      .all()
      .map((row) => {
        const [account, work] = [String(row['acc']), String(row['work'])];
        const usedToday = this.#usedToday(r, account, work, day.name);
        return { account, work, turnsPerDay: Number(row['turns']), usedToday };
      });
  }

  /**
   * Whether a leave of the owner's covers this run on this sign-in and allows it nothing more today. Null: it has turns
   * left, or none covers it. A day in doubt counts as used up (point 8). `opensAt`: when the next day begins.
   */
  usedUp(
    r: Reader,
    run: { id: string; attended: boolean },
    account: string,
  ): { opensAt: number; unsure: Doubt | null } | null {
    const o = this.#originRun(r, run.id);
    if (o === null || o.origin !== 'owner') return null;
    const now = this.#clock.now();
    const day = periodAt(r, 'day', timeFor(r, now, run.attended));
    const found = this.#governing(r, o, account);
    if (found === null || found.leave.turnsADay === 0) return null;
    if (day.unsure === null && this.#usedToday(r, account, found.work, day.name) < found.leave.turnsADay)
      return null;
    // The clock may be in doubt for longer than the day by it lasts, and then it is looked at again now and then.
    return { opensAt: Math.max(day.to, now + PLAN_BUSY_WAIT_MS), unsure: day.unsure };
  }

  /**
   * No model is left for this run but a plan that it may use and that it cannot have now (R-718): the owner is still on it,
   * or its share of today is used up. It waits, and of the second the owner is told once. `accounts`: the plans that it may
   * ask, in their order. Null: it waits for none of them.
   */
  waitForPlan(run: { id: string; attended: boolean }, accounts: readonly string[]): { until: number } | null {
    const busy = this.#busyOf(run, accounts);
    if (busy !== undefined) return { until: this.beginWait(run.id, busy) + PLAN_BUSY_WAIT_MS };
    return this.#store().tx((t) => {
      for (const account of accounts) {
        const used = this.usedUp(t, run, account);
        if (used === null) continue;
        const { opensAt } = used;
        beginShareWait(t, { runId: run.id, account, now: this.#clock.now(), opensAt });
        noteUsedUp(t, account, used.unsure);
        return { until: opensAt };
      }
      return null;
    });
  }
  /** Whether `waitForPlan` finds one to wait for. Writes nothing. */
  wouldWait(run: { id: string; attended: boolean }, accounts: readonly string[]): boolean {
    return (
      this.#busyOf(run, accounts) !== undefined ||
      this.#store().readTx((r) => accounts.some((a) => this.usedUp(r, run, a) !== null))
    );
  }
  /** The first plan that it may use and that the owner is on. */
  #busyOf(run: { id: string; attended: boolean }, accounts: readonly string[]): string | undefined {
    return accounts.find((a) => this.probe(run, a) && this.ownerBusy(a, run.id));
  }

  /** Ends what devices that were never the owner's have signed (R-718), and says so in one line. */
  takeBackIn(t: Tx, devices: readonly string[]): string[] {
    const ended = t
      .prepare(
        `UPDATE plan_leaves SET ended_at = ?, ended_by = 'owner'
           WHERE ended_at IS NULL AND signed_by IN (SELECT value FROM json_each(?)) RETURNING account_id`,
      )
      .all([this.#clock.now(), JSON.stringify(devices)]);
    for (const row of ended) closeNotice(t, USED_UP_CODE(String(row['account_id'])));
    return ended.length === 0 ? [] : ['It let work in the background use a plan of yours. That has ended.'];
  }

  /** Gives back a still-reserved turn only. A marked turn's prompt is on its way, so it is never released (point 9). */
  #release(t: Tx, turnId: string): void {
    t.prepare(
      "UPDATE plan_turns SET state = 'released' WHERE id = ? AND state = 'held' AND marked_at IS NULL",
    ).run([turnId]);
  }

  /** Whether the run is the owner's attended talk, so its day is read as the owner's attended day (point 8). */
  #attendedOf(r: Reader, runId: string): boolean {
    return Number(r.prepare('SELECT attended FROM runs WHERE id = ?').get([runId])?.['attended'] ?? 0) === 1;
  }

  /** A prompt of another run is already on its way on this sign-in (point 11, one turn at a time). */
  #inFlightOther(r: Reader, account: string, runId: string): boolean {
    return (
      r
        .prepare(
          "SELECT 1 FROM plan_turns WHERE account_id = ? AND state = 'held' AND marked_at IS NOT NULL AND run_id <> ? LIMIT 1",
        )
        .get([account, runId]) !== undefined
    );
  }

  /** The scopes this run could draw on, narrowest first: one automation, then a mandate, then all of the owner's work. */
  #candidates(o: Work): Candidate[] {
    const out: Candidate[] = [];
    if (o.automation !== null)
      out.push({
        work: `${o.bot}/${o.automation}`,
        where: 'work = ? AND mandate_id IS NULL',
        params: [`${o.bot}/${o.automation}`],
      });
    if (o.mandate !== null)
      out.push({ work: `mandate:${o.mandate}`, where: 'mandate_id = ?', params: [o.mandate] });
    out.push({ work: 'all', where: "work = 'all' AND mandate_id IS NULL", params: [] });
    return out;
  }

  /** The governing leave for this run and sign-in: the narrowest scope that has a live leave, and that leave (point 7). */
  #governing(r: Reader, o: OriginRun, account: string): { leave: Leave; work: string } | null {
    if (this.#isHosted()) return null;
    for (const cand of this.#candidates(o)) {
      const leave = this.#leaveForScope(r, account, cand.work);
      if (leave !== null) return { leave, work: cand.work };
    }
    return null;
  }

  /** The live leave of a scope for a sign-in, the latest signed when more than one answers (a new one replaces the old). */
  #leaveForScope(r: Reader, account: string, work: string): Leave | null {
    const where = work.startsWith('mandate:')
      ? 'mandate_id = ?'
      : work === 'all'
        ? "work = 'all' AND mandate_id IS NULL"
        : 'work = ? AND mandate_id IS NULL';
    const params = work.startsWith('mandate:')
      ? [account, work.slice('mandate:'.length)]
      : work === 'all'
        ? [account]
        : [account, work];
    const row = r
      .prepare(
        `SELECT id, turns_a_day AS turns FROM plan_leaves WHERE account_id = ? AND ${where} AND ended_at IS NULL
         ORDER BY signed_at DESC, rowid DESC LIMIT 1`,
      )
      .get(params);
    return row === undefined ? null : { id: String(row['id']), turnsADay: Number(row['turns']) };
  }

  /** Every live leave of a scope (any sign-in, or one), for the account-less gate. */
  #leavesFor(r: Reader, cand: Candidate, account?: string): (Leave & { accountId: string })[] {
    if (this.#isHosted()) return [];
    const where = account === undefined ? cand.where : `account_id = ? AND ${cand.where}`;
    const params = account === undefined ? cand.params : [account, ...cand.params];
    return r
      .prepare(
        `SELECT id, account_id AS acc, turns_a_day AS turns FROM plan_leaves WHERE ${where} AND ended_at IS NULL ORDER BY signed_at DESC, rowid DESC`,
      )
      .all(params)
      .map((row) => ({
        id: String(row['id']),
        turnsADay: Number(row['turns']),
        accountId: String(row['acc']),
      }));
  }

  /** How many turns of this scope the account has held or used in this day (released ones do not count). */
  #usedToday(r: Reader, account: string, work: string, day: string): number {
    const row = r
      .prepare(
        `SELECT count(*) AS n FROM plan_turns WHERE account_id = ? AND work = ? AND day = ? AND state IN ${HELD_OR_USED}`,
      )
      .get([account, work, day]);
    return Number(row?.['n'] ?? 0);
  }

  /** The run that began the work, up through every hand-off (the `ORIGIN` way of `engine/usage.ts`, R-597). */
  #originRun(r: Reader, runId: string): OriginRun | null {
    const row = r
      .prepare(
        `WITH RECURSIVE up (id, parent) AS (
           SELECT a.id, CASE WHEN a.link = 'handoff' THEN a.parent_id END
             FROM runs r JOIN runs a ON a.id = r.root_id WHERE r.id = ?
           UNION
           SELECT w.id, CASE WHEN w.link = 'handoff' THEN w.parent_id END
             FROM up JOIN runs p ON p.id = up.parent JOIN runs w ON w.id = p.root_id)
         SELECT o.id, o.root_id AS root, o.origin, o.bot, o.automation, o.mandate
           FROM up JOIN runs o ON o.id = up.id WHERE up.parent IS NULL`,
      )
      .get([runId]);
    if (row === undefined) {
      // No hand-off chain (the run's root is its origin): read the root directly.
      const root = r.prepare('SELECT root_id FROM runs WHERE id = ?').get([runId]);
      if (root === undefined) return null;
      const o = r
        .prepare('SELECT id, root_id AS root, origin, bot, automation, mandate FROM runs WHERE id = ?')
        .get([String(root['root_id'])]);
      if (o === undefined) return null;
      return this.#toOrigin(o);
    }
    return this.#toOrigin(row);
  }

  #toOrigin(row: Record<string, unknown>): OriginRun {
    return {
      id: String(row['id']),
      rootId: String(row['root']),
      origin: String(row['origin']) as OriginRun['origin'],
      bot: String(row['bot']),
      automation: (row['automation'] ?? null) as string | null,
      mandate: (row['mandate'] ?? null) as string | null,
    };
  }
}
