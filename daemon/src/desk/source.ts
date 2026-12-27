import type { ErrorCode, HelperParams, VmLook } from '@xinu/proto';
import { SPACE_NAMES, isSpace } from '../bots/names.ts';
import type {
  ChangeNote,
  ComputerId,
  ComputerInfo,
  ComputerSource,
  InputEvent,
  LookCheck,
  Sink,
  StreamWant,
  Subscription,
  Viewer,
} from '../computers/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { type GuestNode, SCREEN_SIZE, handsWait, isSilence, lostBy } from './guest-node.ts';
import type { MacLife, MacState } from './lifecycle.ts';

/** L60, rule 34: from the owner's tap to a desktop, on a Mac that was off. */
export const STARTS_WITHIN_MS = 60_000;

/** `cmp_mac_<space>`. */
export const macId = (space: string): ComputerId => `cmp_mac_${space}`;

const STATES: Readonly<Record<MacState, ComputerInfo['state']>> = {
  not_configured: 'unavailable',
  off: 'asleep',
  starting: 'starting',
  awake: 'awake',
  // A tap wakes it (R-586, point 17).
  resting: 'asleep',
  // Another start is refused with the reason until it is off.
  stopping: 'asleep',
  failed: 'unavailable',
};

export interface MacSourceParts {
  clock: Clock;
  log: () => Logger;
  life: () => Pick<MacLife, 'state' | 'facts' | 'attempt' | 'start' | 'stop' | 'rest' | 'hold'>;
  /** The owner wants it, so one that they had stopped is kept ready again. */
  wanted(): void;
  /** It is always ready, so "Sleep" is a rest and not its end. */
  isKept(): boolean;
  node: GuestNode;
  /** The one folder: it stands still with everything else, and a guest whose files are on their way does not sleep. */
  files: { readonly isBusy: boolean; cut(): void };
}

/** One capture that the view has asked for. */
interface Look {
  n: number;
  viewer: Viewer;
  want: StreamWant;
  sink: Sink;
  /** The guest does not rest while somebody looks. */
  letGo: () => void;
  isOpen: boolean;
  /** Its calls, one behind the other. */
  line: Promise<void>;
}

/** The bot's own Mac as a computer of the view (L60b): the owner looks at it and uses it. A bot has no hands in it yet. */
export class MacSource implements ComputerSource {
  readonly source = 'mac';
  /** The tool of the hands comes with them. */
  readonly tools: readonly string[] = [];
  readonly #p: MacSourceParts;
  readonly #looks = new Map<number, Look>();
  readonly #told: ((c: ComputerInfo) => void)[] = [];
  #n = 0;
  /** The attempt that is awake. Everything that goes inside names it. */
  #awake: number | null = null;
  /** The one in control and since which number. A `keep` of null: nobody, and the bot may not go on either. */
  #frozen: { gen: number; keep: string | null } | null = null;
  /** Something may have been typed since the owner took it, so a field may hold it still. */
  #isTyped = false;
  /** Awake as far as Xinu Host knows, but not for us. */
  #lost: ErrorCode | null = null;
  /** Why the last start was refused. */
  #refused: ErrorCode | null = null;
  #said: { text: string; info: ComputerInfo | null } = { text: 'null', info: null };
  #isClosed = false;

  constructor(p: MacSourceParts) {
    this.#p = p;
  }

  /** The daemon ends. */
  close(): void {
    this.#isClosed = true;
    this.#awake = null;
    for (const look of [...this.#looks.values()]) this.#end(look);
  }

  // -- Which there is

  list(): ComputerInfo[] {
    const { state, facts, attempt } = this.#p.life();
    const space = facts?.guestSpace;
    if (!isSpace(space) || facts?.role !== 'operator' || state === 'not_configured') return [];
    // Awake is what `look` has seen, so nobody is told of a desktop that could not be shown yet.
    const isSeen = state !== 'awake' || attempt?.id === this.#awake;
    const is = this.#lost !== null ? 'unavailable' : isSeen ? STATES[state] : 'starting';
    const reason = this.#lost ?? (state === 'failed' ? 'tool_failed' : this.#refused);
    return [
      {
        ...{ id: macId(space), source: this.source, space },
        ...{ name: `Mac (${SPACE_NAMES[space] ?? space})`, machine: macId(space), state: is },
        ...{ startsWithinMs: STARTS_WITHIN_MS, size: { ...SCREEN_SIZE } },
        ...(reason === null ? {} : { reason }),
      },
    ];
  }
  onChange(fn: (c: ComputerInfo) => void): void {
    this.#told.push(fn);
  }

  /** The life of the guest has gone on. */
  look(): void {
    if (this.#isClosed) return;
    const { state, attempt } = this.#p.life();
    const now = state === 'awake' ? (attempt?.id ?? null) : null;
    const before = this.#awake;
    if (now !== before) {
      this.#awake = now;
      // It was there, and its helper is gone: it has a minute to come back, and nobody sees or steers it meanwhile.
      this.#lost = before !== null && state === 'starting' && attempt?.id === before ? 'node_offline' : null;
      for (const look of this.#looks.values()) look.isOpen = false;
      // Inside nobody remembers who had it.
      if (now !== null && this.#frozen !== null) this.#freezeAgain(now, this.#frozen.gen);
    } else if (state !== 'starting' && state !== 'awake') this.#lost = null;
    if (state === 'awake' || state === 'starting') this.#refused = null;
    this.#tell();
  }
  #freezeAgain(attempt: number, gen: number): void {
    this.#p.node.freeze(attempt, gen, true).catch((e: unknown) => this.#lose(attempt, e));
  }

  #tell(): void {
    const [info = null] = this.list();
    const text = JSON.stringify(info);
    const { text: was, info: gone } = this.#said;
    if (text === was) return;
    this.#said = { text, info };
    // Of one that was deleted, or made for the other space, the old name is told once more.
    const all = [...(gone !== null && gone.id !== info?.id ? [gone] : []), ...(info === null ? [] : [info])];
    for (const one of all) for (const fn of this.#told) fn(one);
  }
  /** Nobody answers inside, or there is no view: the owner is told so, and may tap to try again. */
  #lose(attempt: number, error: unknown): void {
    this.#p.log().error('desk.view', error);
    if (this.#isClosed || this.#awake !== attempt || this.#lost !== null) return;
    this.#lost = lostBy(error);
    this.#tell();
  }

  // -- Wake and sleep

  async start(id: ComputerId, by: 'owner' | { runId: string }): Promise<ComputerInfo> {
    const { space } = this.#one(id);
    if (by !== 'owner') throw handsWait();
    this.#lost = null;
    this.#refused = null;
    // The try before may have been the one that was to stop everything inside.
    if (this.#awake !== null && this.#frozen !== null) this.#freezeAgain(this.#awake, this.#frozen.gen);
    this.#p.wanted();
    const answer = await this.#p.life().start(space);
    if (!answer.ok) this.#refused = answer.code;
    this.#tell();
    if (!answer.ok) throw new XinuError(answer.code, answer.why);
    return this.#one(id);
  }
  async stop(id: ComputerId): Promise<void> {
    this.#one(id);
    const life = this.#p.life();
    if (this.#p.files.isBusy) throw new XinuError('conflict', 'a file is on its way; try again in a minute');
    if (!this.#p.isKept()) return life.stop();
    if (life.state === 'starting') throw new XinuError('conflict', 'it is starting; try again in a minute');
    // Who looks holds it awake, and the owner has just said that it may sleep.
    for (const look of this.#looks.values()) look.letGo();
    await life.rest();
  }
  #one(id: ComputerId): ComputerInfo {
    const info = this.list().find((c) => c.id === id);
    if (info === undefined) throw new XinuError('not_found', 'there is no such computer');
    return info;
  }
  /** The attempt that is awake. */
  #mustBeAwake(id: ComputerId): number {
    this.#one(id);
    if (this.#awake === null || this.#lost !== null)
      throw new XinuError('node_offline', "the bot's Mac is not there now");
    return this.#awake;
  }

  // -- The picture

  subscribe(id: ComputerId, viewer: Viewer, want: StreamWant, sink: Sink): Subscription {
    this.#mustBeAwake(id);
    const isWhole = (w: StreamWant): void => {
      // A Mac has no tabs, and nothing narrower than its whole screen could be shown.
      if (w.at !== undefined || w.cut !== undefined)
        throw new XinuError('not_found', "this is no part of the bot's Mac");
    };
    isWhole(want);
    this.#n += 1;
    const look: Look = {
      ...{ n: this.#n, viewer, want, sink, isOpen: false },
      ...{ letGo: this.#p.life().hold(), line: Promise.resolve() },
    };
    this.#looks.set(look.n, look);
    this.#settle();
    return {
      want: (w) => {
        isWhole(w);
        const isSame = JSON.stringify(w) === JSON.stringify(look.want);
        look.want = w;
        if (!isSame && look.isOpen) this.#send(look, (at) => this.#p.node.want(this.#asked(at, look)));
      },
      keyframe: () => {
        if (look.isOpen) this.#send(look, (at) => this.#p.node.keyframe(at, look.n));
      },
      close: () => this.#end(look),
    };
  }
  #asked(attempt: number, { n, viewer, want }: Look): VmLook {
    const { maxEdge, fps, kbps } = want;
    return { attempt, look: n, small: viewer.kind === 'small', maxEdge, fps, kbps };
  }
  /** While the owner has it only they see it. The view judges that too; here nothing is drawn for anybody else. */
  #maySee({ viewer }: Look): boolean {
    return this.#frozen === null || this.#frozen.keep === viewer.deviceId;
  }
  /** Opens and closes what follows from who has it. */
  #settle(): void {
    if (this.#awake === null) return;
    for (const look of this.#looks.values()) {
      const may = this.#maySee(look);
      if (may === look.isOpen) continue;
      look.isOpen = may;
      if (may) this.#send(look, (at) => this.#p.node.subscribe(this.#asked(at, look)), true);
      else this.#send(look, (at) => this.#p.node.close(at, look.n));
    }
  }
  /** `isFirst`: without this one there is no picture at all, so any refusal of it counts. */
  #send(look: Look, call: (attempt: number) => Promise<void>, isFirst = false): void {
    const attempt = this.#awake;
    if (attempt === null) return;
    look.line = look.line
      .then(() => (this.#awake === attempt ? call(attempt) : undefined))
      .catch((e: unknown) => {
        if (isFirst || isSilence(e)) this.#lose(attempt, e);
        else this.#p.log().error('desk.view', e);
      });
  }
  #end(look: Look): void {
    if (!this.#looks.delete(look.n)) return;
    look.letGo();
    if (look.isOpen) this.#send(look, (at) => this.#p.node.close(at, look.n));
    look.isOpen = false;
  }

  /** A picture from Xinu Host. False: nobody looks through this capture any more, so it ends. */
  frame(p: HelperParams['daemon.mac_frame']): boolean {
    const look = this.#looks.get(p.look);
    if (look?.isOpen !== true || p.attempt !== this.#awake || this.#lost !== null) return false;
    const picture = this.#p.node.picture(p);
    if (picture === null) {
      this.#p.log().info('desk.no_picture', { characters: p.data.length });
      return true;
    }
    const isHolder = this.#frozen !== null;
    // Where a secret is being typed nobody looks but the one who types it (rule 30).
    if (picture.isSecret === true && !isHolder) return true;
    // While nobody inside can say, it counts as secret for everybody but the owner in control.
    const isSecret = picture.isSecret ?? !isHolder;
    look.sink(
      {
        // Number and control are the view's own. Each picture is a whole one.
        ...{ n: 0, gen: 0, t: this.#p.clock.now(), key: true },
        ...{ width: SCREEN_SIZE.width, height: SCREEN_SIZE.height },
        ...{ sensitive: isSecret, secureFocus: isSecret, ...picture.about },
      },
      picture.data,
    );
    return true;
  }

  // -- The owner's control. The gate of the view judges; this carries it out.

  async freeze(id: ComputerId, gen: number, keep: Viewer | null): Promise<void> {
    this.#one(id);
    this.#frozen = { gen, keep: keep?.deviceId ?? null };
    // After a start of the daemon nobody knows any more what the owner did.
    if (keep === null) this.#isTyped = true;
    this.#p.files.cut();
    this.#settle();
    if (this.#awake !== null) await this.#p.node.freeze(this.#awake, gen, true);
  }
  async thaw(id: ComputerId, gen: number): Promise<void> {
    this.#one(id);
    if (this.#frozen === null || this.#frozen.gen > gen) return;
    this.#frozen = null;
    this.#isTyped = false;
    this.#settle();
    if (this.#awake !== null) await this.#p.node.freeze(this.#awake, gen, false);
  }
  /** The screen of a Mac has no part that could be given alone, so every take of it is signed (rule 25). */
  allowed(): boolean {
    return false;
  }
  scopeKey(): null {
    return null;
  }

  async input(id: ComputerId, e: InputEvent): Promise<void> {
    const attempt = this.#mustBeAwake(id);
    if (this.#frozen?.keep == null) throw new XinuError('stale_control', 'nobody has taken this computer');
    if (e.kind === 'text' || (e.kind === 'key' && e.down)) this.#isTyped = true;
    await this.#answered(attempt, this.#p.node.input(attempt, e));
  }
  /** Xinu Host holds the keys, so it lets go of them also while nobody inside answers. A rest and an end do it by themselves. */
  async releaseAll(id: ComputerId): Promise<void> {
    this.#one(id);
    const { state, attempt } = this.#p.life();
    if (attempt === null || (state !== 'awake' && state !== 'starting')) return;
    await this.#answered(attempt.id, this.#p.node.releaseAll(attempt.id));
  }
  async lookCheck(id: ComputerId): Promise<LookCheck> {
    const attempt = this.#mustBeAwake(id);
    const { isSecret, hasOwnerApps } = await this.#answered(attempt, this.#p.node.left(attempt));
    const isUnknown = isSecret === null || hasOwnerApps === null;
    const why: LookCheck['why'] = [
      // What stands half-filled in the window of an app nobody can see, so whatever was typed counts as such.
      ...(this.#isTyped || isUnknown ? (['filled_field'] as const) : []),
      ...(isSecret === true ? (['password_field'] as const) : []),
      ...(hasOwnerApps === true ? (['owner_tab'] as const) : []),
    ];
    return { ok: why.length === 0, why };
  }
  async closeOwnerItems(id: ComputerId): Promise<void> {
    const attempt = this.#mustBeAwake(id);
    await this.#answered(attempt, this.#p.node.closeOwnerItems(attempt));
  }
  async note(id: ComputerId, fromGen: number): Promise<ChangeNote> {
    const attempt = this.#mustBeAwake(id);
    const names = await this.#answered(attempt, this.#p.node.note(attempt));
    return { fromGen, toGen: this.#frozen?.gen ?? fromGen, ...names };
  }
  /** Who says nothing for ten seconds is not there (rule 33). */
  async #answered<T>(attempt: number, call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (error) {
      if (isSilence(error)) this.#lose(attempt, error);
      throw error;
    }
  }
}
