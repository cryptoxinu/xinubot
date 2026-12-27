import type { HostRestartView, OwnerBody } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import { OF_AN_UPDATE, PAUSED_BY, type Reader, isPaused, meta } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { timeWords } from '../model-control/labels.ts';
import type { CallContext } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { type HostState, hostState, setHostState } from './state.ts';

const MINUTE = 60_000;
/** Whose word the pause is. */
export const PAUSED_BY_RESTART = 'restart';
export const HOST_RESTART = 'host_restart';
/** How far ahead the Mac is expected back where nothing was measured (L85, rule 13). */
export const SUGGESTED_MINUTES = 10;
export const MOST_MINUTES = 120;
/** The clocks of a phone and of this Mac may differ by so much. */
const SLACK_MS = MINUTE;
/** So long after the expected time a Mac that still runs will not be restarted any more, and all goes on. */
const GIVES_UP_MS = 30 * MINUTE;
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

export interface Missed {
  /** Automations that were due while the Mac was away, and what became of them. */
  left: number;
  late: number;
  /** Actions that were on their way and of which nobody knows the result yet. */
  unsure: number;
}

/** The one card after the Mac came back (rules 16 and 17). */
export function returnWords(
  r: Pick<HostState['returned'], 'from' | 'until' | 'boot' | 'isPlanned'>,
  { left, late, unsure }: Missed,
  zone: string,
): string {
  const first = r.isPlanned
    ? `The Mac was restarted and Xinu Bot goes on. It was away for ${lengthWords(r.until - r.from)}.`
    : `The Mac restarted by itself ${timeWords(r.boot, r.until, zone)}. Xinu Bot was away for ${lengthWords(r.until - r.from)}.`;
  const due = left + late;
  const missed =
    due === 0
      ? 'Nothing was due in that time.'
      : [
          `${count(due, 'automation was', 'automations were')} due in that time.`,
          ...(late === 0 ? [] : [`${late} ${late === 1 ? 'is' : 'are'} made up for now.`]),
          ...(left === 0 ? [] : [`${left} ${left === 1 ? 'was' : 'were'} left out, as you set it.`]),
        ].join(' ');
  const sent =
    unsure === 0
      ? 'Nothing was sent twice.'
      : `${count(unsure, 'action was', 'actions were')} on the way, and it is not known yet whether it took effect. Nothing is sent twice.`;
  return `${first} ${missed} ${sent}`;
}

/** What was missed, from the rows alone. */
export function missedIn(r: Reader, { from, until }: { from: number; until: number }): Missed {
  const n = (sql: string, ...a: number[]): number => Number(r.prepare(sql).get(a)?.['n'] ?? 0);
  const due = 'SELECT count(*) AS n FROM occurrences WHERE due_at > ? AND due_at <= ? AND state';
  return {
    left: n(`${due} IN ('skipped', 'coalesced', 'gated_out')`, from, until),
    late: n(`${due} NOT IN ('skipped', 'coalesced', 'gated_out')`, from, until),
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

  constructor(h: Host) {
    this.#h = h;
  }

  /** In the transaction that spends the signature. Nothing is stopped before it and nothing goes out after it. */
  accept(t: Tx, c: CallContext): void {
    const { signed } = c;
    if (signed?.kind !== 'restart') throw new TypeError('the gateway let another body through');
    const now = this.#h.clock.now();
    const expectedBackAt = timeOf(signed, now);
    if (isPaused(t) && OF_AN_UPDATE.has(meta(t, PAUSED_BY) ?? ''))
      throw new XinuError('conflict', 'a new build is being put in place', { reason: 'update' });
    const before = hostState(t, 'restart');
    setHostState(t, 'restart', { ...(before ?? {}), expectedBackAt, phase: 'stopping', at: now }, now);
    this.#h.port('pauseSwitch').write(t, true, PAUSED_BY_RESTART, expectedBackAt);
  }

  /** After the commit, and at a start that finds it unfinished. When it resolves the Mac may be restarted. */
  async finish(): Promise<void> {
    const { store, clock } = this.#h;
    await this.#h.port('pauseSwitch').after();
    store.tx((t) => {
      const s = hostState(t, 'restart');
      if (s === null || s.phase === 'ready') return;
      if (!isPaused(t)) return setHostState(t, 'restart', null, clock.now());
      const now = clock.now();
      t.append({ type: 'host.restarting', payload: { expectedBackAt: s.expectedBackAt } });
      const text = cardWords(s.expectedBackAt, now, ownerZone(t));
      const cardId = this.#put(t, s.cardId, text);
      setHostState(t, 'restart', { ...s, phase: 'ready', ...(cardId === null ? {} : { cardId }) }, now);
    });
    this.watch();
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
    const s = isPaused(r) ? hostState(r, 'restart') : null;
    return {
      state: s?.phase ?? 'none',
      ...(s === null ? {} : { expectedBackAt: s.expectedBackAt }),
      ...{ suggestedMinutes: SUGGESTED_MINUTES, mostMinutes: MOST_MINUTES, steps: [...RESTART_STEPS] },
    };
  }

  /** The owner let everything go on: the Mac is not restarted now. */
  resumed(): void {
    const { store, clock } = this.#h;
    if (store.readTx((r) => hostState(r, 'restart')) === null) return;
    store.tx((t) => {
      const s = hostState(t, 'restart');
      if (s === null || isPaused(t)) return;
      this.#put(t, s.cardId, 'The Mac was not restarted. Everything goes on.');
      setHostState(t, 'restart', null, clock.now());
    });
    this.stop();
  }

  /** When nobody restarts the Mac, nobody shall have to remember that all stands still. */
  watch(): void {
    this.stop();
    const s = this.#h.store.readTx((r) => hostState(r, 'restart'));
    if (s === null) return;
    const left = s.expectedBackAt + GIVES_UP_MS - this.#h.clock.now();
    this.#timer = this.#h.clock.setTimer(Math.max(0, left), () => {
      this.#giveUp().catch((e: unknown) => this.#h.log.error('host.restart', e));
    });
  }
  async #giveUp(): Promise<void> {
    const { store } = this.#h;
    const pause = this.#h.port('pauseSwitch');
    store.tx((t) => {
      if (isPaused(t) && meta(t, PAUSED_BY) === PAUSED_BY_RESTART) pause.write(t, false, PAUSED_BY_RESTART);
    });
    await pause.after();
    // A pause of the owner's own stays. The restart is over all the same.
    store.tx((t) => {
      if (isPaused(t)) setHostState(t, 'restart', null, this.#h.clock.now());
    });
  }

  stop(): void {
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

  /** In the transaction in which the engine puts right what the last process left, so that no run is lost between. */
  letGo(t: Tx): void {
    const back = hostState(t, 'returned');
    if (back === null || back.isTold || hostState(t, 'restart') === null) return;
    setHostState(t, 'restart', null, this.#h.clock.now());
    if (!isPaused(t) || meta(t, PAUSED_BY) !== PAUSED_BY_RESTART) return;
    try {
      this.#h.port('pauseSwitch').write(t, false, PAUSED_BY_RESTART);
    } catch (e) {
      // Something else holds everything back, such as a restore that nobody has read. Then the owner lets it go on.
      if (!(e instanceof XinuError)) throw e;
      this.#h.log.error('host.returned', e);
    }
  }

  /** One card says what was missed. */
  tell(): void {
    const { store, clock } = this.#h;
    store.tx((t) => {
      const back = hostState(t, 'returned');
      if (back === null || back.isTold) return;
      this.#put(t, back.cardId, returnWords(back, missedIn(t, back), ownerZone(t)));
      setHostState(t, 'returned', { ...back, isTold: true }, clock.now());
    });
  }
  /** Whether that card is still to come. */
  hasNews(): boolean {
    return this.#h.store.readTx((r) => hostState(r, 'returned'))?.isTold === false;
  }
}

function timeOf(signed: Extract<OwnerBody, { kind: 'restart' }>, now: number): number {
  const { expectedBackAt } = signed;
  if (expectedBackAt <= now || expectedBackAt > now + MOST_MINUTES * MINUTE + SLACK_MS)
    throw new XinuError('invalid_argument', `the time lies at most ${MOST_MINUTES} minutes ahead`);
  return expectedBackAt;
}
