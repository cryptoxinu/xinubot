import type { Labels, VmActParams, VmAimed, VmProgram, VmTarget, VmSight } from '@xinu/proto';
import { pause } from '../clock.ts';
import type { Computers } from '../computers/index.ts';
import type { ComputerInfo, Viewer } from '../computers/types.ts';
import type { ResourceLeases } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { GuestFiles } from './files.ts';
import { type GuestNode, SCREEN_SIZE } from './guest-node.ts';
import type { MacLife } from './lifecycle.ts';
import { type MacSource, macId } from './source.ts';
import { type Seen, digestOf, saysLittle } from './sight.ts';
import { Progress } from './stuck.ts';

/** From an answer of Xinu Host to a desktop (`ready` within 180 seconds). */
export const STARTS_MS = 185_000;
/** So long a run waits for another one that has the Mac. */
export const LINE_MS = 60_000;
/** Without a step of the run the Mac is free again. */
const KEEPS_MS = 15 * 60_000;
/** What a program needs to draw what came of a step. */
const SETTLES_MS = 350;
const PICTURE_MS = 8_000;
const SOON_MS = 500;
const VIEWER: Viewer = { deviceId: 'bot', sessionId: 'bot', kind: 'small' };

/**
 * Programs through which a Mac is changed for good, or in which the secrets of its account lie. A bot asks once in a task
 * before it uses one of them. By their ids, which are the same in every language, and which a Mac reads without regard to capitals.
 */
const GUARDED: ReadonlySet<string> = new Set([
  ...['com.apple.terminal', 'com.apple.scripteditor2', 'com.apple.systempreferences', 'com.apple.passwords'],
  ...['com.apple.keychainaccess', 'com.apple.automator', 'com.apple.diskutility'],
]);
export const isGuarded = (program: string): boolean => GUARDED.has(program.toLowerCase());

/** Whose call it is, and how it ends early. */
export interface Caller {
  runId: string;
  bot: string;
  space: string;
  signal: AbortSignal;
  progress(line: string): void;
}
export interface Shown extends Seen {
  /** Null: none was asked for or needed, or it may not be seen. */
  picture: Uint8Array | null;
  /** A secret is being typed there, so there is no picture. */
  isHidden: boolean;
}
export type BotStep = Pick<VmActParams, 'target' | 'act'>;

export interface HandsParts {
  clock: Clock;
  life: () => Pick<MacLife, 'hold'> & Partial<Pick<MacLife, 'control'>>;
  source: () => Pick<MacSource, 'list' | 'attempt' | 'worked' | 'start' | 'subscribe'>;
  node: Pick<GuestNode, 'sight' | 'programs' | 'launch' | 'act' | 'releaseAll'>;
  computers: () => Computers | null;
  leases: () => ResourceLeases;
  files?: Pick<GuestFiles, 'list'>;
  /** What one run at a time holds, by its name. Without it, the Mac of the bots of its space. */
  resource?: string;
}

/** One run at work in the Mac. */
interface AtWork {
  runId: string;
  bot: string;
  lease: string;
  letGo: () => void;
  seen: Seen | null;
  progress: Progress;
  baseline?: Promise<unknown>;
  /** Programs approved for guarded use or, for other apps, ordinary picture clicks. */
  allowed: Set<string>;
}

/** What a run knew when its time was up. */
type Left = Pick<AtWork, 'runId' | 'seen' | 'allowed'> & { attempt: number | null };

export const labelsOfMac = (space: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true, privateSources: [`computer:${macId(space)}`] },
});

/**
 * The hands of a bot in its own Mac (L60b, R-681): one run at a time, one step at a time, and a look after each. The gate of
 * the view stands before every look and every step, so the owner's hand always wins; Xinu Host judges the same once more
 * where the step goes in.
 */
export class Hands {
  readonly #p: HandsParts;
  #work: AtWork | null = null;
  /** Of the last one to have the Mac, until another comes: a yes of the owner may take longer than the Mac is kept for it. */
  #left: Left | null = null;
  readonly #waiting = new Set<() => void>();

  constructor(p: HandsParts) {
    this.#p = p;
  }

  /** For the view: who is at work there. */
  get work(): { bot: string; runId: string } | undefined {
    return this.#work === null ? undefined : { bot: this.#work.bot, runId: this.#work.runId };
  }
  /** What this run has seen last. */
  seen(runId: string): Seen | null {
    if (this.#work?.runId === runId) return this.#work.seen;
    // The same Mac, awake all the time, and no other bot in it since. Xinu Host looks at the thing once more anyway.
    const left = this.#left;
    return left?.runId === runId && left.attempt === this.#p.source().attempt ? left.seen : null;
  }
  #allowed(runId: string): Set<string> | undefined {
    return [this.#work, this.#left].find((x) => x?.runId === runId)?.allowed;
  }
  /** Whether the owner has to be asked before this run uses the program. */
  asksFor(runId: string, program: string): boolean {
    return isGuarded(program) && this.#allowed(runId)?.has(program.toLowerCase()) !== true;
  }
  allowsPictures(runId: string, program: string): boolean {
    return !isGuarded(program) && this.#allowed(runId)?.has(program.toLowerCase()) === true;
  }
  allow(runId: string, program: string): void {
    this.#allowed(runId)?.add(program.toLowerCase());
  }

  /** The run has ended or says that it is done, or nothing was heard of it for long. */
  end(lease: string): void {
    const work = this.#work;
    if (work?.lease !== lease) return;
    this.#work = null;
    const { runId, seen, allowed } = work;
    const kept = this.#across(seen, () => this.#p.source().worked());
    this.#left = { runId, allowed, ...this.#stillThere(kept) };
    work.letGo();
    for (const go of [...this.#waiting]) go();
  }
  /**
   * That a bot lets go of the Mac or takes hold of it moves the number of the control on, as the owner's take does. Its look
   * goes with that one step, and with no other: whatever the owner did meanwhile still makes it an old one.
   */
  #across(seen: Seen | null, step: () => void): Seen | null {
    const [info] = this.#p.source().list();
    const gate = info === undefined ? undefined : this.#p.computers()?.get(info.id).gate;
    const before = gate?.state().gen;
    step();
    return seen === null || gate === undefined || seen.gen !== before
      ? seen
      : { ...seen, gen: gate.state().gen };
  }
  /** A look counts for the Mac that is awake now, and for no later one. */
  #stillThere(seen: Seen | null): Pick<Left, 'seen' | 'attempt'> {
    const { attempt } = this.#p.source();
    return { attempt, seen: attempt === null ? null : seen };
  }
  stop(runId: string): void {
    const work = this.#work;
    if (work?.runId !== runId) return;
    this.end(work.lease);
    this.#p.leases().release(work.lease);
  }

  // -- What a bot does

  /** The run holds the Mac, and it is awake. */
  async ready(who: Caller): Promise<void> {
    const { work, gate } = await this.#enter(who);
    if (work.seen !== null && work.seen.gen !== gate.state().gen) {
      work.seen = null;
      work.progress.fresh();
    }
  }

  async see(who: Caller, o: { picture?: boolean } = {}): Promise<Shown> {
    const { work } = await this.#enter(who);
    return this.#look(work, who, o.picture === true);
  }
  async programs(who: Caller): Promise<VmProgram[]> {
    const { gate, attempt } = await this.#enter(who);
    const { value } = await gate.agentObserve(() => this.#p.node.programs(attempt(), gate.state().gen));
    return value;
  }
  async launch(who: Caller, program: string): Promise<void> {
    const { work, gate, attempt } = await this.#enter(who);
    const { gen } = gate.state();
    await gate.agentAct(gen, () => this.#p.node.launch(attempt(), gen, program));
    work.progress.fresh();
  }
  /** A look when a program has had the time to draw. */
  async settled(who: Caller): Promise<Shown> {
    const { work } = await this.#enter(who);
    await this.#settle(who);
    return this.#look(work, who, false);
  }
  /** Full values are read only for the form containing the control the owner will approve. */
  async confirmation(who: Caller, target: VmTarget): Promise<VmSight> {
    const { work, gate, attempt } = await this.#enter(who);
    if (!work.seen || gate.state().gen !== work.seen.gen)
      throw new XinuError('stale_control', 'the owner has had the Mac');
    const { gen } = work.seen;
    const { value } = await gate.agentObserve(() => this.#p.node.sight(attempt(), gen, target));
    if (value.elements.some((e) => e.states.includes('secret') && e.states.includes('focused'))) {
      this.forget(who.runId);
      throw new XinuError('policy_blocked', 'only the owner may use this field');
    }
    return value;
  }

  /** The host resolves the target and sends input in one operation. */
  async act(who: Caller, step: BotStep): Promise<VmAimed> {
    const { work, gate, attempt } = await this.#enter(who);
    if (work.seen === null) throw new XinuError('stale_reference', 'look first with `see`');
    const { gen } = work.seen;
    const number = attempt();
    const stop = (): void => {
      this.forget(who.runId);
      if (gate.state().gen === gen && work === this.#work)
        void this.#p.node.releaseAll(number).catch(() => this.forget(who.runId));
    };
    who.signal.throwIfAborted();
    who.signal.addEventListener('abort', stop, { once: true });
    try {
      return await gate.agentAct(gen, () => this.#p.node.act(number, gen, step));
    } finally {
      who.signal.removeEventListener('abort', stop);
    }
  }

  forget(runId: string): void {
    if (this.#work?.runId === runId) this.#work.seen = null;
    if (this.#left?.runId === runId) this.#left.seen = null;
  }
  /** After a step: what is there now, and whether the run gets on. */
  async after(who: Caller, step: string): Promise<{ shown: Shown; advice: ReturnType<Progress['after']> }> {
    const { work } = await this.#enter(who);
    const before = work.seen?.digest ?? null;
    await this.#settle(who);
    const shown = await this.#look(work, who, false);
    return { shown, advice: work.progress.after(step, shown.digest !== before) };
  }
  /** Whether this very step has come to nothing twice. */
  isInVain(runId: string, step: string): boolean {
    return this.#work?.runId === runId && this.#work.progress.before(step) === 'refuse';
  }

  #settle(who: Caller): Promise<void> {
    return pause(this.#p.clock, SETTLES_MS, who.signal);
  }

  async #look(work: AtWork, who: Caller, wantsPicture: boolean): Promise<Shown> {
    const { gate, attempt } = await this.#enter(who);
    const { gen, value } = await gate.agentObserve(async () => {
      const sight = await this.#p.node.sight(attempt(), gate.state().gen);
      // Its text first. A picture costs more and says less, so it comes only where that has nothing to say (E4).
      const wants = wantsPicture || saysLittle(sight);
      const isSecret = sight.elements.some(
        (e) => e.states.includes('secret') && e.states.includes('focused'),
      );
      return { sight, shot: isSecret ? ('hidden' as const) : wants ? await this.#picture() : null };
    });
    const { shot } = value;
    const sight =
      shot === 'hidden' ? { number: value.sight.number, window: '', elements: [], cut: false } : value.sight;
    const picture = shot === 'hidden' ? null : shot;
    const last = work.seen;
    const same =
      last !== null &&
      last.gen === gen &&
      last.sight.app?.id === sight.app?.id &&
      last.sight.window === sight.window;
    const seen = { sight, gen, digest: digestOf(sight, picture), visit: same ? (last.visit ?? {}) : {} };
    // Whoever had it meanwhile may have changed anything, so what was in vain before may be right now.
    if (work.seen !== null && work.seen.gen !== gen) work.progress.fresh();
    work.seen = shot === 'hidden' ? null : seen;
    return { ...seen, picture, isHidden: shot === 'hidden' };
  }

  /** The screen as the owner's view would get it, in points: a place in it is a place on the screen. */
  async #picture(): Promise<Uint8Array | 'hidden' | null> {
    const { id, size = SCREEN_SIZE } = this.#info();
    const want = { maxEdge: Math.max(size.width, size.height), fps: 1, kbps: 8_000 };
    const first = Promise.withResolvers<Uint8Array | 'hidden'>();
    const sub = this.#p.source().subscribe(id, VIEWER, want, (about, data) => {
      first.resolve(about.sensitive ? 'hidden' : data);
    });
    const late = new AbortController();
    try {
      return await Promise.race([
        first.promise,
        pause(this.#p.clock, PICTURE_MS, late.signal).then(() => null),
      ]);
    } finally {
      late.abort();
      sub.close();
    }
  }

  // -- Whether it may be

  #info(): ComputerInfo {
    const [info] = this.#p.source().list();
    if (info === undefined) throw new XinuError('unsupported', 'there is no Mac of the bots here');
    return info;
  }

  /** The run holds the Mac, and it is awake, or this throws. */
  async #enter(
    who: Caller,
  ): Promise<{ work: AtWork; gate: ReturnType<Computers['get']>['gate']; attempt: () => number }> {
    const info = this.#info();
    if (info.space !== who.space)
      throw new XinuError('policy_blocked', 'this Mac was made for another space');
    const computers = this.#p.computers();
    // Without the view nobody could take the Mac away from a bot, so no bot gets at it.
    if (computers === null) throw new XinuError('unsupported', 'the view of the computers is not there');
    const { gate } = computers.get(info.id);
    const life = this.#p.life();
    if (life.control === 'returning') who.progress("Waiting for the bot's Mac to confirm hand-back");
    while (life.control === 'returning') {
      who.signal.throwIfAborted();
      await pause(this.#p.clock, SOON_MS, who.signal);
    }
    // While the owner has it nothing is begun, and nobody stands in line for it.
    if (gate.isClosed) await gate.agentObserve(() => Promise.resolve());
    const work = await this.#hold(who, info.space);
    this.#p.leases().touch(work.lease);
    try {
      await this.#awake(who, info);
      if (this.#p.files !== undefined) {
        work.baseline ??= this.#p.files.list({ runId: who.runId });
        await work.baseline;
      }
    } catch (e) {
      if (work === this.#work) this.stop(who.runId);
      throw e;
    }
    if (work !== this.#work) throw new XinuError('stale_control', 'the Mac was given back');
    const attempt = (): number => {
      const there = this.#p.source().attempt;
      if (there === null) throw new XinuError('node_offline', "the bot's Mac is not there now");
      return there;
    };
    return { work, gate, attempt };
  }

  async #hold(who: Caller, space: string): Promise<AtWork> {
    const { clock } = this.#p;
    const until = clock.now() + LINE_MS;
    while (this.#work !== null && this.#work.runId !== who.runId) {
      who.signal.throwIfAborted();
      if (clock.now() >= until)
        throw new XinuError('host_busy', 'Waiting for the other task to release the desktop');
      who.progress('Waiting for the other task to release the desktop');
      const free = new AbortController();
      const go = (): void => free.abort();
      this.#waiting.add(go);
      await pause(clock, until - clock.now(), AbortSignal.any([free.signal, who.signal]));
      this.#waiting.delete(go);
    }
    if (this.#work !== null) return this.#work;
    const { runId, bot } = who;
    const seen = this.seen(runId);
    const allowed = this.#allowed(runId) ?? new Set<string>();
    const { id: lease } = this.#p.leases().acquire({
      ...{ kind: 'vm', runId, resource: this.#p.resource ?? `vm:${space}`, ttlMs: KEEPS_MS },
    });
    const work: AtWork = {
      ...{ runId, bot, lease, letGo: this.#p.life().hold() },
      ...{ seen, progress: new Progress(), allowed },
    };
    this.#work = work;
    this.#left = null;
    work.seen = this.#across(seen, () => this.#p.source().worked());
    return work;
  }

  async #awake(who: Caller, { id }: ComputerInfo): Promise<void> {
    if (this.#info().state === 'awake') return;
    const { clock } = this.#p;
    who.progress('Starting its Mac');
    await this.#p.source().start(id, who);
    const until = clock.now() + STARTS_MS;
    while (this.#info().state !== 'awake') {
      const { state, reason } = this.#info();
      if (state === 'unavailable')
        throw new XinuError(reason ?? 'node_offline', 'this Mac cannot be used now');
      if (who.signal.aborted || clock.now() >= until)
        throw new XinuError('timeout', 'this Mac has not started in time; try again in a minute');
      await pause(clock, SOON_MS, who.signal);
    }
  }
}
