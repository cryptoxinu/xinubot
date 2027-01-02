import type {
  HouseActOutcome,
  HouseBefore,
  HouseSetting,
  HouseState,
  JsonObject,
  OwnerSigned,
} from '@xinu/proto';
import type { State } from '@xinu/proto/house';
import { quietUntil } from '../attention/quiet.ts';
import { XinuError } from '../errors.ts';
import type { UpRecord } from '../host/up.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { type MakerAct, type MakerDone, wayOf, whyStopped } from './accounts.ts';
import { noteTried, setReach } from './adopting.ts';
import { classOf, needsItsWord } from './classes.ts';
import type { Keeper } from './keeper.ts';
import {
  type Ability,
  LIGHT,
  type Value,
  asTold,
  favouriteIn,
  isAct,
  isFailure,
  isPassing,
  isUndoneBy,
  isWhatWasAsked,
  loudestOf,
  mediaBefore,
  stateOf,
} from './model.ts';
import { isOrdered, levelOf } from './ordered.ts';
import { type CutOff, type End, Results, putBack, recoverActs } from './results.ts';
import { type PartRow, readPart } from './rows.ts';
import type { Setting } from './settings.ts';
import { Silences } from './silences.ts';
import type { Press } from './rules/types.ts';
import type { News } from './rules/when.ts';
import { Turns } from './turns.ts';
import {
  changedPart,
  dropState,
  filledIn,
  isNeverLeftOut,
  isSameValue,
  isUsable,
  newsOf,
  writeLog,
  writeState,
} from './values.ts';
import { type Ceiling, byNight, clipped, stepIn, stepped, volumeIn } from './volume.ts';
import {
  NOT_HOME,
  NOT_KNOWN_YET,
  RECONNECTING,
  TOO_MANY,
  type Wish,
  didNot,
  isAsked,
  isMissed,
  isNeverOpened,
  notByProgram,
  partName,
  refusal,
  replaced,
  sayWhat,
  showsOnly,
  tryFirst,
} from './words.ts';

/** A tile waits this long for the device, and then goes back (rule 19). */
export const CONFIRM_MS = 3_000;
/** What has a motor takes its time: a lock, a blind, a door, a valve. */
export const SLOW_MS = 30_000;
/** What was opened has to say so within this, else the owner is told to look (rule 61). One that moves gets its time. */
export const OPENS_MS = 10_000;
/**
 * A thing at home that has a program of its own (R-631): it is listened for, its program may have to start, and all of it once
 * more when that took long. A start was measured at 0.7 seconds on GitHub's Mac, and here it may take more than two.
 */
const NEAR_MS = 6_000;
/** A program of a bot is run some times for one act (rule 93). Its sheet says that this way is slower. */
const BUILT_MS = 5_000;
/** Something that the owner has saved is looked up, put in the queue and gone to before it begins: several requests, one by one. */
const SAVED_MS = 15_000;
/** What the program does not get of it: its answer has to be here before the wait is over. */
const REST_MS = 300;
/** A word that comes after the wait still says how an act ended that the device had taken, for so long. Later it can be anybody's. */
const LATE_MS = 10 * 60_000;
/** What one act moves besides comes within this: a lamp that is switched on tells its level too. */
const FOLLOWS_MS = 3_000;
/** What a part that cannot tell by itself last said is old after this. A screen that opens has it read (rule 21). */
const OLD_MS = 60_000;
/** A rule has what cannot tell by itself asked every 5 minutes. What was read longer ago turned nobody knows when. */
const SELDOM_MS = 6 * 60_000;
/** A maker that has taken an act may tell the old value of the thing for so long. */
const SETTLES_MS = 2_000;
/** The log of the house keeps the numbers of a part this often at most. */
const NUMBERS_MS = 15 * 60_000;
const STEADY: readonly Ability[] = ['power', 'lock', 'mode'];
const MINUTE = 60_000;
/** A tap that comes so much later than a newer one of the same finger is out of order. A clock that was set back is not. */
const OVERTAKEN_MS = 60_000;
/** For bots and rules (R-478, point 6). The owner's own finger is not counted. */
const MOST = { part: 30, house: 120 } as const;

/** Who did it: `you:<device>`, `bot:<run>`, `rule:<occurrence>`; told by a device, `switch` or `maker`. */
export type Cause = `you:${string}` | `bot:${string}` | `rule:${string}` | 'you' | 'switch' | 'maker';
/** The owner did it, by a tap or by words that code read. */
const isHis = (cause: Cause): boolean => cause.startsWith('you');

export interface Target {
  part: string;
  ability: Ability;
  value: Value;
  /** Only for when it is on: it does not switch a lamp on. */
  quiet?: true;
  /** What the owner has signed for this one act (R-477). It goes with it to whoever speaks with the thing. */
  authority?: OwnerSigned;
  /** Of a rule: the text that they signed, in which the program at home reads what it may open (R-709). */
  sheet?: string;
  /** Undo restores volume only in the confirmed group. A speaker reference means together, null means alone. */
  requireGroup?: string | null;
  /** A volume that is set only while the speaker still stands at this one: another hand counts more than "Undo". */
  onlyAt?: number;
}
/** One of the acts that were asked for together. Its `row` is that of the log, whose end is still to come. */
export interface Step {
  target: Target;
  outcome: HouseActOutcome | null;
  row: number | null;
  /** Of a speaker: the volume above which it is not set. */
  ceiling?: Ceiling;
  /** More was asked for, and `target` has what was asked of it instead. */
  isCut?: true;
}
export interface Started {
  /** What is known at once, by part. */
  outcomes: HouseActOutcome[];
  rows: { id: number; part: string }[];
  /** All that was asked for, in its order. */
  steps: Step[];
  /** All that could be seen of the parts before, for "Undo". */
  before: HouseBefore[];
  /** Those that were turned down on the way, and to what. "Undo" gives them back what they had, also where they only play along. */
  lowered: Map<string, number>;
}
interface Pending extends Target, Wish {
  id: number;
  /** What it is asked to be, in the form in which it is told. */
  to: Value;
  /** Of a speaker: the volume above which this does not set it. */
  most?: number;
  /** Then those that play along are held down as well. */
  isNight?: true;
  isOrdered?: true;
  /** What it was started with. */
  started: Started;
  /** What else came of it, for when it is confirmed. */
  note?: string;
  /** The same for all the speakers of a maker asked for Next together. */
  request?: object;
  /** What the part was before the first of the acts that overlap. */
  before: HouseState | undefined;
  cause: Cause;
  /** So long it has, from the moment when it goes out. */
  waitMs: number;
  timer: { cancel(): void };
  /** The way that it went. What comes back says nothing of another one that the owner has signed since. */
  way: string;
  /** When the device has said yes. Then its silence is no sign that it is gone, and what it is counts from there. */
  heardAt?: number;
  /** A recovery was observed after a jam, while the acknowledgement was still in flight. */
  recovered?: true;
  over?: number;
}
type Answer = Pick<MakerDone, 'result' | 'at' | 'words'> & {
  isUnasked?: true;
  lowered?: readonly { part: string; from: number; to: number }[];
};

/** What the house says when it cannot do a thing now. It is no fault of ours, so no log speaks of it. */
const AWAY = { away: NOT_HOME, unsure: NOT_KNOWN_YET, lost: RECONNECTING } as const;
const EXPECTED: ReadonlySet<string> = new Set(['house_no_answer', 'house_away', 'house_refused']);

const key = (part: string, ability: string): string => `${part}|${ability}`;
const waitOf = ({ kind, via, limits, built }: PartRow, ability: Ability, value: Value): number => {
  if (built === true) return BUILT_MS;
  if (classOf(kind, ability, value, limits) === 'guarded') return OPENS_MS;
  if (ability === 'media' && favouriteIn(value) !== undefined) return SAVED_MS;
  if (ability === 'lock' || ability === 'cover' || kind === 'valve') return SLOW_MS;
  return via?.isNear === true ? NEAR_MS : CONFIRM_MS;
};

/** `since`: when it had last been heard. 0: nobody knows. */
export interface HeardAgain {
  part: string;
  ability: Ability;
  value: Value;
  at: number;
  since: number;
}
export type SameReading = Pick<News, 'part' | 'ability' | 'value' | 'at' | 'since' | 'resumed'>;
export interface ActsOptions {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  /** Rejects when what speaks with the thing is not there. `also`: what is so now beside what was asked. */
  send: (m: MakerAct) => Promise<Answer & { also?: readonly Setting[] }>;
  /** Something of a part is another than it was. For who looks at it now; what is stored is an event. */
  moved: (part: string) => void;
  /** The first word of a thing after a silence, in the transaction that writes it. */
  again?: (t: Tx, a: HeardAgain) => void;
  /** When the server was last away. */
  up: () => Pick<UpRecord, 'known'> | null;
  /** Of a house elsewhere: whether its things are reached now, and else why not, in one sentence. */
  far?: (home: string) => Far | undefined;
}
export interface Far {
  reach: Keeper['reach'];
  words: string;
}

/** Switches things, and keeps what they are: each value with its age, who said it, and who made it so. */
export class Acts {
  readonly #o: ActsOptions;
  readonly #results: Results;
  /** The newest act on each value. Only that one settles it. */
  readonly #pending = new Map<string, Pending>();
  /** Acts on a speaker beside which another one was asked that does not undo them. Each ends by its own answer. */
  readonly #beside = new Set<Pending>();
  /** Given up on, and still not known. */
  readonly #late = new Map<string, Pending>();
  /** Written and not yet sent: the change that wrote them has only just committed. */
  readonly #unsent = new Set<number>();
  readonly #recent = new Map<string, Pick<Pending, 'cause' | 'ability' | 'value'> & { at: number }>();
  /** The latest tap of each kind that can replace another, by the device's own clock. */
  readonly #taps = new Map<string, { value: Value; at: number }[]>();
  /** When a thing last said each value, also one that it had before. A state keeps since when it is so. */
  readonly #heard = new Map<string, number>();
  /** Parts whose device nobody has listened to since: what they told before is old until each of them says it anew. */
  readonly #awaited = new Set<string>();
  /** What a speaker said last, with what it has left out since. */
  readonly #sounded = new Map<string, Value>();
  /** When a number of a part was last put in the log, and who moved it. */
  readonly #noted = new Map<string, { at: number; cause: Cause }>();
  readonly #turns: Turns;
  readonly #silences: Silences;
  #counted: { part: string; at: number }[] = [];
  #onLate: (t: Tx, row: number) => void = () => undefined;
  #onNews: (t: Tx, n: News) => void = () => undefined;
  #onAsBefore: (t: Tx, a: SameReading) => void = () => undefined;

  constructor(o: ActsOptions) {
    this.#o = o;
    this.#results = new Results(o);
    this.#turns = new Turns(o);
    this.#silences = new Silences(o);
  }

  /** Called when a device has said after all, once its wait was over, that an act was done. */
  onLate(fn: (t: Tx, row: number) => void): void {
    this.#onLate = fn;
  }

  /** Called in the transaction that writes it when a part has become something else, whoever made it so, or was pressed. */
  onNews(fn: (t: Tx, n: News) => void): void {
    this.#onNews = fn;
  }

  /** Called in the transaction of each end of an act, and once more when the device says late that it was done. */
  onEnd(fn: (t: Tx, row: number) => void): void {
    this.#results.onEnd(fn);
  }
  /** The same of a part whose first word after a silence is that it is as it was. */
  onAsBefore(fn: (t: Tx, a: SameReading) => void): void {
    this.#onAsBefore = fn;
  }

  /**
   * Writes what is wanted, in the transaction of the caller, and sends it when that has committed. Nothing is sent for a
   * change that was taken back. Throws for a part or a value that cannot be; what may not be done is an outcome. What
   * the rows say of a part is never an answer: it is asked, also when it seems to be so already.
   */
  start(
    t: Tx,
    targets: readonly Target[],
    o: { cause: Cause; reach: Keeper['reach']; tTap?: number },
  ): Started {
    const now = this.#o.clock.now();
    const started: Started = { outcomes: [], rows: [], steps: [], before: [], lowered: new Map() };
    const ordered = isOrdered(t, o.cause);
    const sends: Pending[] = [];
    const request = {};
    for (const asked of targets) {
      const { part: id, ability } = asked;
      const part = readPart(t, id);
      if (part === null) throw new XinuError('invalid_argument', 'no such part in the house');
      if (!part.abilities.includes(ability) || !isAct(ability, asked.value, part.limits))
        throw new XinuError('invalid_argument', `${part.kind} takes no such value for ${ability}`);
      const most = ability === 'media' ? this.#ceilingOf(t, part, asked.value, ordered) : undefined;
      const { value, isCut } = clipped(asked.value, most);
      const authority = asked.authority ?? standingFor(part, { ability, value }, o.cause);
      const target: Target = { ...asked, value, ...(authority === undefined ? {} : { authority }) };
      const cut = {
        ...(most === undefined ? {} : { ceiling: most }),
        ...(isCut ? { isCut: true as const } : {}),
      };
      const why = this.#isOldTap(target, o)
        ? { result: 'replaced' as const, words: replaced(partName(part)) }
        : this.#whyNot(part, target, { ...o, ordered });
      if (why !== null) {
        const outcome = { part: part.id, at: now, ...why };
        started.outcomes.push(outcome);
        started.steps.push({ target, outcome, row: null, ...cut });
        continue;
      }
      this.#remember(started, part, target, most);
      const was =
        sends.findLast((p) => p.part === id && p.ability === ability) ?? this.#pending.get(key(id, ability));
      if (was !== undefined && this.#isSame(was, target)) {
        started.rows.push({ id: was.id, part: id });
        started.steps.push({ target, outcome: null, row: was.id, ...cut });
        continue;
      }
      const before = was === undefined || was.isWatched ? stateOf(part.state, ability) : was.before;
      const isWatched = needsItsWord(part.kind, ability, value, part.limits);
      this.#turns.flush(t, id);
      // What goes on beside it counts already for where this one leads.
      const isMore = was !== undefined && !isUndoneBy(ability, was.value, value);
      const from = isMore ? stateOf(part.state, ability)?.value : before?.value;
      const to = asTold(ability, afterStep(value, from, most?.volume), from);
      const row = writeLog(t, {
        ...{ part: id, ability, from: before?.value ?? null, to, cause: o.cause, result: 'sent', at: now },
        ...{ ...(o.tTap === undefined ? {} : { tTap: o.tTap }), tIn: now },
      });
      // What closes a way or shuts a thing off is never taken for done: what it last said of itself stays.
      if (!isWatched) writeState(t, id, { ability, value: to, at: now, source: 'assumed' });
      else if (was?.isWatched === false) putBack(t, id, ability, was.before);
      this.#changed(t, id);
      started.rows.push({ id: row, part: id });
      started.steps.push({ target, outcome: null, row, ...cut });
      sends.push({
        ...{ ...target, id: row, to, before, name: partName(part), kind: part.kind, cause: o.cause },
        ...{ isWatched, way: wayOf(t, part), waitMs: waitOf(part, ability, value) },
        ...(part.via !== undefined && ability === 'media' && value === 'next' ? { request } : {}),
        ...(most === undefined ? {} : { most: most.volume }),
        ...(most?.isNight === undefined ? {} : { isNight: most.isNight }),
        ...(ordered ? { isOrdered: true as const } : {}),
        started,
        timer: { cancel: () => undefined },
      });
    }
    // After the commit: the rows say then whether it was one.
    for (const p of sends) this.#unsent.add(p.id);
    if (sends.length > 0) queueMicrotask(() => this.#afterCommit(sends));
    return started;
  }

  /**
   * What a speaker is not set above: what the owner allows, and by night half of it for what they did not order. A number
   * that they name counts as it is, and so do "louder" and "quieter": undefined. What they only start keeps the volume
   * that they gave it.
   */
  #ceilingOf(t: Tx, part: PartRow, value: Value, ordered: boolean): Ceiling | undefined {
    const volume = loudestOf(part.limits);
    if (!ordered)
      return quietUntil(t, this.#o.clock.now()) === null
        ? { volume }
        : { volume: byNight(volume), isNight: true };
    if (volumeIn(value) !== undefined || stepIn(value) !== 0) return undefined;
    return { volume: Math.max(volume, levelOf(t, part.id)) };
  }

  /** A late tap loses only to one that undoes it. Every step and every Next counts. */
  #isOldTap({ part, ability, value }: Target, { cause, tTap }: { cause: Cause; tTap?: number }): boolean {
    if (tTap === undefined || isPassing(ability, value)) return false;
    const who = key(cause, part);
    const taps = this.#taps.get(who) ?? [];
    const last = taps.find((tap) => isUndoneBy(ability, value, tap.value));
    if (last !== undefined && tTap < last.at && last.at - tTap < OVERTAKEN_MS) return true;
    this.#taps.set(who, [...taps.filter((tap) => tap !== last), { value, at: tTap }]);
    return false;
  }

  #whyNot(
    part: PartRow,
    { ability, value, authority }: Target,
    o: { cause: Cause; reach: Keeper['reach']; ordered: boolean },
  ): { result: 'refused' | 'away'; words: string } | null {
    if (part.limits.missed === true) return { result: 'refused', words: isMissed(part.name) };
    if (part.limits.unsaid === true) return { result: 'refused', words: sayWhat(part.name) };
    if (part.built === true && classOf(part.kind, ability, value, part.limits) === 'guarded')
      return { result: 'refused', words: notByProgram(part.name) };
    // A bot and a rule have their own word for it only where the owner has signed "Always".
    if (classOf(part.kind, ability, value, part.limits) === 'guarded' && authority === undefined) {
      // An unsigned tap can ask for a signature when the Mac returns. It can never open the door.
      if (
        part.kind === 'lock' &&
        ability === 'lock' &&
        value === 'unlocked' &&
        part.home !== undefined &&
        part.choice !== 'never' &&
        part.limits.tellsOnly?.includes(ability) !== true &&
        o.cause.startsWith('you:')
      ) {
        const far = this.#o.far?.(part.home);
        if (far?.reach === 'away') return { result: 'away', words: far.words };
      }
      const isNever = part.choice === 'never' && !isHis(o.cause);
      return { result: 'refused', words: isNever ? isNeverOpened(part.name) : refusal(part.kind) };
    }
    if (part.limits.tellsOnly?.includes(ability) === true)
      return { result: 'refused', words: showsOnly(part.kind) };
    const stopped = whyStopped(part);
    if (stopped !== null) return { result: 'refused', words: stopped };
    // What the owner orders, or a rule of theirs does, is done, and shows by itself whether the way to it works.
    if (part.untried === true && !o.ordered && !o.cause.startsWith('rule:'))
      return { result: 'refused', words: tryFirst(part.name) };
    // The account of a maker is reached from anywhere, and one thing at home by a program that starts when it is asked for.
    const isCut = part.via === undefined || (part.via.isNear === true && o.reach !== 'lost');
    const far = part.home === undefined ? undefined : this.#o.far?.(part.home);
    const reach = part.home === undefined ? o.reach : (far?.reach ?? 'lost');
    if (reach !== 'here' && isCut) return { result: 'away', words: far?.words ?? AWAY[reach] };
    return this.#mayDo(o.cause, part.id) ? null : { result: 'refused', words: TOO_MANY };
  }

  /** Of a lamp all that can be seen of it: what is set back is the light, and not one number of it. */
  #remember(started: Started, part: PartRow, { ability, value }: Target, most?: Ceiling): void {
    const seen = LIGHT.includes(ability) ? LIGHT.filter((a) => part.abilities.includes(a)) : [ability];
    for (const a of seen) {
      const state = this.#pending.get(key(part.id, a))?.before ?? stateOf(part.state, a);
      // Nothing is set back to what was not known.
      if (state === undefined || state.value === null || state.source === 'assumed') continue;
      // Of a speaker that part alone which this act moves: somebody else may turn the volume meanwhile.
      const was = a === 'media' ? mediaBefore(value, state.value, most?.volume) : state.value;
      if (was === null) continue;
      if (started.before.some((b) => b.part === part.id && b.ability === a)) continue;
      started.before.push({
        ...{ part: part.id, ability: a, value: was },
        ...(this.isOld(part, state) ? { at: this.#heardAt(part, state) } : {}),
      });
    }
  }

  /**
   * Whether what was read of a part may be of before something that was asked of it, when the reading began at `since`. Of
   * an act that is under way only what was read after the device had taken it says that it is done. `lagsMs`: for so long
   * after an act who was asked may still tell what was before it. A thing that is asked itself does not.
   */
  isOvertaken(part: string, ability: Ability, since: number, lagsMs = SETTLES_MS): boolean {
    const isOlder = (p: Pending): boolean => p.heardAt === undefined || since < p.heardAt;
    const own = this.#pending.get(key(part, ability));
    if (own !== undefined) return isOlder(own);
    const late = this.#late.get(key(part, ability));
    if (late?.heardAt !== undefined && since < late.heardAt) return true;
    const others = this.#underWay.filter((p) => p.part === part);
    if (others.length > 0) return others.some(isOlder);
    return (this.#recent.get(part)?.at ?? -Infinity) >= since - lagsMs;
  }

  /** The server has just started, and nobody has listened to these for as long as it was down, or longer. */
  begins(parts: readonly Pick<PartRow, 'id' | 'reach' | 'since'>[]): void {
    for (const { id, reach, since } of parts)
      this.#silences.starts(id, reach === 'no_answer' || reach === 'away' ? since : null);
  }
  /** From `from` on nobody listens to these. */
  fallSilent(parts: readonly string[], from: number): void {
    for (const part of parts) this.#silences.begins(part, from);
  }
  /** They can be heard again. */
  areBack(parts: readonly string[]): void {
    for (const part of parts) this.#silences.ends(part);
  }

  awaitsReading(part: string, ability: Ability): boolean {
    return this.#silences.awaitsReading(part, ability);
  }

  /** Whether what a part last said is of before the program began to listen to its device. */
  isAwaited = (part: string): boolean => this.#awaited.has(part);
  /** Says of these parts whether that is so. True when it is another than it was. */
  awaits(parts: readonly string[], isAwaited: boolean): boolean {
    const others = parts.filter((p) => this.#awaited.has(p) !== isAwaited);
    for (const p of others) if (!this.#awaited.delete(p)) this.#awaited.add(p);
    return others.length > 0;
  }
  /** Writes the turns of these parts that were kept back, for whoever asks the log what became of them. */
  noteTurns(t: Tx, parts: readonly string[]): void {
    for (const part of parts) this.#turns.flush(t, part);
  }
  /** Whether an act on this value is under way. */
  isAsked = (part: string, ability: Ability): boolean => this.#pending.has(key(part, ability));

  /** Whether a thing may be another by now: it cannot tell by itself, and has not been asked for a while. */
  isOld = (part: Pick<PartRow, 'id' | 'tells'>, state: HouseState): boolean =>
    !part.tells && this.#heardAt(part, state) <= this.#o.clock.now() - OLD_MS;
  /** Whether a part has said itself, after `since`, that it is as it was asked to be, whoever made it so. */
  hasSaid(part: PartRow, { ability, value }: Pick<Target, 'ability' | 'value'>, since: number): boolean {
    const state = stateOf(part.state, ability);
    if (state === undefined || state.source === 'assumed') return false;
    return isWhatWasAsked(ability, value, state.value) && this.#heardAt(part, state) > since;
  }
  #heardAt = ({ id }: Pick<PartRow, 'id'>, { ability, at }: HouseState): number =>
    Math.max(at, this.#heard.get(key(id, ability)) ?? 0);

  get #underWay(): Pending[] {
    return [...this.#pending.values(), ...this.#beside];
  }

  /** A volume tap can be in front of a join or separation that still awaits the speaker's word. */
  isGrouping(part: string): boolean {
    return this.#underWay.some(
      (p) => p.part === part && p.ability === 'media' && isUndoneBy('media', p.value, 'alone'),
    );
  }

  /**
   * The same again, while it is under way and nothing else was asked of the part since: it is one act. The next title and a
   * step are over once they are done, so twice is two of them.
   */
  #isSame(was: Pending, { ability, value, quiet, requireGroup }: Target): boolean {
    if (isPassing(ability, value) || was.requireGroup !== requireGroup) return false;
    if (JSON.stringify(was.value) !== JSON.stringify(value) || was.quiet !== quiet) return false;
    return ![...this.#pending.values()].some((p) => p.part === was.part && p.id > was.id);
  }

  #mayDo(cause: Cause, part: string): boolean {
    if (isHis(cause)) return true;
    const now = this.#o.clock.now();
    this.#counted = this.#counted.filter((c) => now - c.at < MINUTE);
    if (this.#counted.length >= MOST.house) return false;
    if (this.#counted.filter((c) => c.part === part).length >= MOST.part) return false;
    this.#counted.push({ part, at: now });
    return true;
  }

  #afterCommit(sends: readonly Pending[]): void {
    for (const p of sends) this.#unsent.delete(p.id);
    const there = this.#o
      .store()
      .readTx((r) =>
        sends.filter((p) => r.prepare('SELECT 1 AS n FROM house_log WHERE id = ?').get([p.id]) !== undefined),
      );
    for (const p of there) {
      const at = key(p.part, p.ability);
      const older = this.#pending.get(at);
      if (older !== undefined) this.#beside.add(older);
      // The newer wish is the one that counts. What became of one that it undoes nobody will know.
      for (const q of [...this.#beside].filter((x) => key(x.part, x.ability) === at))
        if (isUndoneBy(p.ability, q.value, p.value)) {
          this.#beside.delete(q);
          this.#o.store().tx((t) => this.#endIn(t, q, 'replaced'));
        }
      this.#pending.set(at, p);
      this.#late.delete(at);
      const { cause, ability, value } = p;
      this.#recent.set(p.part, { cause, ability, value, at: this.#o.clock.now() });
      // A number that a hand sets after it is news, however soon it comes after the one before.
      this.#noted.delete(p.part);
      this.#wait(p);
      if (p.isWatched) this.#o.moved(p.part);
      void this.#send(p);
    }
  }
  #wait(p: Pending, ms = p.waitMs): void {
    p.timer.cancel();
    p.timer = this.#o.clock.setTimer(ms, () => this.#settle(p, 'no_answer'));
  }

  async #send(p: Pending): Promise<void> {
    this.#o.store().tx((t) => {
      const now = this.#o.clock.now();
      t.prepare('UPDATE house_log SET t_out = ? WHERE id = ? AND t_out IS NULL').run([now, p.id]);
    });
    let result: Answer['result'];
    let at: number;
    let why: string | undefined;
    let also: readonly Setting[] = [];
    let lowered: Answer['lowered'];
    let isUnasked: Answer['isUnasked'];
    try {
      const { part, ability, value, quiet, most, isNight, isOrdered: ordered, authority, sheet } = p;
      const deadlineMs = p.waitMs - REST_MS;
      ({
        result,
        at,
        also = [],
        words: why,
        lowered,
        isUnasked,
      } = await this.#o.send({
        ...{ part, ability, value, deadlineMs },
        ...(p.request === undefined ? {} : { request: p.request }),
        ...(p.requireGroup === undefined ? {} : { requireGroup: p.requireGroup }),
        ...(p.onlyAt === undefined ? {} : { onlyAt: p.onlyAt }),
        ...(quiet === undefined ? {} : { quiet }),
        ...(authority === undefined ? {} : { authority }),
        ...(sheet === undefined ? {} : { sheet }),
        ...(most === undefined ? {} : { most }),
        ...(isNight === undefined ? {} : { isNight }),
        ...(ordered === undefined ? {} : { isOrdered: ordered }),
        ...(p.cause.startsWith('rule:') ? { isRule: true as const } : {}),
      }));
    } catch (e) {
      if (!(e instanceof XinuError) || !EXPECTED.has(e.code)) this.#o.log().error('house.act_failed', e);
      result = e instanceof XinuError && e.code === 'house_refused' ? 'refused' : 'no_answer';
      at = this.#o.clock.now();
    }
    // 'sent': the device has it and has not said what it is now. Its own word settles it, or the time.
    const k = key(p.part, p.ability);
    const newer = this.#beside.has(p) ? this.#pending.get(k) : undefined;
    for (const l of lowered ?? []) noteLowered(p, l);
    if (why !== undefined) p.note = why;
    // The thing was never asked, so it may be asked again.
    if (isUnasked === true)
      this.#o.store().tx((t) => t.prepare('UPDATE house_log SET t_out = NULL WHERE id = ?').run([p.id]));
    if (p.recovered && this.#late.get(k) === p && (result === 'sent' || result === 'confirmed')) {
      // The observation already updated the tile and rules. Only settle this order, never replay the state.
      p.heardAt = at;
      this.#late.delete(k);
      this.#o.store().tx((t) => {
        const part = readPart(t, p.part);
        if (part === null) return;
        if (this.#isDoneBy(p)) this.#noteTried(t, p, part);
        this.#endIn(t, p, 'confirmed');
        this.#onLate(t, p.id);
      });
    } else if (result === 'sent') p.heardAt = at;
    else this.#settle(p, result, why);
    const now = this.#o.clock.now();
    if (also.length > 0)
      this.#o.store().tx((t) => {
        for (const s of also) {
          const state = { ...s, part: p.part, at: now, source: 'set' as const };
          // The older act saw where the next one starts, even if that happens to match its goal.
          if (newer !== undefined && s.ability === p.ability) {
            if (isUsable(state)) newer.before = state;
          } else if (!wasAskedLater(t, p, s.ability)) this.told(t, state);
        }
      });
  }

  #settle(p: Pending, result: End, why?: string): void {
    if (this.#pending.get(key(p.part, p.ability)) !== p && !this.#beside.has(p)) return;
    this.#o.store().tx((t) => this.#settleIn(t, p, result, why));
  }
  #settleIn(t: Tx, p: Pending, result: End, why?: string): void {
    if (this.#beside.delete(p)) return this.#settleBeside(t, p, result, why);
    this.#pending.delete(key(p.part, p.ability));
    const now = this.#o.clock.now();
    const part = readPart(t, p.part);
    const state = part === null ? undefined : stateOf(part.state, p.ability);
    if (part !== null) {
      const { ability, to } = p;
      if (result === 'confirmed') this.#noteTried(t, p, part);
      if (result === 'confirmed') this.#awaited.delete(p.part);
      if (result === 'confirmed') this.#silences.heard(p.part, ability, part.tells);
      if (p.isWatched || state?.source === 'assumed') {
        if (result === 'confirmed') this.#write(t, p.part, { ability, value: to, at: now, source: 'set' });
        else if (!p.isWatched) putBack(t, p.part, ability, p.before);
      }
      if (result === 'confirmed') setReach(t, part.device, 'ok', now, true);
      // Somebody relies on this one, and nobody knows whether it was done, whatever it answers from now on.
      else if (result === 'no_answer' && p.isWatched) setReach(t, part.device, 'unconfirmed', now);
      else if (result === 'no_answer' && p.heardAt === undefined && p.quiet !== true)
        setReach(t, part.device, 'no_answer', now);
      this.#changed(t, p.part);
      if (result === 'confirmed') this.#tellDone(t, p, p.before?.value, to, now);
    }
    if (result === 'no_answer') this.#late.set(key(p.part, p.ability), { ...p, over: now });
    this.#endIn(t, p, result, why);
  }
  /** What the part is now the newer act says, and what it was before that one is what became of this. */
  #settleBeside(t: Tx, p: Pending, result: End, why?: string): void {
    const now = this.#o.clock.now();
    const newer = this.#pending.get(key(p.part, p.ability));
    const part = readPart(t, p.part);
    if (part !== null && result === 'confirmed') {
      this.#noteTried(t, p, part);
      setReach(t, part.device, 'ok', now, true);
      if (newer !== undefined) newer.before = { ability: p.ability, value: p.to, at: now, source: 'set' };
      this.#tellDone(t, p, p.before?.value, p.to, now);
    } else if (part !== null && result === 'no_answer' && p.heardAt === undefined)
      setReach(t, part.device, 'no_answer', now);
    this.#changed(t, p.part);
    this.#endIn(t, p, result, why);
  }
  /** `value`: what the part is now that the device has said so. */
  #tellDone(t: Tx, p: Pending, before: Value | undefined, value: Value, at: number): void {
    const { part, ability, cause, id: row } = p;
    this.#onNews(t, { part, ability, before, value, cause, at, row });
  }
  /** An act was done, and by the way that is in force now. */
  #noteTried(t: Tx, p: Pending, part: PartRow): void {
    if (part.untried !== true || part.via === undefined || wayOf(t, part) !== p.way) return;
    for (const id of noteTried(t, part.via.account, this.#o.clock.now())) this.#changed(t, id);
  }
  /**
   * What is read of a thing shows that an act was done only when its maker had taken it, and when the thing was seen to be
   * something else before. After an act that failed or that nobody answered it was another hand.
   */
  #isDoneBy(p: Pending): boolean {
    return (
      p.heardAt !== undefined && p.before !== undefined && !isWhatWasAsked(p.ability, p.value, p.before.value)
    );
  }
  #endIn(t: Tx, p: Pending, result: End, why?: string): void {
    p.timer.cancel();
    const words = why ?? (result === 'confirmed' ? p.note : undefined) ?? didNot(p, result, p.quiet === true);
    const at = this.#o.clock.now();
    this.#results.put(t, p.id, { part: p.part, result, at, ...(words === null ? {} : { words }) });
  }

  /** A lamp is in one colour or in a white, so what is told of the one ends the other. */
  #write(t: Tx, part: string, s: HouseState): void {
    if (s.ability === 'media') this.#sounded.set(part, filledIn(this.#sounded.get(part), s.value));
    writeState(t, part, s);
    const other = s.ability === 'colour' ? 'white' : s.ability === 'white' ? 'colour' : null;
    if (other !== null && !this.#pending.has(key(part, other))) dropState(t, part, other);
  }
  #changed(t: Tx, part: string): void {
    changedPart(t, part);
    this.#o.moved(part);
  }

  /** What a part is asked now, of what it alone can say is so. */
  askedOf(part: string): HouseSetting | undefined {
    const p = [...this.#pending.values()].find((x) => x.isWatched && x.part === part);
    return p === undefined ? undefined : { ability: p.ability, value: p.value };
  }

  // What came of it.

  /** The answer to who does not wait for the end. */
  onItsWay(id: number, part: string): HouseActOutcome {
    const p = this.#underWay.find((x) => x.id === id);
    const words = p?.isWatched === true ? { words: isAsked(p) } : {};
    return { part, result: 'sent', at: this.#o.clock.now(), ...words };
  }

  /** Whether an act is still to end. */
  isUnderWay = (id: number): boolean => this.#unsent.has(id) || this.#underWay.some((p) => p.id === id);
  /** What became of a row of the log, or null when it is gone from there with its part. With `ms`: also when it is not known by then. */
  async ended(id: number, ms?: number): Promise<HouseActOutcome | null> {
    if (this.outcomeOf(id) === null && this.isUnderWay(id)) await this.#results.wait(id, ms);
    return this.outcomeOf(id);
  }
  outcomeOf = (id: number, r?: Pick<Tx, 'prepare'>): HouseActOutcome | null => this.#results.of(id, r);

  // What a device tells.

  /**
   * What the program kept of a device that it does not listen to yet (R-634). It fills what is not known here and nothing
   * else: it keeps the time at which the device was last heard, ends no act and is no line of the log.
   */
  kept(t: Tx, s: State): void {
    const part = readPart(t, s.part);
    if (part === null || s.value === null || !isUsable(s) || !part.abilities.includes(s.ability)) return;
    if (stateOf(part.state, s.ability) !== undefined || part.unknown.includes(s.ability)) return;
    writeState(t, s.part, { ability: s.ability, value: s.value, at: s.at, source: s.source });
    this.#changed(t, s.part);
  }

  /** A device told what it is (rule 20), a moment ago. */
  told(t: Tx, s: State, by?: 'switch' | 'maker'): void {
    if (!isUsable(s)) return;
    const part = readPart(t, s.part);
    if (part === null || !part.abilities.includes(s.ability)) return;
    const { ability, at } = s;
    const before = stateOf(part.state, ability);
    const first = !isPress(s) && this.awaitsReading(s.part, ability);
    const was = this.#inFull(s.part, before);
    const since = isPress(s) ? undefined : this.#unheardSince(part, ability, before);
    this.#heard.set(key(s.part, ability), at);
    // That somebody pressed a button says nothing of the rest of the part.
    if (!isPress(s) && this.#awaited.delete(s.part)) this.#o.moved(s.part);
    const hasSaid = part.reach !== 'unconfirmed' || isAnswerTo(lastSilence(t, part.device), s);
    if (setReach(t, part.device, 'ok', at, hasSaid)) this.#o.moved(s.part);
    if (s.value === null && part.unknown.includes(ability)) return;
    const value =
      isPress(s) && before !== undefined ? { ...(before.value as object), ...(s.value as object) } : s.value;
    for (const p of [...this.#beside])
      if (p.part === s.part && p.heardAt !== undefined && isWhatWasAsked(p.ability, p.value, value))
        this.#settleIn(t, p, 'confirmed');
    const pending = this.#pending.get(key(s.part, ability));
    if (pending !== undefined && isWhatWasAsked(ability, pending.value, value)) {
      this.#pending.delete(key(s.part, ability));
      this.#write(t, s.part, { ability, value, at, source: 'set' });
      if (this.#isDoneBy(pending)) this.#noteTried(t, pending, part);
      this.#changed(t, s.part);
      this.#endIn(t, pending, 'confirmed');
      this.#tellDone(t, pending, (pending.isWatched ? before : pending.before)?.value, value, at);
      return;
    }
    if (pending !== undefined && isFailure(ability, value)) {
      // It has tried. When it gets there after all, that is a late word and counts.
      this.#pending.delete(key(s.part, ability));
      // Acknowledgement can still be in flight. Keep the same act that receives it in #send.
      pending.over = this.#o.clock.now();
      this.#late.set(key(s.part, ability), pending);
      this.#write(t, s.part, { ability, value, at, source: s.source });
      const from = (pending.isWatched ? before : pending.before)?.value ?? null;
      writeLog(t, { part: s.part, ability, from, to: value, cause: pending.cause, result: 'told', at });
      this.#changed(t, s.part);
      this.#endIn(t, pending, 'failed');
      this.#tellDone(t, pending, from ?? undefined, value, at);
      return;
    }
    // It is on its way, and a long blind needs its time.
    if (pending !== undefined && ability === 'cover' && isMoving(value)) this.#wait(pending, SLOW_MS);
    // While an act is under way, an older word of the device does not take back what the owner sees.
    if (pending?.isWatched === false) {
      pending.before = { ability, value, at, source: s.source };
      return;
    }
    const late = this.#lateOne(s.part, ability, value);
    if (late !== undefined) {
      this.#write(t, s.part, { ability, value, at, source: 'set' });
      if (this.#isDoneBy(late)) this.#noteTried(t, late, part);
      this.#changed(t, s.part);
      this.#endIn(t, late, 'confirmed');
      this.#onLate(t, late.id);
      this.#tellDone(t, late, before?.value, value, at);
      return;
    }
    const isAsBefore = !isPress(s) && before !== undefined && isSameValue(before.value, value);
    const news = isPress(s) ? 'turn' : isAsBefore ? null : newsOf(part.kind, ability, was, value, at);
    const again = since === undefined ? null : { part: s.part, ability, value, at, since };
    if (news === null) {
      if (again !== null) {
        this.#onAsBefore(t, again);
        this.#o.again?.(t, again);
      } else if (first) this.#onAsBefore(t, { part: s.part, ability, value, at, resumed: true });
      return;
    }
    const cause = pending !== undefined && ability === 'cover' ? pending.cause : this.#causeOf(s, value, by);
    this.#write(t, s.part, { ability, value, at, source: s.source });
    this.#o.moved(s.part);
    // It has never said another word of this, so nothing has turned.
    if (value === null && before === undefined) return;
    if (news === 'reading') return;
    this.#onNews(t, {
      ...{ part: s.part, ability, before: was?.value, cause, at, row: null },
      value: ability === 'media' ? filledIn(was?.value, value) : value,
      ...pressOf(s),
      ...(since === undefined ? {} : { since }),
      ...(first && since === undefined ? { resumed: true } : {}),
    });
    if (again !== null) this.#o.again?.(t, again);
    const row = {
      ...{ part: s.part, ability, from: was?.value ?? null, to: value, cause, at },
      afterSilence: again !== null,
    };
    if (news === 'turn')
      this.#turns.add(
        t,
        { ...row, result: 'told' },
        // The first word it ever says of this is no turn, so it does not count as one.
        before === undefined || isNeverLeftOut(part.kind, ability, before.value, value),
      );
    else if (news === 'word' || this.#isDue(s.part, cause, at)) writeLog(t, { ...row, result: 'told' });
  }

  /** What a speaker left out of its last word, as it was before that. */
  #inFull(part: string, s: HouseState | undefined): HouseState | undefined {
    return s?.ability === 'media' ? { ...s, value: filledIn(this.#sounded.get(part), s.value) } : s;
  }
  /** Of a word that comes now: since when nobody had heard how it is, where that is longer than usual. */
  #unheardSince(part: PartRow, ability: Ability, before: HouseState | undefined): number | undefined {
    const silent = this.#silences.heard(part.id, ability, part.tells);
    const read = this.#heard.get(key(part.id, ability));
    if (part.tells || before === undefined || read === undefined) return silent;
    if (this.#o.clock.now() - read <= SELDOM_MS) return silent;
    return Math.min(read, silent ?? read);
  }
  #lateOne(part: string, ability: Ability, value: Value): Pending | undefined {
    const late = this.#late.get(key(part, ability));
    if (late === undefined) return undefined;
    const isOver = this.#o.clock.now() - (late.over ?? 0) > LATE_MS;
    const isIt = !isOver && isWhatWasAsked(ability, late.value, value);
    if (isIt && late.heardAt === undefined) {
      late.recovered = true;
      return undefined;
    }
    if (isOver || isIt) this.#late.delete(key(part, ability));
    return isIt ? late : undefined;
  }
  #causeOf(s: State, value: Value, by: 'switch' | 'maker' | undefined): Cause {
    const recent = this.#recent.get(s.part);
    // What is on or off, locked or not, does not move on by itself: another value than was asked is another hand's.
    const isOther =
      recent?.ability === s.ability &&
      STEADY.includes(s.ability) &&
      !isWhatWasAsked(s.ability, recent.value, value);
    const follows = by === undefined && recent !== undefined && !isOther && s.at - recent.at <= FOLLOWS_MS;
    return follows && s.ability !== 'sensor' ? recent.cause : (by ?? 'switch');
  }
  #isDue(part: string, cause: Cause, at: number): boolean {
    const last = this.#noted.get(part);
    if (last !== undefined && last.cause === cause && at - last.at < NUMBERS_MS) return false;
    this.#noted.set(part, { at, cause });
    return true;
  }

  // What ends all of them.

  /** The program is gone, or the house is: what waits is over now, and nothing is kept for later (rule 3). */
  dropAll(t: Tx): void {
    for (const p of this.#underWay) this.#settleIn(t, p, 'no_answer');
    this.#turns.flushAll(t);
    this.#late.clear();
  }
  /**
   * The program alone is gone: what goes through the account of a maker goes on. `away`: the server is in no home now, so
   * what a connector reaches there goes with it. `moved`: it is in another home, whose own program starts by itself.
   * `home`: all of that is said of a house elsewhere, and touches no other one.
   */
  dropHome(t: Tx, why: 'lost' | 'away' | 'moved', home?: string): void {
    const isHome = ({ part }: Pending): boolean => {
      const row = readPart(t, part);
      if (row?.home !== home) return false;
      const via = row?.via;
      return via === undefined ? why !== 'moved' : via.isNear === true && why !== 'lost';
    };
    for (const p of this.#underWay) if (isHome(p)) this.#settleIn(t, p, 'no_answer');
    this.#turns.flushAll(t);
    for (const p of [...this.#late.values()]) if (isHome(p)) this.#late.delete(key(p.part, p.ability));
  }
  forget(t: Tx, parts: readonly string[]): void {
    for (const p of this.#underWay) if (parts.includes(p.part)) this.#settleIn(t, p, 'no_answer');
    for (const p of [...this.#late.values()])
      if (parts.includes(p.part)) this.#late.delete(key(p.part, p.ability));
    for (const k of [...this.#heard.keys()])
      if (parts.some((p) => k.startsWith(key(p, '')))) this.#heard.delete(k);
    for (const part of parts) {
      this.#recent.delete(part);
      this.#awaited.delete(part);
      this.#sounded.delete(part);
      this.#silences.forget(part);
      this.#noted.delete(part);
      this.#turns.forget(part);
    }
  }
  recover = (t: Tx): CutOff[] => recoverActs(t);
}

/**
 * Of a speaker that was turned down on the way: what it had, beside what else is set back. Where the start itself cannot be
 * taken back this cannot either: it would get loud again while the music goes on.
 */
function noteLowered(
  { part: asked, started }: Pending,
  { part, from, to }: { part: string; from: number; to: number },
): void {
  const { before, lowered } = started;
  const of = (id: string) => before.find((b) => b.part === id && b.ability === 'media');
  if (of(asked) === undefined) return;
  lowered.set(part, to);
  const own = of(part);
  if (own === undefined) before.push({ part, ability: 'media', value: { volume: from } });
  else own.value = { ...(own.value as JsonObject), volume: from };
}

/**
 * What the owner has signed for as long as they do not take it back. A bot or a rule opens a thing on it, and a target
 * between the limits that they have widened needs it too: the program at home knows only those that everybody has. A tap of
 * the owner's own on a lock is never carried by it.
 */
function standingFor(
  { kind, limits, choice, standing }: PartRow,
  { ability, value }: Pick<Target, 'ability' | 'value'>,
  cause: Cause,
): OwnerSigned | undefined {
  if (classOf(kind, ability, value, limits) !== 'guarded')
    return classOf(kind, ability, value, {}) === 'guarded' ? standing : undefined;
  return choice === 'always' && !isHis(cause) ? standing : undefined;
}
/** Where a step will end, as far as it is known here where it begins. The speaker says it for certain. */
function afterStep(value: Value, before: Value | undefined, most = 100): Value {
  const step = stepIn(value);
  const from = volumeIn(before);
  return step === 0 || from === undefined ? value : { volume: stepped(from, step, most) };
}

/** A row that has gone out is an act, and the others are what a thing said. */
const wasAskedLater = (t: Tx, { id, part }: Pending, ability: Ability): boolean =>
  t
    .prepare(
      'SELECT 1 AS n FROM house_log WHERE part_id = ? AND ability = ? AND id > ? AND t_out IS NOT NULL',
    )
    .get([part, ability, id]) !== undefined;
/** The newest act on a device that ended without its word. */
function lastSilence(t: Tx, device: string): { part: string; ability: string } | undefined {
  const row = t
    .prepare(
      `SELECT l.part_id, l.ability FROM house_log l JOIN house_parts p ON p.id = l.part_id
       WHERE p.device_id = ? AND l.result = 'no_answer' ORDER BY l.id DESC LIMIT 1`,
    )
    .get([device]);
  return row === undefined ? undefined : { part: String(row['part_id']), ability: String(row['ability']) };
}
/** The level of a battery is no word on whether a door is locked. */
const isAnswerTo = (to: { part: string; ability: string } | undefined, s: State): boolean =>
  to === undefined || (to.part === s.part && to.ability === s.ability);

const isPress = (s: State): boolean =>
  s.ability === 'sensor' && typeof s.value === 'object' && s.value !== null && 'press' in s.value;
const pressOf = (s: State): Pick<News, 'press'> =>
  isPress(s) ? { press: (s.value as { press: Press }).press } : {};
const isMoving = (v: Value): boolean =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && v['moving'] === true;
