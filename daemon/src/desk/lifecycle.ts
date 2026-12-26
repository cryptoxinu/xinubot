import type { ErrorCode } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type {
  MacAdmission,
  MacCredential,
  MacKept,
  MacMachine,
  MacProxy,
  MachineStatus,
  Stage,
} from './ports.ts';
import { type MacFacts, precheck, standingChecks } from './precheck.ts';
import { VOLUME_LEAST, roomFor } from './room.ts';
import { MOST_MEMORY_BYTES, sizeFor } from './size.ts';
import type { MacOp, MacPrecheck, MacSize } from './types.ts';

/** An attempt that is not ready by then has failed. */
export const READY_MS = 180_000;
/** After the last lease and the last viewer. */
export const IDLE_MS = 10 * 60_000;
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
  /** The third attempt in a row has failed: one card names the page "Reset" at the Mac. */
  onBroken(): void;
}

export interface Refusal {
  ok: false;
  code: ErrorCode;
  why: string;
}
export type StartAnswer = { ok: true; attempt: number } | Refusal;
export type MacState = 'not_configured' | 'off' | 'starting' | 'awake' | 'stopping' | 'failed';

interface Attempt {
  id: number;
  space: string;
  state: 'making' | 'starting' | 'awake' | 'stopping';
  /** Its process was there. Before that, "there is none" may only mean "not yet". */
  isSeen: boolean;
  credential: MacCredential | null;
  giveBack: (() => void) | null;
  /** It goes as soon as no act is in flight. */
  isLeaving: boolean;
  /** Looks without an answer, in a row. */
  silent: number;
  /** What it waits for: ready, idle or the end. */
  limit: { cancel(): void } | null;
  look: { cancel(): void } | null;
}

const refuse = (code: ErrorCode, why: string): Refusal => ({ ok: false, code, why });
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
  #isClosed = false;

  constructor(p: MacParts) {
    this.#p = p;
  }

  get state(): MacState {
    const now = this.#now;
    if (now !== null) return now.state === 'making' ? 'not_configured' : now.state;
    if (this.#facts === null || this.#facts.guestSpace === null) return 'not_configured';
    return this.#p.kept.failures >= MOST_FAILURES ? 'failed' : 'off';
  }

  /** What was seen last. Null: nobody has said yet. */
  get facts(): MacFacts | null {
    return this.#facts;
  }

  /** The daemon ends: nothing is looked at any more. Xinu Host ends the guest when the channel closes. */
  close(): void {
    this.#isClosed = true;
    this.#cut(refuse('conflict', 'Xinu Bot is ending'));
    this.#now?.limit?.cancel();
    this.#now?.look?.cancel();
    if (this.#now !== null) this.#revoke(this.#now);
  }

  /** Looks anew, as after the page at the Mac has made, set back or deleted a guest. */
  async look(space: string): Promise<MacFacts> {
    this.#facts = await this.#p.machine.facts(space);
    return this.#facts;
  }

  /** At the start of the daemon: a guest that an earlier one left running is shut down. It has no way out any more. */
  async begin(): Promise<void> {
    if (this.#isKnown) return;
    const found = await this.#p.machine.status();
    if (this.#isKnown) return;
    this.#isKnown = true;
    if (isGone(found) || found.attempt === null) return;
    this.#lastId = found.attempt;
    const left = this.#open(found.attempt, '', 'stopping');
    left.isSeen = true;
    await this.#shutDown(left, false);
  }

  async precheck(space: string, op: MacOp): Promise<MacPrecheck> {
    const facts = await this.look(space);
    const standing = standingChecks(op, facts);
    if (!standing.ok) return standing;
    const place = await this.#take(op, facts);
    if (place.ok) place.giveBack();
    return precheck(op, facts, {
      room: place.ok ? { ok: true } : { ok: false, code: place.code, why: place.why },
      link: this.#p.proxy.isUp,
    });
  }

  /** For a lease of a run and for the owner's tap. It answers at once; `state` says how far it is. */
  start(space: string): Promise<StartAnswer> {
    const now = this.#now;
    if (now !== null) {
      if (now.isLeaving || (now.state !== 'starting' && now.state !== 'awake')) return Promise.resolve(GOING);
      return Promise.resolve(
        now.space === space
          ? { ok: true, attempt: now.id }
          : refuse('policy_blocked', 'this Mac was made for another space'),
      );
    }
    if (this.#asking !== null) {
      const { space: other, answer } = this.#asking;
      return other === space ? answer : answer.then(() => this.start(space));
    }
    const answer = this.#ask(space).finally(() => (this.#asking = null));
    this.#asking = { space, answer };
    return answer;
  }

  /**
   * Before the page at the Mac makes a guest: making one runs a machine too, so it takes a place like a start. The place is
   * given back when that machine has ended.
   */
  reserveForMaking(space: string): Promise<StartAnswer> {
    if (this.#now !== null || this.#asking !== null) return Promise.resolve(GOING);
    const answer = this.#prepare(space, 'create', (_size, giveBack) => {
      const made = this.#open(this.#newId(), space, 'making');
      made.giveBack = giveBack;
      // Until then nobody can tell a machine that has ended from one that has not begun.
      this.#wait(made, READY_MS, () => !made.isSeen && this.#over(made));
      return Promise.resolve({ ok: true as const, attempt: made.id });
    }).finally(() => (this.#asking = null));
    this.#asking = { space, answer };
    return answer;
  }

  async stop(o: { force?: boolean } = {}): Promise<void> {
    this.#cut(refuse('superseded', 'it was stopped'));
    if (this.#now !== null) await this.#shutDown(this.#now, o.force ?? false);
  }

  /**
   * At the commit of the owner's Pause. It waits for no lease and no act: the way out is closed here and now, and the guest
   * stands still within 2 seconds, or it is ended by force (SEC-127).
   */
  async pause(): Promise<void> {
    this.#cut(refuse('paused', 'everything is paused'));
    const now = this.#now;
    if (now === null) return;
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

  /** Others need the memory or the disk of this host: it goes at once, or after the act in flight. */
  async leave(why: string): Promise<void> {
    this.#cut(refuse('host_busy', why));
    const now = this.#now;
    if (now === null || now.state === 'stopping' || now.isLeaving) return;
    this.#p.log.info('desk.leaves', { why, isAtWork: this.#acts > 0 });
    now.isLeaving = true;
    if (this.#acts === 0) await this.#shutDown(now, false);
  }

  /** A lease or a viewer. The guest does not rest while there is one. */
  hold(): () => void {
    this.#holds++;
    if (this.#now?.state === 'awake') this.#rest(this.#now);
    return once(() => {
      this.#holds--;
      if (this.#now?.state === 'awake') this.#rest(this.#now);
    });
  }

  /** Before one act in the guest. Null: it is not there, or about to go. */
  act(): (() => void) | null {
    const now = this.#now;
    if (now === null || now.state !== 'awake' || now.isLeaving) return null;
    this.#acts++;
    return once(() => {
      this.#acts--;
      if (this.#acts === 0 && this.#now === now && now.isLeaving) void this.#shutDown(now, false);
    });
  }

  /** The owner has set the guest back at the Mac. */
  repaired(): void {
    this.#p.kept.failures = 0;
  }

  #ask(space: string): Promise<StartAnswer> {
    if (this.#p.kept.failures >= MOST_FAILURES)
      return Promise.resolve(
        refuse('tool_failed', 'it did not start three times; set it back in Xinu Host at the Mac'),
      );
    return this.#prepare(space, 'start', (size, giveBack, cut) => this.#launch(space, size, giveBack, cut));
  }

  /** What making and starting have in common: look, take a place, and see whether anything came in between. */
  async #prepare(
    space: string,
    op: MacOp,
    go: (size: MacSize, giveBack: () => void, cut: () => boolean) => Promise<StartAnswer>,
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
    const standing = standingChecks(op, facts);
    if (!standing.ok) return firstFault(standing);
    // A guest that nobody can start is not made either, and nothing is asked for in vain.
    if (!this.#p.proxy.isUp) return refuse('tool_failed', 'there is no way to the web for it');
    const size = sizeFor(facts.hostMemoryMb);
    if (size === null) return refuse('unsupported', 'this Mac is too small');
    const place = await this.#take(op, facts);
    if (!place.ok) return place;
    if (cut()) {
      place.giveBack();
      return this.#cutBy;
    }
    return go(size, once(place.giveBack), cut);
  }

  async #launch(
    space: string,
    size: MacSize,
    giveBack: () => void,
    cut: () => boolean,
  ): Promise<StartAnswer> {
    const { proxy, machine, log } = this.#p;
    let credential: MacCredential;
    try {
      credential = await proxy.issue(space);
    } catch (error) {
      log.error('desk.proxy', error);
      giveBack();
      return refuse('tool_failed', 'the way to the web is not open');
    }
    if (cut()) {
      proxy.revoke(credential.id);
      giveBack();
      return this.#cutBy;
    }
    const made = this.#open(this.#newId(), space, 'starting');
    made.credential = credential;
    made.giveBack = giveBack;
    this.#wait(made, READY_MS, () => void this.#tooLate(made));
    try {
      await machine.start({ space, attempt: made.id, size, proxy: credential });
      made.isSeen = true;
    } catch (error) {
      log.error('desk.start', error);
      // It may have started all the same. It is looked for, and no second one is started beside it.
      if (!isUnknown(error)) {
        if (this.#now === made) this.#over(made);
        return refuse('tool_failed', 'its program did not start');
      }
    }
    return cut() ? this.#cutBy : { ok: true, attempt: made.id };
  }

  async #take(op: MacOp, facts: MacFacts): Promise<{ ok: true; giveBack: () => void } | Refusal> {
    const size = sizeFor(facts.hostMemoryMb);
    const room = size === null ? null : roomFor(op, facts.disk, size);
    if (room?.kind !== 'fits') return refuse('disk_low', 'its copies hold too much of the disk');
    const { volume } = facts.disk;
    const place = await this.#p.admission.take({
      ...{ memoryBytes: MOST_MEMORY_BYTES, diskBytes: room.growth },
      ...(volume === null ? {} : { volumeFreeBytes: volume.free }),
    });
    return place.ok ? { ok: true, giveBack: () => place.giveBack() } : refuse(place.code, place.why);
  }

  /** Never one that was there before, also after the clock was set back. */
  #newId(): number {
    this.#lastId = Math.max(this.#p.clock.now(), this.#lastId + 1);
    return this.#lastId;
  }

  #open(id: number, space: string, state: Attempt['state']): Attempt {
    const made: Attempt = {
      ...{ id, space, state, isSeen: false, credential: null, giveBack: null },
      ...{ isLeaving: false, silent: 0, limit: null, look: null },
    };
    this.#now = made;
    this.#lookLater(made);
    return made;
  }

  #lookLater(of: Attempt): void {
    const ms = of.state === 'awake' ? AWAKE_MS : SOON_MS;
    of.look?.cancel();
    if (this.#isClosed) return;
    of.look = this.#p.clock.setTimer(ms, () => void this.#lookAt(of));
  }

  async #lookAt(of: Attempt): Promise<void> {
    try {
      const said = await this.#p.machine.status();
      if (this.#now !== of) return;
      of.silent = 0;
      this.#heard(of, said);
    } catch (error) {
      if (this.#now !== of) return;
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
    if (said.stage === 'ready' && of.state === 'starting') {
      of.state = 'awake';
      this.#p.kept.failures = 0;
      this.#rest(of);
    }
    // A write that fails harms the disk of the guest, so it goes while there is still something left.
    if (said.volumeFree !== undefined && said.volumeFree < VOLUME_LEAST && of.state !== 'making')
      void this.leave('the volume of its disk is nearly full');
  }

  /** Nobody answers for it, so it gets no way out any more. Its place stays taken until somebody says that it is gone. */
  async #lost(of: Attempt): Promise<void> {
    this.#revoke(of);
    await this.#shutDown(of, true);
  }

  async #tooLate(of: Attempt): Promise<void> {
    this.#p.log.info('desk.not_ready', { attempt: of.id });
    this.#failed();
    await this.#shutDown(of, true);
  }

  #failed(): void {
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

  /** The guest rests ten minutes after nobody needs it any more. */
  #rest(of: Attempt): void {
    of.limit?.cancel();
    of.limit = null;
    if (this.#holds === 0) this.#wait(of, IDLE_MS, () => void this.#shutDown(of, false));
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
    of.limit?.cancel();
    of.look?.cancel();
    this.#revoke(of);
    of.giveBack?.();
    if (state === 'starting') this.#failed();
    this.#p.log.info('desk.ended', { attempt: of.id, state });
  }

  #cut(why: Refusal): void {
    this.#cuts++;
    this.#cutBy = why;
  }
}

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
