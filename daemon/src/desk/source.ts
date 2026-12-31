import type { ErrorCode, HelperParams } from '@xinu/proto';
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
import { Captures, type Look, type There } from './captures.ts';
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
  /** Only the owner or a new run can restart a Mac the owner shut down. */
  wanted(runId?: string): void;
  /** It is always ready, so "Sleep" is a rest and not its end. */
  isKept(): boolean;
  node: GuestNode;
  /** The one folder: it stands still with everything else, and a guest whose files are on their way does not sleep. */
  files: { readonly isBusy: boolean; cut(by: 'owner' | 'away'): void };
  /** The hands of a bot. Left out while they are off: then no run starts it and none is at work there. */
  hands?: { readonly work: { bot: string; runId: string } | undefined };
}

interface HandBack {
  gen: number;
  confirmed?: () => void;
}

/** The bot's own Mac as a computer of the view (L60b): the owner looks at it and uses it, and a bot works in it. */
export class MacSource implements ComputerSource {
  readonly source = 'mac';
  readonly tools: readonly string[];
  readonly #p: MacSourceParts;
  readonly #captures: Captures;
  readonly #looks = new Set<Look>();
  readonly #told: ((c: ComputerInfo) => void)[] = [];
  /** The guest that is awake. Everything that goes inside names its attempt. After a loss a tap makes another one of it. */
  #there: There | null = null;
  /** The one in control and since which number. A `keep` of null: nobody, and the bot may not go on either. */
  #frozen: { gen: number; keep: string | null } | null = null;
  /** Something may have been typed since the owner took it, so a field may hold it still, also after a rest or a silence. */
  #isTyped = false;
  /** The number of a hand-back that nobody inside has confirmed yet. It is said once more when somebody is there. */
  #owed: HandBack | null = null;
  #retry: { cancel(): void } | null = null;
  /** The guest whose screen that is, awake or not. */
  #guest: number | null = null;
  /** The computer that all of this is about. */
  #id: ComputerId | null = null;
  /** Awake as far as Xinu Host knows, but not for us. */
  #lost: ErrorCode | null = null;
  /** Why the last start was refused. */
  #refused: ErrorCode | null = null;
  #said: { text: string; info: ComputerInfo | null } = { text: 'null', info: null };
  #isClosed = false;

  constructor(p: MacSourceParts) {
    this.#p = p;
    this.tools = p.hands === undefined ? [] : ['computer'];
    this.#captures = new Captures({
      ...{ clock: p.clock, node: p.node, there: () => (this.#lost === null ? this.#there : null) },
      lose: (at, e, reason) => this.#lose(at, e, reason),
      log: (e) => p.log().error('desk.view', e),
    });
  }

  /** The daemon ends. */
  close(): void {
    this.#isClosed = true;
    this.#retry?.cancel();
    this.#there = null;
    this.#captures.drop();
    for (const look of [...this.#looks]) this.#end(look);
  }

  // -- Which there is

  list(): ComputerInfo[] {
    const { state, facts, attempt } = this.#p.life();
    const space = facts?.guestSpace;
    if (!isSpace(space) || facts?.role !== 'operator' || state === 'not_configured') return [];
    // Awake is what `look` has seen, so nobody is told of a desktop that could not be shown yet.
    const isSeen = state !== 'awake' || attempt?.id === this.#there?.id;
    const is = this.#lost !== null ? 'unavailable' : isSeen ? STATES[state] : 'starting';
    const work = this.#p.hands?.work;
    const reason =
      this.#lost ??
      (state === 'awake' && this.#owed !== null
        ? 'owner_in_control'
        : state === 'failed'
          ? 'tool_failed'
          : this.#refused);
    return [
      {
        ...{ id: macId(space), source: this.source, space },
        ...{ name: `Mac (${SPACE_NAMES[space] ?? space})`, machine: macId(space), state: is },
        ...{ startsWithinMs: STARTS_WITHIN_MS, size: { ...SCREEN_SIZE } },
        ...(reason === null ? {} : { reason }),
        ...(work === undefined ? {} : { work }),
      },
    ];
  }
  onChange(fn: (c: ComputerInfo) => void): void {
    this.#told.push(fn);
  }

  /** A bot has begun to work there, or has ended. */
  worked(): void {
    if (!this.#isClosed) this.#tell();
  }
  /** The guest that can be reached now. */
  get attempt(): number | null {
    return this.#lost === null ? (this.#there?.id ?? null) : null;
  }

  /** The life of the guest has gone on. */
  look(): void {
    if (this.#isClosed) return;
    const { state, attempt } = this.#p.life();
    this.#forgetsWhatEnded(attempt?.id ?? null);
    const now = state === 'awake' ? (attempt?.id ?? null) : null;
    const before = this.#there?.id ?? null;
    if (now !== before) {
      this.#retry?.cancel();
      this.#captures.drop();
      if (before !== null) this.#p.files.cut('away');
      this.#there = now === null ? null : { id: now };
      // It was there, and its helper is gone: it has a minute to come back, and nobody sees or steers it meanwhile.
      this.#lost = before !== null && state === 'starting' && attempt?.id === before ? 'node_offline' : null;
      // Inside nobody remembers who had it.
      this.#freezeAgain();
    } else if (state !== 'starting' && state !== 'awake') this.#lost = null;
    if (state === 'awake' || state === 'starting') this.#refused = null;
    this.#tell();
    this.#settle();
  }
  /** The screen of a guest ends with it, and what the owner did in one Mac says nothing about another. */
  #forgetsWhatEnded(guest: number | null): void {
    const id = this.list()[0]?.id ?? null;
    const isOther = id !== null && this.#id !== null && id !== this.#id;
    if (isOther) this.#frozen = null;
    if (isOther || (this.#guest !== null && guest !== this.#guest)) {
      this.#isTyped = false;
      this.#owed = null;
    }
    this.#guest = guest;
    this.#id = id ?? this.#id;
  }
  #freezeAgain(): void {
    const there = this.#there;
    if (there === null) return;
    if (this.#owed !== null) {
      void this.#giveBack(there, this.#owed);
      return;
    }
    const frozen = this.#frozen;
    if (frozen !== null)
      void this.#p.node.freeze(there.id, frozen.gen, true).catch((error: unknown) => {
        if (this.#frozen === frozen) this.#lose(there, error);
      });
  }
  /** The gate has accepted hand-back. The guest may still be waiting to hear it. */
  async #giveBack(there: There, owed: HandBack, delay = 1000): Promise<void> {
    const current = (): boolean => !this.#isClosed && this.#there === there && this.#owed === owed;
    if (!current()) return;
    this.#retry?.cancel();
    try {
      await this.#p.node.freeze(there.id, owed.gen, false);
      if (current()) owed.confirmed?.();
    } catch (error) {
      this.#p.log().error('desk.thaw', error);
      if (current())
        this.#retry = this.#p.clock.setTimer(
          delay,
          () => void this.#giveBack(there, owed, Math.min(delay * 2, 30000)),
        );
      return;
    }
    if (!current()) return;
    this.#owed = null;
    this.#tell();
    this.#settle();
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
  #lose(there: There, error: unknown, reason: ErrorCode = lostBy(error)): void {
    this.#p.log().error('desk.view', error);
    if (this.#isClosed || this.#there !== there || this.#lost !== null) return;
    this.#lost = reason;
    this.#captures.drop();
    this.#p.files.cut('away');
    this.#tell();
  }

  // -- Wake and sleep

  async start(
    id: ComputerId,
    by: 'owner' | { runId: string; signal?: AbortSignal; progress?(line: string): void },
  ): Promise<ComputerInfo> {
    const { space } = this.#one(id);
    if (by !== 'owner' && this.#p.hands === undefined) throw handsWait();
    this.#p.wanted(by === 'owner' ? undefined : by.runId);
    // What is still on its way of the time before the loss says nothing about this try.
    if (this.#lost !== null && this.#there !== null) this.#there = { id: this.#there.id };
    this.#lost = null;
    this.#refused = null;
    // The try before may have been the one that was to stop everything inside.
    this.#freezeAgain();
    const answer = await this.#p.life().start(space, false, by === 'owner' ? undefined : by);
    if (!answer.ok) this.#refused = answer.code;
    this.#tell();
    this.#settle();
    if (!answer.ok) throw new XinuError(answer.code, answer.why);
    return this.#one(id);
  }
  async stop(id: ComputerId): Promise<void> {
    this.#one(id);
    const life = this.#p.life();
    if (this.#p.hands?.work !== undefined)
      throw new XinuError('conflict', 'a bot is at work in it; stop it first');
    if (this.#p.files.isBusy) throw new XinuError('conflict', 'a file is on its way; try again in a minute');
    if (!this.#p.isKept()) return life.stop({ owner: true });
    if (life.state === 'starting') throw new XinuError('conflict', 'it is starting; try again in a minute');
    // Who looks holds it awake, and the owner has just said that it may sleep.
    for (const look of this.#looks) look.letGo();
    await life.rest();
  }
  #one(id: ComputerId): ComputerInfo {
    const info = this.list().find((c) => c.id === id);
    if (info === undefined) throw new XinuError('not_found', 'there is no such computer');
    return info;
  }
  #mustBeAwake(id: ComputerId): There {
    this.#one(id);
    if (this.#there === null || this.#lost !== null)
      throw new XinuError('node_offline', "the bot's Mac is not there now");
    return this.#there;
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
    const look: Look = { viewer, want, sink, letGo: this.#p.life().hold(), capture: null };
    this.#looks.add(look);
    this.#settle();
    return {
      want: (w) => {
        isWhole(w);
        const isSame = JSON.stringify(w) === JSON.stringify(look.want);
        look.want = w;
        if (!isSame) this.#captures.changed(look);
      },
      keyframe: () => this.#captures.keyframe(look),
      close: () => this.#end(look),
    };
  }
  /** While the owner has it only they see it. The view judges that too; here nothing is drawn for anybody else. */
  #maySee({ viewer }: Look): boolean {
    return this.#owed === null && (this.#frozen === null || this.#frozen.keep === viewer.deviceId);
  }
  /** Opens and closes what follows from who has it. */
  #settle(): void {
    for (const look of this.#looks)
      if (this.#maySee(look)) this.#captures.begin(look);
      else this.#captures.end(look);
  }
  #end(look: Look): void {
    if (!this.#looks.delete(look)) return;
    look.letGo();
    this.#captures.end(look);
  }

  /** A picture from Xinu Host. False: nobody looks through this capture any more, so it ends. */
  frame(p: HelperParams['daemon.mac_frame']): boolean {
    const capture = this.#captures.find(p.attempt, p.look);
    if (capture === null) return false;
    const picture = this.#p.node.picture(p);
    if (picture === null) {
      this.#p.log().info('desk.no_picture', { characters: p.data.length });
      return true;
    }
    // One that nobody may see says too that there are pictures.
    this.#captures.shown(capture);
    const isHolder = this.#frozen !== null;
    // Where a secret is being typed nobody looks but the one who types it (rule 30).
    if (picture.isSecret === true && !isHolder) return true;
    // While nobody inside can say, it counts as one with a secret, and says so to the one in control too.
    const isSecret = picture.isSecret ?? true;
    capture.look.sink(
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

  /** The gate can open before the helper has confirmed hand-back. Neither account may act in that gap. */
  get isFrozen(): boolean {
    return this.#frozen !== null || this.#owed !== null;
  }

  async freeze(id: ComputerId, gen: number, keep: Viewer | null): Promise<void> {
    this.#one(id);
    this.#frozen = { gen, keep: keep?.deviceId ?? null };
    this.#retry?.cancel();
    this.#owed = null;
    this.#tell();
    // After a start of the daemon nobody knows any more what the owner did.
    if (keep === null) this.#isTyped = true;
    this.#p.files.cut('owner');
    this.#settle();
    if (this.#there !== null) await this.#p.node.freeze(this.#there.id, gen, true);
  }
  async thaw(id: ComputerId, gen: number, confirmed?: () => void): Promise<void> {
    this.#one(id);
    // After a daemon restart only the gate remembers the outstanding hand-back.
    if (this.#frozen === null ? confirmed === undefined : this.#frozen.gen > gen) return;
    this.#frozen = null;
    this.#isTyped = false;
    this.#owed = { gen, ...(confirmed === undefined ? {} : { confirmed }) };
    this.#tell();
    this.#settle();
    if (this.#there === null) return;
    await this.#giveBack(this.#there, this.#owed);
  }
  /** The screen of a Mac has no part that could be given alone, so every take of it is signed (rule 25). */
  allowed(): boolean {
    return false;
  }
  scopeKey(): null {
    return null;
  }

  async input(id: ComputerId, e: InputEvent): Promise<void> {
    const there = this.#mustBeAwake(id);
    if (this.#frozen?.keep == null) throw new XinuError('stale_control', 'nobody has taken this computer');
    if (e.kind === 'text' || (e.kind === 'key' && e.down)) this.#isTyped = true;
    await this.#answered(there, this.#p.node.input(there.id, e));
  }
  /** Xinu Host holds the keys, so it lets go of them also while nobody inside answers. A rest and an end do it by themselves. */
  async releaseAll(id: ComputerId): Promise<void> {
    this.#one(id);
    const { state, attempt } = this.#p.life();
    if (attempt === null || (state !== 'awake' && state !== 'starting')) return;
    const there = this.#there;
    const call = this.#p.node.releaseAll(attempt.id);
    await (there?.id === attempt.id ? this.#answered(there, call) : call);
  }
  async lookCheck(id: ComputerId): Promise<LookCheck> {
    const there = this.#mustBeAwake(id);
    const { isSecret, hasOwnerApps } = await this.#answered(there, this.#p.node.left(there.id));
    const isUnknown = isSecret === null || hasOwnerApps === null;
    const why: LookCheck['why'] = [
      // What stands half-filled in the window of an app nobody can see, so whatever was typed counts as such.
      ...(this.#isTyped || isUnknown ? (['filled_field'] as const) : []),
      ...(isSecret === true ? (['password_field'] as const) : []),
      ...(hasOwnerApps === true ? (['owner_tab'] as const) : []),
    ];
    return { ok: why.length === 0, why };
  }
  /**
   * It rests, or nobody inside answers: its screen stands there still, and nobody can say what is on it. So the owner is
   * asked, whatever was typed. With the guest its screen has gone.
   */
  leftOver(): LookCheck {
    return this.#p.life().attempt === null ? { ok: true, why: [] } : { ok: false, why: ['filled_field'] };
  }
  async closeOwnerItems(id: ComputerId): Promise<void> {
    const there = this.#mustBeAwake(id);
    await this.#answered(there, this.#p.node.closeOwnerItems(there.id));
  }
  async note(id: ComputerId, fromGen: number): Promise<ChangeNote> {
    const there = this.#mustBeAwake(id);
    const names = await this.#answered(there, this.#p.node.note(there.id));
    return { fromGen, toGen: this.#frozen?.gen ?? fromGen, ...names };
  }
  /** Who says nothing for ten seconds is not there (rule 33). */
  async #answered<T>(there: There, call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (error) {
      if (isSilence(error)) this.#lose(there, error);
      throw error;
    }
  }
}
