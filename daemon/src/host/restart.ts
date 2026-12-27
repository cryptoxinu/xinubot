import type { HostRestartView, OwnerBody } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import { type Reader, isHeldBy, isPaused } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { timeWords } from '../model-control/labels.ts';
import type { CallContext } from '../ports.ts';
import { type Tx, openOf } from '../store/index.ts';
import { type HostState, hostState, setHostState } from './state.ts';

const MINUTE = 60_000;
/** Whose hold it is. */
export const PAUSED_BY_RESTART = 'restart';
export const HOST_RESTART = 'host_restart';
/** How far ahead the Mac is expected back where nothing was measured (L85, rule 13). */
export const SUGGESTED_MINUTES = 10;
export const MOST_MINUTES = 120;
/** The clocks of a phone and of this Mac may differ by so much. */
const SLACK_MS = MINUTE;
/** So long after the expected time a Mac that still runs will not be restarted any more, and all goes on. */
const GIVES_UP_MS = 30 * MINUTE;
/** So often it is looked at while a restart is prepared, or the card of a return is still to come. */
const LOOK_MS = 30_000;
/** So long the card waits for what is made up for. What is not over then is said to be at work. */
const MADE_UP_MS = 30 * MINUTE;
/** A clock that is set moves the time of the start with it, by no more than this between two looks. */
const SAME_BOOT_MS = MINUTE;

/**
 * For the administrator of the Mac, whose hand alone restarts it (SEC-340). `docs/operations/host-restart.md` has the same
 * sentences, and a test keeps the two equal. The steps after the restart are those for a Mac without a way to sign in from
 * elsewhere, as none was measured (rule 20).
 */
export const RESTART_STEPS: readonly string[] = [
  'At the Mac, open Terminal in the account of an administrator.',
  'Type "sudo fdesetup authrestart" and press Return. It asks for the password of the administrator, and then who opens the disk. The Mac restarts, and its disk is open afterwards.',
  'If it says that FileVault is off, choose Restart in the Apple menu instead.',
  'Someone has to sign in at the Mac: first the account in which Xinu Bot runs, then every other account that has work to do.',
  'Lock the screen with Control-Command-Q and do not log out. Xinu Bot goes on by itself and says what was missed.',
];

/** Whether the Mac has started anew since a daemon saw it last. `lastUp`: the newest time at which one ran. */
export function hasRestarted(seen: number, boot: number, lastUp: number | null): boolean {
  if (boot - seen <= SAME_BOOT_MS) return false;
  // A clock that was put right moves the start of the Mac too. But that start lies before the daemon ran.
  return lastUp === null || boot >= lastUp - SAME_BOOT_MS;
}

const lengthWords = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 120) return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
};
const count = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;

/** The automations that were due while the Mac was away, by what became of them, and what was sent. */
export interface Missed {
  done: number;
  nothing: number;
  failed: number;
  atWork: number;
  left: number;
  /** Nobody has looked yet whether these were due. */
  unread: number;
  /** Actions that were on their way and of which nobody knows the result yet. */
  unsure: number;
}

/** The one card after the Mac came back (rules 16 and 17). Without `isKnown` nobody can say what was due. */
export function returnWords(
  r: Pick<HostState['returned'], 'from' | 'until' | 'boot' | 'isPlanned'>,
  m: Missed,
  zone: string,
  isKnown = true,
): string {
  const first = r.isPlanned
    ? `The Mac was restarted and Xinu Bot goes on. It was away for ${lengthWords(r.until - r.from)}.`
    : `The Mac restarted by itself ${timeWords(r.boot, r.until, zone)}. Xinu Bot was away for ${lengthWords(r.until - r.from)}.`;
  const sent =
    m.unsure === 0
      ? 'Nothing was sent twice.'
      : `${count(m.unsure, 'action was', 'actions were')} on the way, and it is not known yet whether it took effect. Nothing is sent twice.`;
  return `${first} ${isKnown ? missedWords(m) : 'What was due in that time is not known.'} ${sent}`;
}

function missedWords(m: Missed): string {
  const due = m.done + m.nothing + m.failed + m.atWork + m.left + m.unread;
  if (due === 0) return 'Nothing was due in that time.';
  const say = (n: number, words: string): string[] => (n === 0 ? [] : [`${n} ${words}`]);
  return [
    `${count(due, 'automation was', 'automations were')} due in that time.`,
    ...say(m.done, `${m.done === 1 ? 'was' : 'were'} made up for.`),
    ...say(m.nothing, 'had nothing to do.'),
    ...say(m.failed, 'failed.'),
    ...say(m.atWork, `${m.atWork === 1 ? 'is' : 'are'} still at work.`),
    ...say(m.unread, `${m.unread === 1 ? 'has' : 'have'} not begun yet.`),
    ...say(m.left, `${m.left === 1 ? 'was' : 'were'} left out.`),
  ].join(' ');
}

/** What was missed, from the rows alone. */
export function missedIn(r: Reader, { from, until }: { from: number; until: number }): Missed {
  const n = (sql: string, ...a: number[]): number => Number(r.prepare(sql).get(a)?.['n'] ?? 0);
  const was = (states: string): number =>
    n(
      `SELECT count(*) AS n FROM occurrences WHERE due_at > ? AND due_at <= ? AND state IN (${states})`,
      from,
      until,
    );
  return {
    ...{ done: was("'done'"), nothing: was("'nothing_to_do'"), failed: was("'failed'") },
    ...{ atWork: was("'due', 'running'"), left: was("'skipped', 'coalesced', 'gated_out'") },
    unread: n(
      "SELECT count(*) AS n FROM automations WHERE enabled = 1 AND holds = '[]' AND next_due_at > ? AND next_due_at <= ?",
      from,
      until,
    ),
    unsure: n(
      "SELECT count(*) AS n FROM actions WHERE state = 'unconfirmed' AND dispatched_at >= ? AND dispatched_at <= ?",
      from - 60 * MINUTE,
      until,
    ),
  };
}

const cardWords = (expectedBackAt: number, now: number, zone: string): string =>
  [
    `Everything has stopped, and the Mac may be restarted now. It is expected back ${timeWords(expectedBackAt, now, zone)}.`,
    ...RESTART_STEPS.map((step, i) => `${i + 1}. ${step}`),
  ].join('\n');

/** The restart of the Mac: the signed word of the owner before it, and what follows until all goes on (rules 13 to 17). */
export class HostRestart {
  readonly #h: Host;
  #timer: { cancel(): void } | null = null;
  #looking: Promise<void> | null = null;
  #finishing: Promise<void> | null = null;
  /** The engine and the scheduler have begun, or are known to be off. */
  #isSettled = false;
  #isStopped = false;

  constructor(h: Host) {
    this.#h = h;
  }

  /** In the transaction that spends the signature. Nothing is stopped before it and nothing goes out after it. */
  accept(t: Tx, c: CallContext): void {
    const { signed } = c;
    if (signed?.kind !== 'restart') throw new TypeError('the gateway let another body through');
    const now = this.#h.clock.now();
    const expectedBackAt = timeOf(signed, now);
    if (isHeldBy(t, 'update'))
      throw new XinuError('conflict', 'a new build is being put in place', { reason: 'update' });
    const cardId = hostState(t, 'restart')?.cardId;
    const card = cardId === undefined ? {} : { cardId };
    setHostState(t, 'restart', { ...card, expectedBackAt, phase: 'stopping', at: now }, now);
    this.#h.port('pauseSwitch').write(t, true, PAUSED_BY_RESTART, expectedBackAt);
    // From here on it is looked at, whatever becomes of the request.
    openOf(t).afterCommit.push(() => this.watch());
  }

  /** After the commit, and at each look that finds it unfinished. When it resolves the Mac may be restarted. */
  finish(): Promise<void> {
    this.#finishing ??= this.#finish().finally(() => (this.#finishing = null));
    return this.#finishing;
  }
  async #finish(): Promise<void> {
    const { store, clock } = this.#h;
    await this.#h.port('pauseSwitch').after();
    store.tx((t) => {
      const s = hostState(t, 'restart');
      if (s === null || s.phase === 'ready') return;
      if (!isHeldBy(t, 'restart')) return setHostState(t, 'restart', null, clock.now());
      const now = clock.now();
      t.append({ type: 'host.restarting', payload: { expectedBackAt: s.expectedBackAt } });
      const text = cardWords(s.expectedBackAt, now, ownerZone(t));
      const cardId = this.#put(t, s.cardId, text);
      setHostState(t, 'restart', { ...s, phase: 'ready', ...(cardId === null ? {} : { cardId }) }, now);
    });
  }

  /** The same card again while it is open, so that there is one and not two. */
  #put(t: Tx, cardId: string | undefined, text: string): string | null {
    const body = { code: HOST_RESTART, text, actions: ['ack' as const] };
    const open =
      cardId !== undefined &&
      t.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([cardId]) !== undefined;
    if (!open) return putNotice(t, body);
    t.updateCard(cardId, { body });
    return cardId;
  }

  view(r: Reader): HostRestartView {
    const s = isHeldBy(r, 'restart') ? hostState(r, 'restart') : null;
    return {
      state: s?.phase ?? 'none',
      ...(s === null ? {} : { expectedBackAt: s.expectedBackAt }),
      ...{ suggestedMinutes: SUGGESTED_MINUTES, mostMinutes: MOST_MINUTES, steps: [...RESTART_STEPS] },
    };
  }

  /** "Do not restart it", or nobody did. It lets go of this hold alone, and the card says what still holds. */
  cancel(t: Tx): void {
    const s = hostState(t, 'restart');
    const pause = this.#h.port('pauseSwitch');
    pause.write(t, false, PAUSED_BY_RESTART);
    if (s === null) return;
    this.#put(t, s.cardId, `The Mac was not restarted. ${pause.stillHeld(t) ?? 'Everything goes on.'}`);
    setHostState(t, 'restart', null, this.#h.clock.now());
  }

  /**
   * Looks again as long as a restart is prepared or a card is still to come. The time of the restart is stored, so nothing
   * hangs on one timer, on one process or on a look that went well.
   */
  watch(): void {
    this.#timer?.cancel();
    this.#timer = null;
    if (this.#isStopped || !this.#isOpen()) return;
    this.#timer = this.#h.clock.setTimer(LOOK_MS, () => void this.look());
  }
  #isOpen(): boolean {
    try {
      return this.#h.store.readTx(
        (r) => hostState(r, 'restart') !== null || hostState(r, 'returned')?.isTold === false,
      );
    } catch {
      return true;
    }
  }

  look(): Promise<void> {
    this.#looking ??= this.#look()
      .catch((e: unknown) => this.#h.log.error('host.restart', e))
      .finally(() => {
        this.#looking = null;
        this.watch();
      });
    return this.#looking;
  }
  async #look(): Promise<void> {
    if (this.#isStopped) return;
    const { store, clock } = this.#h;
    const s = store.readTx((r) => hostState(r, 'restart'));
    if (s !== null && clock.now() >= s.expectedBackAt + GIVES_UP_MS) {
      store.tx((t) => this.cancel(t));
      await this.#h.port('pauseSwitch').after();
    } else if (s?.phase === 'stopping') await this.finish();
    this.tell();
  }

  /** The parts that make up for what was missed have begun, or never will. */
  settled(): void {
    this.#isSettled = true;
    void this.look();
  }

  stop(): void {
    this.#isStopped = true;
    this.#timer?.cancel();
    this.#timer = null;
  }

  /**
   * At a start, before anything goes on. The first thing that every device hears is how long the Mac was away (rule 16).
   * `boot`: null while Xinu Host does not say when the Mac started.
   */
  begin(boot: number | null, lastUp: number | null): void {
    if (boot === null) return;
    const { store, clock } = this.#h;
    store.tx((t) => {
      const now = clock.now();
      const seen = hostState(t, 'seen');
      if (seen?.boot !== boot) setHostState(t, 'seen', { boot }, now);
      if (seen === null || !hasRestarted(seen.boot, boot, lastUp)) return;
      const prepared = hostState(t, 'restart');
      const from = Math.min(lastUp ?? boot, boot);
      const isPlanned = prepared !== null;
      if (prepared !== null) setHostState(t, 'restart', { ...prepared, isBack: true }, now);
      t.append({ type: 'host.returned', payload: { from, until: now, isPlanned } });
      const cardId = prepared?.cardId;
      setHostState(
        t,
        'returned',
        { from, until: now, boot, isPlanned, isTold: false, ...(cardId === undefined ? {} : { cardId }) },
        now,
      );
    });
  }

  /**
   * In the transaction in which the engine puts right what the last process left, so that no run is lost between. Only
   * once the Mac has restarted since that signature: a daemon that starts anew by itself changes nothing, whatever is
   * still to be told of an earlier return.
   */
  letGo(t: Tx): void {
    if (hostState(t, 'restart')?.isBack !== true) return;
    setHostState(t, 'restart', null, this.#h.clock.now());
    this.#h.port('pauseSwitch').write(t, false, PAUSED_BY_RESTART);
  }

  /**
   * One card says what was missed, once that is known: nothing holds the work back any more, and what was due has been made
   * up for or left out. It counts as told when there is a card, and there is none before the first talk.
   */
  tell(): void {
    const { store, clock } = this.#h;
    if (!this.#isSettled) return;
    store.tx((t) => {
      const back = hostState(t, 'returned');
      if (back === null || back.isTold || isPaused(t)) return;
      const now = clock.now();
      const since = back.since ?? now;
      const isKnown = this.#h.ready('scheduler');
      const missed = missedIn(t, back);
      const isOver = missed.atWork + missed.unread === 0;
      const waits = isKnown && !isOver && now < since + MADE_UP_MS;
      const cardId = waits
        ? null
        : this.#put(t, back.cardId, returnWords(back, missed, ownerZone(t), isKnown));
      if (cardId === null && back.since !== undefined) return;
      const { cardId: before, ...rest } = back;
      const card = cardId ?? before;
      setHostState(
        t,
        'returned',
        { ...rest, since, isTold: cardId !== null, ...(card === undefined ? {} : { cardId: card }) },
        now,
      );
    });
  }
}

function timeOf(signed: Extract<OwnerBody, { kind: 'restart' }>, now: number): number {
  const { expectedBackAt } = signed;
  if (expectedBackAt <= now || expectedBackAt > now + MOST_MINUTES * MINUTE + SLACK_MS)
    throw new XinuError('invalid_argument', `the time lies at most ${MOST_MINUTES} minutes ahead`);
  return expectedBackAt;
}
