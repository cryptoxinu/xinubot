import type { ErrorCode } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type {
  MacAdmission,
  MacCredential,
  MacKeeper,
  MacKept,
  MacMachine,
  MacProxy,
  MachineStatus,
  Stage,
} from './ports.ts';
import { type MacFacts, NO_HOME, precheck, sizeOn, standingChecks } from './precheck.ts';
import { MAKING_LEAST, VOLUME_LEAST, roomFor } from './room.ts';
import { mostMemory } from './size.ts';
import type { MacOp, MacPrecheck, MacSize } from './types.ts';

/** An attempt that is not ready by then has failed. */
export const READY_MS = 180_000;
/** After the last lease and the last viewer. */
export const IDLE_MS = 10 * 60_000;
/** The same for one that is always ready: then it stands still and stays (R-586, point 4). */
export const REST_MS = 2 * 60_000;
/** One that wakes and says nothing by then has ended. */
export const WAKE_MS = 10_000;
/** One that was ready and is not any more has so long to be ready again: its helper may just have been replaced. */
export const BACK_MS = 60_000;
/** How long a guest has to shut down by itself. */
export const SHUTDOWN_MS = 60_000;
/** What a Pause has (SEC-127). */
export const PAUSE_MS = 2000;
export const MOST_FAILURES = 3;
/** How often it is looked at while something is about to change, and while the guest is awake. */
const SOON_MS = 1000;
const AWAKE_MS = 10_000;
/** So many looks without an answer, and the link to the guest's program counts as lost. */
const LOST_AFTER = 3;

export interface MacParts {
  clock: Clock;
  log: Logger;
  admission: MacAdmission;
  proxy: MacProxy;
  machine: MacMachine;
  kept: MacKept;
  isPaused(): boolean;
  /** The owner's signature still says that this space has a Mac of its own. */
  isEnabled?: (space: string) => boolean;
  /** False: for more than a day nobody could say by which address the internet sees this home (R-604). */
  mayGoOut?: () => Promise<boolean>;
  /** Null, or a keeper without a size: the guest runs in spare hours. */
  keeper?: () => MacKeeper;
  /** Only the latest reply, from any caller. Null means this host cannot run a guest. */
  onFacts?: (facts: MacFacts | null, changed: boolean) => void;
  /** Its state may be another one now. Told behind the change and never in the middle of it. */
  onState?: () => void;
  /** The third attempt in a row has failed: one card names the button "Set Back" at the Mac. */
  onBroken(): void;
  /** The guest in which work goes on that outlives a daemon (L60c). Null, or not given: there is none. */
  goesOn?: () => { attempt: number; space: string } | null;
  /** Persist Shut Down before talking to the guest, including when the guest is already gone. */
  onShutdown?(): void;
  onDemand?(runId?: string): void;
  control?(): 'owner' | 'returning' | null;
}

export interface Refusal {
  ok: false;
  code: ErrorCode;
  why: string;
}
export type StartAnswer = { ok: true; attempt: number } | Refusal;
export type MacState = 'not_configured' | 'off' | 'starting' | 'awake' | 'resting' | 'stopping' | 'failed';

interface Reservation {
  isKept: boolean;
  giveBack: () => void;
}

interface Attempt {
  id: number;
  space: string;
  /** `airing`: awake without a way out, for the housekeeping of macOS. For everybody else that is a rest. */
  state: 'making' | 'starting' | 'awake' | 'resting' | 'airing' | 'stopping';
  memoryMb: number;
  /** The copy `before_run` was taken right before it began. */
  hasCopy: boolean;
  /** Its process was there. Before that, "there is none" may only mean "not yet". */
  isSeen: boolean;
  credential: MacCredential | null;
  place: Reservation | null;
  /** What happens as soon as no act is in flight. */
  leaves: 'rest' | 'end' | null;
  /** It was ready once, so a Pause need not end it. */
  hasBeenReady: boolean;
  /** It is ended because it was late or lost, and nobody had asked for that. */
  isFault: boolean;
  /** The order to stand still that is under way. */
  halt: Promise<void>;
  /** Looks without an answer, in a row. */
  silent: number;
  /** What it waits for: ready, idle or the end. */
  limit: { cancel(): void } | null;
  look: { cancel(): void } | null;
}

const refuse = (code: ErrorCode, why: string): Refusal => ({ ok: false, code, why });
const HOMELESS: Refusal = refuse('tool_failed', `${NO_HOME[0]}; it needs ${NO_HOME[1]}`);
const SHORT: Refusal = refuse('host_busy', 'the memory of this Mac is short');
/** Whose installation it is belongs to nobody but them. */
const IN_USE = 'another installation on this computer needs the room';
const NOT_SIGNED: Refusal = refuse('policy_blocked', 'switched off; it needs your signature');
const GOING: Refusal = refuse('host_busy', 'it is shutting down; try again in a minute');
const firstFault = (table: MacPrecheck): Refusal => {
  const fault = table.checks.find((c) => !c.ok);
  return refuse(
    fault?.code ?? 'tool_failed',
    `${fault?.have ?? 'unknown'}; it needs ${fault?.need ?? 'more'}`,
  );
};
/** This Xinu Host has no program that runs a guest. */
const isNotHere = (e: unknown): boolean => e instanceof XinuError && e.code === 'unsupported';
/** After these a request may have been carried out all the same. */
const isUnknown = (e: unknown): boolean =>
  e instanceof XinuError && (e.code === 'outcome_unknown' || e.code === 'timeout');

/**
 * The life of the one guest (L60, rules 9 to 16). There is at most one attempt at a time, and two that ask get the same one.
 * Nothing here ever turns to another machine: who asked for the bot's Mac gets it or the reason why not.
 */
export class MacLife {
  #copyNext = false;
  /** A start during the shutdown for a copy joins the replacement, never the retiring guest. */
  #copyShutdown: PromiseWithResolvers<void> | null = null;
  #shutdowns = 0;
  get shutdowns(): number {
    return this.#shutdowns;
  }
  get control(): 'owner' | 'returning' | null {
    return this.#p.control?.() ?? null;
  }
  wanted(runId?: string): void {
    this.#p.onDemand?.(runId);
  }
  readonly #p: MacParts;
  #now: Attempt | null = null;
  #asking: { space: string; answer: Promise<StartAnswer> } | null = null;
  /** What happened before this daemon started is known. */
  #isKnown = false;
  #lastId = 0;
  #holds = 0;
  #acts = 0;
  /** Why everything that was being prepared has to end. It grows with each Pause, Stop and `leave`. */
  #cuts = 0;
  #cutBy: Refusal = GOING;
  #facts: MacFacts | null = null;
  #lastLook = 0;
  #acceptedLook = 0;
  #pendingChange: number | null = null;
  #isClosed = false;
  /** The place among the large parts that stays taken between two guests that are always ready. */
  #place: { memoryMb: number; giveBack: () => void } | null = null;
  #lastFault: string | null = null;
  #isTelling = false;

  constructor(p: MacParts) {
    this.#p = p;
  }

  get state(): MacState {
    const now = this.#now;
    if (now?.state === 'making') return 'not_configured';
    if (now !== null) return now.state === 'airing' ? 'resting' : now.state;
    if (this.#facts === null || this.#facts.guestSpace === null) return 'not_configured';
    return this.#p.kept.failures >= MOST_FAILURES ? 'failed' : 'off';
  }

  /** What was seen last. Null: nobody has said yet. */
  get facts(): MacFacts | null {
    return this.#facts;
  }

  /** Why the last attempt came to nothing. Null: it was ready, or somebody wanted its end. */
  get lastFault(): string | null {
    return this.#lastFault;
  }

  /** The attempt that is there, with its size. */
  get attempt(): {
    id: number;
    memoryMb: number;
    isIdle: boolean;
    isGoing: boolean;
    hasCopy: boolean;
  } | null {
    const now = this.#now;
    if (now === null) return null;
    return {
      hasCopy: now.hasCopy,
      ...{ id: now.id, memoryMb: now.memoryMb, isIdle: this.#holds === 0 && this.#acts === 0 },
      isGoing: now.state === 'stopping' || now.state === 'making',
    };
  }

  /** Whether somebody has said what an earlier daemon has left behind. */
  get isKnown(): boolean {
    return this.#isKnown;
  }

  /** The daemon ends: nothing is looked at any more. Xinu Host ends the guest when the channel closes. */
  close(): void {
    this.#isClosed = true;
    this.#pendingChange = null;
    this.#cut(refuse('conflict', 'Xinu Bot is ending'));
    this.#now?.limit?.cancel();
    this.#now?.look?.cancel();
    if (this.#now !== null) this.#revoke(this.#now);
  }

  /** Looks anew, as after the page at the Mac has made, set back or deleted a guest. */
  async look(space: string, changed = false): Promise<MacFacts> {
    const request = ++this.#lastLook;
    if (changed && !this.#isClosed) this.#pendingChange = request;
    let facts: MacFacts;
    try {
      facts = await this.#p.machine.facts(space);
    } catch (error) {
      if (isNotHere(error)) this.#accept(request, null);
      throw error;
    }
    this.#accept(request, facts);
    return facts;
  }

  #accept(request: number, facts: MacFacts | null): void {
    // A timeout tells us nothing. Only a newer answer can supersede this one.
    if (this.#isClosed || request <= this.#acceptedLook) return;
    this.#acceptedLook = request;
    this.#facts = facts;
    // A poll begun after a change can confirm it first. Consume it before readiness can ask again.
    const changed = this.#pendingChange !== null && this.#pendingChange <= request;
    if (changed) this.#pendingChange = null;
    this.#p.onFacts?.(facts, changed);
    this.#tellState();
  }

  #tellState(): void {
    if (this.#isTelling || this.#isClosed) return;
    this.#isTelling = true;
    queueMicrotask(() => {
      this.#isTelling = false;
      if (!this.#isClosed) this.#p.onState?.();
    });
  }

  /**
   * At the start of the daemon: a guest that an earlier one left running is shut down. It has no way out any more. One in
   * which work goes on is taken over instead.
   */
  async begin(): Promise<void> {
    if (this.#isClosed || this.#isKnown) return;
    const found = await this.#p.machine.status();
    if (this.#isClosed || this.#isKnown) return;
    const kept = this.#p.goesOn?.() ?? null;
    const isKept =
      kept !== null &&
      kept.attempt === found.attempt &&
      !isGone(found) &&
      !this.#p.isPaused() &&
      this.#isEnabled(kept.space);
    if (isKept) return this.#adopt(kept);
    this.#isKnown = true;
    if (isGone(found) || found.attempt === null) return;
    this.#lastId = found.attempt;
    const left = this.#open(found.attempt, '', 'stopping', 0);
    left.isSeen = true;
    await this.#shutDown(left, false);
  }

  /**
   * The next start wakes it with a way out of its own, as from a rest. It takes its place among the large parts again. When
   * there is none it stays all the same: the memory is in use already, and the work in it is worth more than the place.
   */
  async #adopt({ attempt, space }: { attempt: number; space: string }): Promise<void> {
    const facts = await this.look(space);
    if (this.#isClosed || this.#isKnown) return;
    const size = this.#sizeOn('start', facts);
    const place = await this.#take('start', facts);
    if (this.#isClosed || this.#isKnown) {
      if (place.ok) place.giveBack();
      return;
    }
    this.#isKnown = true;
    this.#lastId = attempt;
    const taken = this.#open(attempt, space, 'resting', size?.memoryMb ?? 0);
    Object.assign(taken, { isSeen: true, hasBeenReady: true });
    if (place.ok) taken.place = { isKept: place.isKept, giveBack: once(place.giveBack) };
    this.#p.log.info('desk.adopted', { attempt, hasPlace: place.ok });
  }

  /** `wantedMb`: for making one, the size to keep ready that was chosen with it. */
  async precheck(space: string, op: MacOp, wantedMb: number | null = null): Promise<MacPrecheck> {
    const facts = await this.look(space);
    const standing = standingChecks(op, facts, wantedMb);
    if (!standing.ok) return standing;
    // One that is held is not given up for a look.
    const place =
      this.#place === null ? await this.#take(op, facts) : { ok: true as const, giveBack: () => undefined };
    if (place.ok) place.giveBack();
    const grants = {
      room: place.ok ? { ok: true as const } : place,
      link: this.#p.proxy.isUp,
      home: op === 'create' || (await this.#mayGoOut(space)),
    };
    return precheck(op, facts, grants, wantedMb);
  }

  /**
   * For a lease of a run and for the owner's tap. It answers at once; `state` says how far it is. `copyFirst`: code of
   * strangers is about to run, so one that is off is copied before it begins (L60, rule 52).
   */
  start(
    space: string,
    copyFirst = false,
    waiting?: { signal?: AbortSignal; progress?(line: string): void },
  ): Promise<StartAnswer> {
    if (this.#copyShutdown !== null) {
      const { promise } = this.#copyShutdown;
      const cut = this.#cuts;
      waiting?.progress?.("Waiting for the copy of the bot's Mac");
      return promise.then(() => {
        if (this.#cuts !== cut) return this.#cutBy;
        if (waiting?.signal?.aborted) return refuse('superseded', 'the request ended');
        return this.start(space, copyFirst, waiting);
      });
    }
    const now = this.#now;
    if (now !== null && !isStill(now)) {
      if (now.leaves !== null || (now.state !== 'starting' && now.state !== 'awake'))
        return Promise.resolve(GOING);
      return Promise.resolve(
        now.space === space
          ? { ok: true, attempt: now.id }
          : refuse('policy_blocked', 'this Mac was made for another space'),
      );
    }
    if (this.#asking !== null) {
      const { space: other, answer } = this.#asking;
      if (other === space && now === null && copyFirst) this.#copyNext = true;
      return other === space ? answer : answer.then(() => this.start(space, copyFirst));
    }
    const answer = (now === null ? this.#ask(space, copyFirst) : this.#wake(now, space)).finally(
      () => (this.#asking = null),
    );
    this.#asking = { space, answer };
    return answer;
  }

  /**
   * Before the page at the Mac makes a guest: making one runs a machine too, so it takes a place like a start. The place is
   * given back when that machine has ended. `wantedMb`: the size to keep ready that was chosen there. Only what the owner
   * has signed for exactly this space and size gets a place.
   */
  reserveForMaking(space: string, wantedMb: number | null): Promise<StartAnswer> {
    if (this.#now !== null || this.#asking !== null) return Promise.resolve(GOING);
    const answer = this.#prepare({ space, op: 'create', wantedMb }, (size, place) => {
      const made = this.#open(this.#newId(), space, 'making', size.memoryMb);
      made.place = place;
      // Until then nobody can tell a machine that has ended from one that has not begun.
      // A place that nobody took is called off there too, so that no making begins in it later.
      this.#wait(made, READY_MS, () => {
        if (!made.isSeen) void this.#shutDown(made, false);
      });
      return Promise.resolve({ ok: true as const, attempt: made.id });
    }).finally(() => (this.#asking = null));
    this.#asking = { space, answer };
    return answer;
  }

  async stop(o: { force?: boolean; owner?: boolean } = {}): Promise<void> {
    if (o.owner) {
      this.#p.onShutdown?.();
      this.#shutdowns++;
      // Late facts may still update discovery, but an earlier reset cannot wake the guest now.
      this.#pendingChange = null;
    }
    this.#copyNext = false;
    this.#cut(refuse('superseded', 'it was stopped'));
    if (this.#now !== null) await this.#shutDown(this.#now, o.force ?? false);
  }

  /**
   * At the commit of the owner's Pause. It waits for no lease and no act: the way out is closed here and now, and the guest
   * stands still within 2 seconds, or it is ended by force (SEC-127). One that is always ready stays like that.
   */
  async pause(): Promise<void> {
    this.#cut(refuse('paused', 'everything is paused'));
    const now = this.#now;
    if (now === null) return;
    if (this.#keeper !== null && now.hasBeenReady && now.state !== 'stopping') return this.#halt(now);
    this.#revoke(now);
    now.state = 'stopping';
    this.#forceLater(now);
    this.#lookLater(now);
    try {
      await withDeadline(this.#p.clock, PAUSE_MS, this.#p.machine.pause(now.id), () => {
        return new XinuError('timeout', "the bot's Mac did not stand still in time");
      });
      now.isSeen = true;
    } catch (error) {
      this.#p.log.error('desk.pause', error);
      await this.#send(now, true);
    }
  }

  /**
   * Others need the memory or the disk of this host: it goes at once, or after the act in flight. `rest`: it stands still
   * and stays, so that it takes no more.
   */
  async leave(why: string, how: 'rest' | 'end' = 'end'): Promise<void> {
    this.#cut(refuse('host_busy', why));
    const now = this.#now;
    if (now === null || now.state === 'stopping' || now.leaves === 'end') return;
    if (how === 'rest' && now.state !== 'awake' && now.state !== 'airing') return;
    this.#p.log.info('desk.leaves', { why, how, isAtWork: this.#acts > 0 });
    now.leaves = how;
    if (this.#acts === 0) await this.#go(now);
  }

  /** It stands still and stays: no way out and no processor time. Not while somebody needs it. */
  async rest(): Promise<void> {
    const now = this.#now;
    if (
      now !== null &&
      this.#holds === 0 &&
      this.#acts === 0 &&
      (now.state === 'awake' || now.state === 'airing')
    )
      await this.#halt(now);
  }

  /** It is awake for a while without a way out, so that macOS inside does its housekeeping. */
  async air(): Promise<boolean> {
    const now = this.#now;
    if (now?.state !== 'resting' || this.#asking !== null || this.#p.isPaused()) return false;
    now.state = 'airing';
    try {
      await now.halt;
      if (this.#now === now && isAiring(now)) await this.#p.machine.wake(now.id, null);
      return true;
    } catch (error) {
      this.#p.log.error('desk.air', error);
      if (this.#now === now && isAiring(now)) await this.#halt(now);
      return false;
    }
  }

  /** It is shut down in order, and whoever keeps it ready starts it again. */
  async restart(copyFirst = false): Promise<void> {
    // Always Ready can be the first caller of start after this guest ends.
    if (copyFirst && this.#copyShutdown !== null) return this.#copyShutdown.promise;
    this.#cut(GOING);
    if (copyFirst) {
      this.#copyNext = true;
      if (this.#now !== null) this.#copyShutdown = Promise.withResolvers<void>();
    }
    if (this.#now !== null) await this.#shutDown(this.#now, false);
  }

  /** The owner has another wish, or memory was short for long: the place that is held is given back. */
  letGo(): void {
    this.#place?.giveBack();
    this.#place = null;
  }

  /** Whoever keeps it ready gives up until the owner has set it back. */
  giveUp(): void {
    this.#p.kept.failures = MOST_FAILURES;
    this.#p.onBroken();
    this.#tellState();
  }

  /** A lease or a viewer. The guest does not rest while there is one. */
  hold(): () => void {
    this.#holds++;
    if (this.#now?.state === 'awake') this.#idle(this.#now);
    return once(() => {
      this.#holds--;
      if (this.#now?.state === 'awake') this.#idle(this.#now);
    });
  }

  /** Before one act in the guest. Null: it is not there, or about to go. It counts as use, so its time runs from the end. */
  act(): (() => void) | null {
    const now = this.#now;
    if (now === null || now.state !== 'awake' || now.leaves !== null) return null;
    this.#acts++;
    this.#idle(now);
    return once(() => {
      this.#acts--;
      // By now it may be another attempt. While an act was under way its time did not run either.
      const is = this.#now;
      if (this.#acts > 0 || is === null) return;
      if (is.leaves !== null) void this.#go(is);
      else if (is.state === 'awake') this.#idle(is);
    });
  }

  /** The owner has set the guest back at the Mac. */
  repaired(): void {
    this.#p.kept.failures = 0;
    this.#tellState();
  }

  #isEnabled(space: string): boolean {
    return this.#p.isEnabled?.(space) ?? true;
  }

  async #mayGoOut(space: string): Promise<boolean> {
    // A later poll can confirm deletion while a start is waiting for its own facts or a reservation.
    if (this.#isClosed || this.#facts?.guestSpace !== space) return false;
    const allowed = await (this.#p.mayGoOut?.() ?? true);
    return allowed && !this.#isClosed && this.#facts?.guestSpace === space;
  }

  get #keeper(): MacKeeper | null {
    const keeper = this.#p.keeper?.() ?? null;
    return keeper === null || keeper.memoryMb === null ? null : keeper;
  }

  #go(of: Attempt): Promise<void> {
    const { leaves } = of;
    of.leaves = null;
    return leaves === 'rest' ? this.#halt(of) : this.#shutDown(of, false);
  }

  /** The way out is closed here and now, and one whose standstill nobody confirms in time is ended by force. */
  #halt(of: Attempt): Promise<void> {
    this.#revoke(of);
    of.leaves = null;
    of.limit?.cancel();
    of.limit = null;
    if (of.state === 'resting') return of.halt;
    of.state = 'resting';
    of.halt = (async () => {
      try {
        await withDeadline(this.#p.clock, PAUSE_MS, this.#p.machine.rest(of.id), () => {
          return new XinuError('timeout', "the bot's Mac did not stand still in time");
        });
      } catch (error) {
        this.#p.log.error('desk.rest', error);
        if (this.#now === of) await this.#fault(of, 'it did not stand still when it should');
      }
    })();
    return of.halt;
  }

  /** From its rest: processors, clock, and then the way out with a credential of its own (R-586, point 5). */
  async #wake(of: Attempt, space: string): Promise<StartAnswer> {
    const { proxy, machine, log } = this.#p;
    if (space !== of.space) return refuse('policy_blocked', 'this Mac was made for another space');
    if (this.#p.isPaused()) return refuse('paused', 'everything is paused');
    if (this.#keeper?.isShort === true) return SHORT;
    if (!this.#isEnabled(space)) {
      void this.#shutDown(of, false);
      return NOT_SIGNED;
    }
    const from = this.#cuts;
    const isCut = (): boolean => this.#cuts !== from || this.#now !== of || !isStill(of);
    await of.halt;
    const mayGoOut = await this.#mayGoOut(space);
    if (isCut()) return this.#cuts === from ? GOING : this.#cutBy;
    if (!mayGoOut) return HOMELESS;
    let credential: MacCredential;
    try {
      credential = await proxy.issue(space);
    } catch (error) {
      log.error('desk.proxy', error);
      return refuse('tool_failed', 'the way to the web is not open');
    }
    if (isCut()) {
      proxy.revoke(credential.id);
      return this.#cuts === from ? GOING : this.#cutBy;
    }
    of.credential = credential;
    of.state = 'starting';
    this.#wait(of, WAKE_MS, () => void this.#tooLate(of));
    this.#lookLater(of);
    try {
      await machine.wake(of.id, credential);
    } catch (error) {
      log.error('desk.wake', error);
      // Whether it woke all the same is seen at the next looks.
      if (!isUnknown(error)) {
        if (this.#now === of) await this.#fault(of, 'it did not wake');
        return refuse('tool_failed', 'it did not wake');
      }
    }
    return this.#cuts === from ? { ok: true, attempt: of.id } : this.#cutBy;
  }

  #ask(space: string, copyFirst: boolean): Promise<StartAnswer> {
    if (this.#p.kept.failures >= MOST_FAILURES)
      return Promise.resolve(
        refuse('tool_failed', 'it did not start three times; set it back in Xinu Host at the Mac'),
      );
    return this.#prepare({ space, op: 'start', wantedMb: null }, (size, place, cut) =>
      this.#launch({ space, copyFirst }, size, place, cut),
    );
  }

  /** What making and starting have in common: look, take a place, and see whether anything came in between. */
  async #prepare(
    { space, op, wantedMb }: { space: string; op: MacOp; wantedMb: number | null },
    go: (size: MacSize, place: Reservation, cut: () => boolean) => Promise<StartAnswer>,
  ): Promise<StartAnswer> {
    const from = this.#cuts;
    const cut = (): boolean => this.#cuts !== from;
    if (this.#p.isPaused()) return refuse('paused', 'everything is paused');
    let facts: MacFacts;
    try {
      await this.begin();
      facts = await this.look(space);
    } catch (error) {
      if (isNotHere(error)) return refuse('unsupported', 'this Xinu Host cannot run a Mac for a bot');
      this.#p.log.error('desk.look', error);
      return refuse('tool_failed', 'Xinu Host gave no answer');
    }
    if (this.#now !== null) return GOING;
    const standing = standingChecks(op, facts, wantedMb);
    if (!standing.ok) return firstFault(standing);
    // A guest that nobody can start is not made either, and nothing is asked for in vain.
    if (!this.#p.proxy.isUp) return refuse('tool_failed', 'there is no way to the web for it');
    if (op === 'start' && !(await this.#mayGoOut(space))) return HOMELESS;
    const size = this.#sizeOn(op, facts);
    if (size === null) return refuse('unsupported', 'this Mac is too small');
    const place = await this.#take(op, facts);
    if (!place.ok) return place;
    if (cut()) {
      place.giveBack();
      return this.#cutBy;
    }
    return go(size, { isKept: place.isKept, giveBack: once(place.giveBack) }, cut);
  }

  async #launch(
    { space, copyFirst }: { space: string; copyFirst: boolean },
    size: MacSize,
    place: Reservation,
    cut: () => boolean,
  ): Promise<StartAnswer> {
    const { proxy, machine, log } = this.#p;
    let credential: MacCredential;
    try {
      credential = await proxy.issue(space);
    } catch (error) {
      log.error('desk.proxy', error);
      place.giveBack();
      return refuse('tool_failed', 'the way to the web is not open');
    }
    if (cut()) {
      proxy.revoke(credential.id);
      place.giveBack();
      return this.#cutBy;
    }
    const made = this.#open(this.#newId(), space, 'starting', size.memoryMb);
    copyFirst = copyFirst || this.#copyNext;
    this.#copyNext = false;
    made.credential = credential;
    made.place = place;
    made.hasCopy = copyFirst;
    this.#wait(made, READY_MS, () => void this.#tooLate(made));
    try {
      await machine.start({ space, attempt: made.id, size, proxy: credential, copyFirst });
      made.isSeen = true;
    } catch (error) {
      log.error('desk.start', error);
      // It may have started all the same. It is looked for, and no second one is started beside it.
      if (!isUnknown(error)) {
        if (this.#now === made) this.#over(made);
        this.#lastFault = 'its program did not start';
        return refuse('tool_failed', this.#lastFault);
      }
    }
    return cut() ? this.#cutBy : { ok: true, attempt: made.id };
  }

  async #take(op: MacOp, facts: MacFacts): Promise<({ ok: true } & Reservation) | Refusal> {
    if (facts.hostInUse) {
      // A place that is held would keep the room from those who are at work.
      this.letGo();
      return refuse('host_busy', IN_USE);
    }
    const size = this.#sizeOn(op, facts);
    const room = size === null ? null : roomFor(op, facts.disk, size);
    if (size === null || room?.kind !== 'fits')
      return refuse('disk_low', 'its copies hold too much of the disk');
    const { volume } = facts.disk;
    const need = {
      ...{ memoryBytes: mostMemory(size), diskBytes: room.growth },
      ...{ keptBytes: room.kept, besideBytes: room.beside },
      isKept: op === 'start' && this.#keeper !== null,
      ...(volume === null ? {} : { volumeFreeBytes: volume.free }),
    };
    const held = this.#place;
    if (need.isKept && held?.memoryMb === size.memoryMb) {
      if (this.#keeper?.isShort === true) return SHORT;
      const checked = await this.#p.admission.recheck(need);
      if (!checked.ok) return checked;
      if (this.#place !== held) return GOING;
      this.#place = null;
      return { ok: true, isKept: true, giveBack: held.giveBack };
    }
    this.letGo();
    const place = await this.#p.admission.take(need);
    return place.ok
      ? { ok: true, isKept: need.isKept, giveBack: () => place.giveBack() }
      : refuse(place.code, place.why);
  }

  /** Making one takes the smallest, whatever the owner chose for later. */
  #sizeOn(op: MacOp, facts: MacFacts): MacSize | null {
    return sizeOn(facts, op === 'start' ? (this.#keeper?.memoryMb ?? undefined) : undefined);
  }

  /** Never one that was there before, also after the clock was set back. */
  #newId(): number {
    this.#lastId = Math.max(this.#p.clock.now(), this.#lastId + 1);
    return this.#lastId;
  }

  #open(id: number, space: string, state: Attempt['state'], memoryMb: number): Attempt {
    const tell = (): void => this.#tellState();
    let is = state;
    const made: Attempt = {
      ...{ id, space, memoryMb, isSeen: false, hasCopy: false, credential: null, place: null },
      get state() {
        return is;
      },
      set state(to) {
        is = to;
        tell();
      },
      ...{
        leaves: null,
        hasBeenReady: false,
        isFault: false,
        halt: Promise.resolve(),
        silent: 0,
        limit: null,
        look: null,
      },
    };
    this.#now = made;
    tell();
    this.#lookLater(made);
    return made;
  }

  #lookLater(of: Attempt): void {
    const ms = of.state === 'awake' || isStill(of) ? AWAKE_MS : SOON_MS;
    of.look?.cancel();
    if (this.#isClosed) return;
    of.look = this.#p.clock.setTimer(ms, () => void this.#lookAt(of));
  }

  async #lookAt(of: Attempt): Promise<void> {
    try {
      const said = await this.#p.machine.status();
      if (this.#isClosed || this.#now !== of) return;
      of.silent = 0;
      this.#heard(of, said);
    } catch (error) {
      if (this.#isClosed || this.#now !== of) return;
      this.#p.log.error('desk.status', error);
      if (++of.silent === LOST_AFTER) void this.#lost(of);
    }
    if (this.#now === of) this.#lookLater(of);
  }

  #heard(of: Attempt, said: MachineStatus): void {
    // What comes for an older attempt changes nothing.
    if (said.attempt !== null && said.attempt !== of.id) return;
    if (said.attempt === of.id) of.isSeen = true;
    if (isGone(said)) {
      if (of.isSeen) this.#over(of);
      return;
    }
    if (said.stage === 'ready' && said.isResting !== true && of.state === 'starting') {
      of.state = 'awake';
      of.hasBeenReady = true;
      this.#p.kept.failures = 0;
      this.#lastFault = null;
      this.#idle(of);
      // It could not stand still while it was starting.
      if (this.#keeper?.isShort === true) void this.leave(SHORT.why, 'rest');
    } else if (said.stage !== 'ready' && said.isResting !== true && of.state === 'awake') {
      this.#p.log.info('desk.not_ready_any_more', { attempt: of.id, stage: said.stage });
      of.state = 'starting';
      this.#wait(of, BACK_MS, () => void this.#fault(of, 'its helper did not come back'));
    }
    this.#keeper?.heard(said);
    if (of.state !== 'stopping' && !this.#isEnabled(of.space)) return void this.leave(NOT_SIGNED.why);
    // A write that fails harms the disk of the guest, so it goes while there is still something left.
    const least = of.state === 'making' ? MAKING_LEAST : VOLUME_LEAST;
    if (said.volumeFree !== undefined && said.volumeFree < least)
      void this.leave('the volume of its disk is nearly full');
    // One that is being made goes on to its end: it took its place while nobody else was at work, and would begin anew.
    else if (said.hostInUse === true && of.state !== 'making') void this.leave(IN_USE);
  }

  /** Nobody answers for it, so it gets no way out any more. Its place stays taken until somebody says that it is gone. */
  async #lost(of: Attempt): Promise<void> {
    await this.#fault(of, 'Xinu Host gave no answer about it');
  }

  /** It is ended by force, and nobody had asked for that. */
  async #fault(of: Attempt, why: string): Promise<void> {
    this.#lastFault = why;
    this.#revoke(of);
    of.isFault = true;
    await this.#shutDown(of, true);
  }

  async #tooLate(of: Attempt): Promise<void> {
    this.#p.log.info('desk.not_ready', { attempt: of.id });
    this.#failed();
    await this.#fault(of, 'its desktop did not come up in time');
  }

  /** Who keeps it always ready counts by the hour instead. */
  #failed(): void {
    if (this.#keeper !== null) return;
    if (++this.#p.kept.failures === MOST_FAILURES) this.#p.onBroken();
  }

  async #shutDown(of: Attempt, force: boolean): Promise<void> {
    if (of.state === 'stopping' && !force && of.limit !== null) return;
    of.state = 'stopping';
    this.#forceLater(of);
    this.#lookLater(of);
    await this.#send(of, force);
  }

  /** Again and again, until it is gone. */
  #forceLater(of: Attempt): void {
    this.#wait(of, SHUTDOWN_MS, () => {
      this.#forceLater(of);
      void this.#send(of, true);
    });
  }

  async #send(of: Attempt, force: boolean): Promise<void> {
    try {
      await this.#p.machine.stop(of.id, force);
      // Whoever answers this knows of the start too. "There is none" means gone from now on.
      of.isSeen = true;
    } catch (error) {
      this.#p.log.error('desk.stop', error);
    }
  }

  /** Nobody needs it any more: in spare hours it shuts down after ten minutes. */
  #idle(of: Attempt): void {
    of.limit?.cancel();
    of.limit = null;
    if (this.#holds > 0 || this.#acts > 0) return;
    if (this.#keeper === null) this.#wait(of, IDLE_MS, () => void this.#shutDown(of, false));
    else this.#wait(of, REST_MS, () => this.#keeper?.idle());
  }
  /** The owner has chosen the other way to run it. */
  modeChanged(): void {
    const now = this.#now;
    if (now?.state === 'awake') this.#idle(now);
    if (this.#keeper !== null) return;
    this.letGo();
    if (now !== null && isStill(now)) void this.#shutDown(now, false);
  }

  #wait(of: Attempt, ms: number, then: () => void): void {
    of.limit?.cancel();
    if (this.#isClosed) return;
    of.limit = this.#p.clock.setTimer(ms, () => {
      if (this.#now === of) then();
    });
  }

  #revoke(of: Attempt): void {
    if (of.credential !== null) this.#p.proxy.revoke(of.credential.id);
    of.credential = null;
  }

  /** Its process has ended, whoever ended it. */
  #over(of: Attempt): void {
    const { state } = of;
    this.#now = null;
    this.#releaseStarts();
    this.#tellState();
    of.limit?.cancel();
    of.look?.cancel();
    this.#revoke(of);
    const keeper = this.#keeper;
    // A spare-hours place cannot be rechecked, even when the new wish is the same size.
    if (of.place?.isKept && keeper?.memoryMb === of.memoryMb && !this.#isClosed)
      this.#place = { memoryMb: of.memoryMb, giveBack: of.place.giveBack };
    else of.place?.giveBack();
    if (state !== 'stopping' && state !== 'making')
      this.#lastFault = of.hasBeenReady ? 'it ended by itself' : 'it ended while it was starting';
    if (state === 'starting' && !of.hasBeenReady) this.#failed();
    this.#p.log.info('desk.ended', { attempt: of.id, state });
    keeper?.ended(of.isFault || state !== 'stopping');
  }

  #releaseStarts(): void {
    this.#copyShutdown?.resolve();
    this.#copyShutdown = null;
  }

  #cut(why: Refusal): void {
    this.#releaseStarts();
    this.#cuts++;
    this.#cutBy = why;
  }
}

const isAiring = (of: Attempt): boolean => of.state === 'airing';
/** Only somebody who needs it wakes it. */
const isStill = (of: Attempt): boolean => of.state === 'resting' || of.state === 'airing';
const GONE: ReadonlySet<Stage> = new Set<Stage>(['off', 'failed']);
const isGone = (s: MachineStatus): boolean => s.attempt === null || GONE.has(s.stage);

/** What is given back is given back once. */
function once(then: () => void): () => void {
  let isDone = false;
  return () => {
    if (isDone) return;
    isDone = true;
    then();
  };
}
