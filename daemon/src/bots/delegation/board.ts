import { putNotice } from '../../engine/health.ts';
import { ACTIVE_STATES, BROKEN, RESTORE, isSilent, wasStopped } from '../../engine/links.ts';
import type { LinkHooks } from '../../engine/registry.ts';
import { type Reader, isActive, readRun, runsWhere } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { WORD_WAITS } from '../../engine/word-waits.ts';
import { Wakes } from '../../engine/wakes.ts';
import { fault, defineFaultPoints } from '../../engine/fault.ts';
import { NO_RULES } from '../../prompt/built-in-sources.ts';
import { isGuest } from '../../store/guests.ts';
import type { Store, Tx } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import { answerOf, labelsOfRun, lastWords } from './answer.ts';
import { guestEnded } from './guests.ts';
import { modeBelow } from './limits.ts';
import { nameOfBot, say } from './links.ts';
import type { DelegationParts } from './parts.ts';
import { ANSWER_TOKENS, cutAtSentence } from './peer-block.ts';
import {
  type Task,
  MOST_ATTEMPTS,
  findTask,
  hasWords,
  isGivenUp,
  markedWith,
  runsFor,
  tasksWhere,
  without,
  writeTask,
} from './tasks.ts';

FAULT: defineFaultPoints('delegation', ['before_claim', 'after_report']);

const LEASE_MS = 15 * 60_000;
const HANDED_ON = 'root_run_id IS NOT NULL';

/**
 * The tasks that bots hand to each other. Nobody asks it for work: the run that a task woke claims it as it starts, holds
 * it while it lives, and its end is written here in the transaction that ends it (rules 32 to 35).
 */
export class Board implements LinkHooks {
  readonly #p: DelegationParts;
  readonly #wakes: Wakes;

  constructor(p: DelegationParts) {
    this.#p = p;
    this.#wakes = new Wakes(p.clock, { error: (what, e, more) => p.log().error(what, e, more) });
  }

  // -- What the engine tells, in its own transactions

  starts(t: Tx, run: Run): string | null {
    const task = this.#of(t, run);
    if (task === null) return 'task_gone';
    if (task.state !== 'open') return task.state === 'claimed' ? 'task_taken' : 'task_over';
    FAULT: fault('before_claim');
    const leaseUntil = this.#p.clock.now() + LEASE_MS;
    writeTask(t, { ...task, state: 'claimed', claimedBy: run.id, leaseUntil }, run.threadId);
    return null;
  }

  ended(t: Tx, run: Run): void {
    if (run.link === 'consult' || run.link === 'spawn') return this.#answered(t, run);
    const task = this.#of(t, run);
    if (run.link !== 'handoff') return this.#afterWords(t, task, run);
    // The owner has cancelled it, or another run has it by now: whatever this one says comes too late.
    if (task === null || task.state === 'cancelled' || task.body.report !== undefined) return;
    // One that never began has claimed nothing.
    if (task.claimedBy !== run.id && task.state !== 'open') return;
    const { state, stateReason } = run;
    if (stateReason === RESTORE) return this.#takenBack(t, task, run);
    const stopped = wasStopped({ state, reason: stateReason });
    // Without the owner's rules for it nothing was begun, and a second try would find the same.
    if (stateReason === NO_RULES && task.state !== 'done') return this.#stuck(t, task, run, 'no_rules');
    const broke = state === 'failed' || (state === 'cancelled' && !stopped);
    if (broke && task.state !== 'done') return this.#lapsed(t, task, run);
    if (stateReason === BROKEN && task.state !== 'done') return this.#stuck(t, task, run);
    // Also one that the bot itself has marked as done before it ended.
    const well = state === 'succeeded' || state === 'nothing_to_do';
    const { text } = cutAtSentence(lastWords(t, run), ANSWER_TOKENS);
    const over = markedWith(
      {
        ...without(task, 'leaseUntil'),
        state: well || task.state === 'done' ? 'done' : 'cancelled',
        body: { ...task.body, report: { state, runId: run.id, text } },
      },
      labelsOfRun(t, run),
    );
    writeTask(t, over, run.threadId);
    FAULT: fault('after_report');
    this.#report(t, over, stopped);
  }

  /**
   * The owner has had their answer in the thread of a task that was to be tried again meanwhile: now it is. With their
   * "stop" it is over.
   */
  #afterWords(t: Tx, task: Task | null, run: Run): void {
    if (task === null || task.state !== 'open' || isGivenUp(task)) return;
    if (run.stateReason === RESTORE) return this.#takenBack(t, task, run);
    if (!wasStopped({ state: run.state, reason: run.stateReason })) return this.wake(t, task);
    this.#end(t, task, run, run.state);
  }

  /** The backup knows nothing of what was done for it since, so nothing of it begins again by itself. */
  #takenBack(t: Tx, task: Task, run: Run): void {
    this.#end(t, task, run, RESTORE);
  }
  #end(t: Tx, task: Task, run: Run, state: string, how?: string): void {
    const over: Task = {
      ...without(task, 'leaseUntil'),
      ...{ state: 'cancelled', body: { ...task.body, report: { state, runId: run.id, text: '' } } },
    };
    writeTask(t, over, run.threadId);
    this.tellState(t, over, undefined, how);
  }

  works(r: Reader, run: Pick<Run, 'bot' | 'space'>): boolean {
    const bot = this.#p.roster().find(r, run.bot);
    return bot?.state === 'active' && bot.rights.spaces.includes(run.space);
  }

  wordWaits(t: Tx, run: Run): void {
    const told = tasksWhere(
      t,
      `${HANDED_ON} AND state IN ('done', 'cancelled') AND EXISTS (SELECT 1 FROM runs r
         WHERE r.thread_id = tasks.thread_id AND r.link = 'handoff' AND r.parent_id = ?)
       ORDER BY created_at DESC, id DESC`,
      [run.parentId ?? ''],
    ).filter((k) => k.title !== '');
    const [task, ...more] = told;
    const what =
      task === undefined || more.length > 0
        ? 'what other bots have done is being told'
        : `${JSON.stringify(task.title)}, which ${this.#receiver(t, task)} has done, is being told`;
    putNotice(t, {
      ...{ code: WORD_WAITS, actions: ['answer_now'], threadId: run.threadId, runId: run.id },
      ...(task === undefined ? {} : { labels: told.map((k) => k.labels).reduce(unionLabels) }),
      text: `Your message waits while ${what}. It is answered right after that.`,
    });
  }

  /** What was handed on goes on by itself, so "stop" does not end it (R-524). The owner is told what that is. */
  stopped(t: Tx, threadId: string): void {
    const left = tasksWhere(
      t,
      `state IN ('open', 'claimed') AND ${HANDED_ON} AND EXISTS (SELECT 1 FROM runs r JOIN runs p ON p.id = r.parent_id
         WHERE r.thread_id = tasks.thread_id AND r.link = 'handoff' AND r.state IN (${ACTIVE_STATES}) AND p.thread_id = ?)
       ORDER BY created_at, id`,
      [threadId],
    ).map((k) => `${JSON.stringify(k.title)} with ${this.#receiver(t, k)}`);
    if (left.length === 0) return;
    const ends = left.length === 1 ? 'Say so if it is to end too.' : 'Say so if any of them is to end too.';
    this.#line(t, threadId, `Stopped. This goes on: ${left.join(', ')}. ${ends}`);
  }
  #receiver(r: Reader, { toBot }: Task): string {
    return toBot === undefined ? 'another bot' : nameOfBot(this.#p, r, toBot);
  }
  #line(t: Tx, threadId: string, text: string): void {
    t.putMessage({
      ...{ role: 'system', source: 'system', origin: 'system', threadId },
      blocks: [{ type: 'text', text }],
    });
  }

  /** The task that woke this run. Each has a thread of its own. */
  #of(r: Reader, run: Run): Task | null {
    return tasksWhere(r, `thread_id = ? AND ${HANDED_ON}`, [run.threadId])[0] ?? null;
  }

  /** The exchange stands in the thread of the one that asked, too (rule 21). One that ended with it has nobody to tell. */
  #answered(t: Tx, run: Run): void {
    if (isGuest(run)) return guestEnded(this.#p, t, run);
    if (run.parentId === undefined || run.stateReason === 'parent') return;
    const a = answerOf(t, run.id, this.#p.blob);
    const name = nameOfBot(this.#p, t, run.bot);
    const text =
      a.text === '' ? `${name} ended without an answer (${a.state}).` : `${name} answered: ${a.text}`;
    const { threadId } = readRun(t, run.parentId);
    say(this.#p, t, { threadId, runId: run.id, text, origin: a.origin });
  }

  /** A run took it and did not come to an end. Once more it is tried by itself, and then the owner hears of it. */
  #lapsed(t: Tx, task: Task, run: Run | null): void {
    if (run?.stateReason === BROKEN) return this.#stuck(t, task, run);
    const open = tried(t, task, run, task.body.attempts + 1);
    writeTask(t, open, open.threadId ?? null);
    if (isGivenUp(open)) return this.#givenUp(t, open);
    this.wake(t, open);
  }
  /** How far that run came is not known, or it may not begin, so nobody does it again unless the owner says so. */
  #stuck(t: Tx, task: Task, run: Run, why: Why = 'unclear'): void {
    const open = tried(t, task, run, Math.max(task.body.attempts + 1, MOST_ATTEMPTS));
    writeTask(t, open, open.threadId ?? null);
    this.#givenUp(t, open, why);
  }
  #givenUp(t: Tx, task: Task, why: Why = 'tried'): void {
    const sender = this.#sender(t, task);
    const who = task.toBot === undefined ? 'A bot' : nameOfBot(this.#p, t, task.toBot);
    const says: Readonly<Record<Why, string>> = {
      unclear: `${who} was at work on "${task.title}" and broke off, so part of it, or all of it, may be done. It is not tried again by itself. Look at what is there, then tell ${who} to go on, or end the task.`,
      tried: `${who} could not finish "${task.title}" and has tried twice. It is not tried again by itself. Tell ${who} to try again, or end the task.`,
      no_rules: `${who} has not begun with "${task.title}": your rules for this work could not be read whole, and without them nothing of it is done. Look at the rules of the work, then tell ${who} to go on, or end the task.`,
    };
    putNotice(t, {
      ...{ code: 'task_stuck', labels: task.labels, text: says[why] },
      ...(sender === null || sender.space !== task.space ? threadOf(task) : { threadId: sender.threadId }),
    });
    this.tellState(t, task, sender, why === 'tried' ? howItIs(task) : LEFT[why]);
  }

  /**
   * Lets the receiving bot begin with a task, once for each attempt. While another run is there, such as the one that
   * answers the owner, nothing begins: the end of that one wakes it (`#afterWords`).
   */
  wake(t: Tx, task: Task): void {
    const [first, last = first] = [runsFor(t, task)[0], runsFor(t, task).at(-1)];
    // Its end is not written here yet: what was stopped, taken back or broken off is over, whoever asks.
    if (last !== undefined && !isActive(last.state) && isOver(last)) return this.ended(t, last);
    if (first?.parentId === undefined || task.toBot === undefined || task.threadId === undefined) return;
    const others = `thread_id = ? AND state IN (${ACTIVE_STATES})`;
    if (runsWhere(t, others, [task.threadId]).length > 0) return;
    // They were purged, or came from a device that was never the owner's. Nobody can do it, and it must not hang either.
    if (!hasWords(t, task)) return this.#end(t, task, first, 'cancelled', NO_WORDS);
    const { attempts, budgetMicro = 0, requestRef } = task.body;
    this.#p.linked().begin(t, {
      ...{ link: 'handoff', from: first.parentId, stepId: `${first.linkStep ?? task.id}#${attempts}` },
      ...{ threadId: task.threadId, bot: task.toBot, space: task.space, attended: false, budgetMicro },
      mode: modeBelow(t, task.mode, task.toBot),
      ...(requestRef === undefined ? {} : { requestRef }),
    });
  }

  #sender(r: Reader, task: Task): Run | null {
    const [first] = runsFor(r, task);
    return first?.parentId === undefined ? null : readRun(r, first.parentId);
  }

  /** In the same space the sender goes on with what came of it; another space gets the state and no word more (rule 16). */
  #report(t: Tx, task: Task, stopped: boolean): void {
    const sender = this.#sender(t, task);
    if (sender === null) return;
    if (sender.space === task.space && !stopped && this.works(t, sender))
      return this.#p.linked().tell(t, sender.id, { kind: 'task', taskId: task.id });
    this.tellState(t, task, sender);
  }
  /** One line of code in the thread of the bot that handed it on. */
  tellState(t: Tx, task: Task, sender = this.#sender(t, task), how = howItIs(task)): void {
    if (sender === null) return;
    this.#line(
      t,
      sender.threadId,
      `${JSON.stringify(task.title)}, given to ${this.#receiver(t, task)}, ${how}.`,
    );
  }

  // -- Leases

  /** At the start, and whenever the next lease is over: one timer for all of them, and none when nothing is claimed. */
  look(): void {
    this.#p.store().tx((t) => {
      const now = this.#p.clock.now();
      for (const task of tasksWhere(t, `state = 'claimed' AND lease_until <= ? AND ${HANDED_ON}`, [now])) {
        const isDone = this.#alone(t, task, () => {
          const run = task.claimedBy === undefined ? null : readRun(t, task.claimedBy);
          if (run !== null && isActive(run.state)) renew(t, task, now + LEASE_MS);
          else if (run === null) this.#lapsed(t, task, null);
          else this.ended(t, run);
        });
        // Whatever is still due would be looked at again at once, and again.
        if (!isDone || isDue(findTask(t, task.id), now)) renew(t, task, now + LEASE_MS);
      }
    });
    this.#arm();
  }
  #arm(): void {
    const next = this.#p
      .store()
      .readTx((r) => r.prepare("SELECT min(lease_until) AS at FROM tasks WHERE state = 'claimed'").get())?.[
      'at'
    ];
    this.#wakes.set('lease', typeof next === 'number' ? next : null, () => this.look());
  }
  /** After a start: a task that nobody works on and that may still be tried. */
  wakeOpen(): void {
    this.#p.store().tx((t) => {
      for (const task of tasksWhere(t, `state = 'open' AND ${HANDED_ON}`)) {
        if (isGivenUp(task)) continue;
        this.#alone(t, task, () => {
          this.wake(t, task);
        });
      }
    });
  }

  /** One task for which something throws keeps no other from its turn, and no start from going on. */
  #alone(t: Tx, task: Task, fn: () => void): boolean {
    try {
      t.savepoint(fn);
      return true;
    } catch (e) {
      this.#p.log().error('delegation.task', e, { task: task.id });
      return false;
    }
  }

  /** Follows what is claimed. */
  follow(s: Store): () => void {
    return s.onCommit((events) => {
      if (events.some((e) => e.type === 'task.changed')) this.#arm();
    });
  }
  close(): void {
    this.#wakes.close();
  }
}

/** Why nobody tries a task again by itself: two tries, one of which nobody knows how far it came, or no rules to go by. */
type Why = 'tried' | 'unclear' | 'no_rules';
const LEFT: Readonly<Record<Exclude<Why, 'tried'>, string>> = {
  unclear: 'broke off. It is still open',
  no_rules:
    "was not begun: the owner's rules for it could not be read whole, and without them it is not done. It is still open",
};
const NO_WORDS = 'has ended: what it was about is not there any more';
function howItIs({ state, body }: Task): string {
  if (state === 'done') return 'is done';
  if (state === 'open') return 'was not finished in two tries. It is still open';
  if (body.report?.state === RESTORE) return 'has ended with the restore of a backup';
  return `has ended: ${body.report?.state.replaceAll('_', ' ') ?? 'cancelled'}`;
}
/** Nobody is told: nothing has changed for anybody but the clock. */
function renew(t: Tx, task: Task, until: number): void {
  t.prepare('UPDATE tasks SET lease_until = ? WHERE id = ?').run([until, task.id]);
}
const isDue = (k: Task | null, now: number): boolean =>
  k?.state === 'claimed' && k.leaseUntil !== undefined && k.leaseUntil <= now;
const isOver = (run: Run): boolean => run.stateReason === BROKEN || isSilent(run);
/** Open again after a run that did not come to an end. */
function tried(t: Tx, task: Task, run: Run | null, attempts: number): Task {
  const open: Task = {
    ...without(task, 'leaseUntil', 'claimedBy'),
    ...{ state: 'open', body: { ...task.body, attempts } },
  };
  return run === null ? open : markedWith(open, labelsOfRun(t, run));
}
const threadOf = (task: Task): { threadId?: string } =>
  task.threadId === undefined ? {} : { threadId: task.threadId };
