import type { JsonObject } from '@xinu/proto';
import { pause, withDeadline } from '../../../clock.ts';
import { ConnectionError, reasonOf } from '../../../connections/oauth.ts';
import { XinuError } from '../../../errors.ts';
import type { Clock } from '../../../ports.ts';
import type { NearCheck } from '../../accounts.ts';
import type { Description, Said } from '../../describe/check.ts';
import type { Done, Thing } from '../../describe/run.ts';
import { savedAs } from '../../media/saved.ts';
import { type Value, favouriteIn, shownText } from '../../model.ts';
import { PLACES } from '../../nears.ts';
import { stepped } from '../../volume.ts';
import { NOTHING_LINED_UP, NO_STATION, listed, noneSaved, notTurnedDown, severalSaved } from '../../words.ts';
import {
  type AskPlayer,
  type Group,
  MOST_SPEAKERS,
  type Membership,
  Player,
  PlayerSaidNo,
  type Saved,
  type Source,
  groupCheck,
  isRadio,
  isRef,
  queueOf,
  sourceCheck,
  volumeCheck,
} from './player.ts';

/** The key under which the house hears one speaker, in front of its id. */
export const HEARD_AS = 'sonos:';

/** What the rest of the house asks of a description. The requests are not in it: they are the code beside this file. */
export const SONOS: Description = {
  ...{ v: 1, slug: 'sonos', name: 'Sonos', origin: 'near:sonos' },
  can: {
    reads: ['Your speakers, what plays on them, how loud they are, and which of them play together'],
    asks: ['Play, pause, skip, set the volume, start a favourite that you saved, and join or part rooms'],
  },
  things: { request: { method: 'POST', path: '/' }, each: '', id: '', name: '', kind: 'speaker' },
  abilities: { media: { set: { method: 'POST', path: '/' }, read: {} } },
};
/** What its speakers can do beside play, pause and volume. */
export const SONOS_PLAYS = ['next', 'radio', 'together', 'step', 'favourite'] as const;

/** So many are asked at once, as there are places for the programs that speak with them. */
const ASK_AT_ONCE = PLACES.length;
/** Between two looks whether a station or the next title has begun, and how many of them there are. */
const LOOK_MS = 250;
const LOOKS = 6;
/** Those that play along have this long to say how loud they are, and to get quieter. What was asked for waits for it. */
const QUIET_MS = 3_000;
/** Of the sound of a television on a sound bar. */
const TV = /^x-sonos-(?:htastream|vli.*spdif)/;

/** A speaker that the house has already. */
export interface Known {
  ref: string;
  name: string;
}
/** Whom a look at the speakers begins with, by their ids. */
export interface Sought {
  known: readonly Known[];
  /** Those that announce themselves now. */
  heard: readonly string[];
  /** The one that the owner has just tapped. */
  tapped?: string | undefined;
  /** Those of which they have said that they are not theirs. */
  notMine?: readonly string[];
}
/** What a speaker is called in the house, and the volume above which nothing sets it now. */
export interface Allowed {
  name: string;
  most: number;
}
export interface SonosWish {
  /** Shared only by rooms of one request. */
  request?: object | undefined;
  ref: string;
  value: Value;
  /** Of this speaker and of each that plays along with it. */
  allowed: (ref: string) => Allowed;
  /** Limits can change while the write waits for a channel. */
  withinLimits?: (volumes: ReadonlyMap<string, number>) => boolean;
  requireGroup?: string | null;
}
/** `others`: more speakers than this one are something else now. `words`: why it could not be done. */
export type SonosDone = Omit<Done, 'result'> & { result: Said | 'failed'; others?: true; words?: string };
class CannotDo extends Error {}
class PartialStart extends Error {}
class WriteRefused extends PlayerSaidNo {}

/** A later refusal, even after a change of leader, cannot undo what the speakers already did. */
interface Changes {
  lower: Map<string, string>;
  unsure: Map<string, string>;
  station?: 'selected' | 'uncertain';
  /** The same of what went into the queue. */
  queue?: 'selected' | 'uncertain';
}
type Attempt = SonosWish & { changes: Changes; volumes: Map<string, number> };
type Skip = { said: Promise<Said>; changes: Changes };
/** A join affects the group being left as well as the one being checked for playback. */
type CheckedGroup = { refs: string[]; affected: Membership[] };
const involved = (groups: readonly Membership[]): string[] => groups.flatMap((g) => [g.lead, ...g.refs]);

type SkipResult = 'confirmed' | 'no_answer';
/** A different leader claimed this queue while we were reading the speakers. */
class AlreadySkipped extends Error {
  readonly result: SkipResult;

  constructor(result: SkipResult) {
    super('Another room has already claimed this skip.');
    this.result = result;
  }
}

/** Only a rule can resume the same request in another daemon. */
export class RuleSkips {
  /** Carry an existing reservation over to every member of the checked group. */
  readonly previous: (target: string, refs: readonly string[]) => SkipResult | undefined;
  /** Undefined only for the caller that reserved every member before its first write. */
  readonly claim: RuleSkips['previous'];
  readonly confirm: (refs: readonly string[]) => void;

  constructor(previous: RuleSkips['previous'], claim: RuleSkips['claim'], confirm: RuleSkips['confirm']) {
    this.previous = previous;
    this.claim = claim;
    this.confirm = confirm;
  }
}

function changed(c: Changes): boolean {
  return c.lower.size + c.unsure.size > 0 || c.station !== undefined || c.queue !== undefined;
}

/** Leave room in the 300 characters of an outcome for both what changed and what could not be confirmed. */
function partialStart(w: Attempt, why?: string, loud: string[] = [], silent: string[] = []): string {
  const { value, changes } = w;
  const lower = [...changes.lower.values()];
  const unsure = [...changes.unsure.values()];
  const what = isJoin(value)
    ? 'the join'
    : value === 'next'
      ? 'the skip'
      : value === 'radio'
        ? 'the radio'
        : 'playback';
  const message = (rooms: (names: string[]) => string): string => {
    const lines = [`I couldn't confirm ${what}.`];
    if (why !== undefined) lines.push(why);
    if (changes.station === 'selected') lines.push('I selected the station.');
    if (changes.station === 'uncertain') lines.push('I may have selected the station.');
    if (changes.queue === 'selected') lines.push('I put it in the queue.');
    if (changes.queue === 'uncertain') lines.push('I may have put it in the queue.');
    if (lower.length > 0) lines.push(`I turned down ${rooms(lower)}.`);
    if (unsure.length > 0) lines.push(`I may have turned down ${rooms(unsure)} but couldn't check.`);
    if (loud.length > 0) lines.push(`${rooms(loud)} stayed too loud.`);
    if (silent.length > 0) lines.push(`I couldn't check ${rooms(silent)}.`);
    return lines.join(' ');
  };
  const all = message(listed);
  if (all.length <= 300) return all;
  const budget =
    (300 - message(() => '').length) / [lower, unsure, loud, silent].filter((a) => a.length).length;
  return message((names) => {
    const namesOnly = listed(names);
    if (namesOnly.length <= budget) return namesOnly;
    return names.length === 1 ? 'one speaker' : `${names.length} speakers`;
  });
}

/** Nobody there, or nobody who speaks so, or its program has ended. */
const isSilent = (e: unknown): boolean =>
  (e instanceof XinuError && (e.code === 'house_no_answer' || e.code === 'house_away')) ||
  (e instanceof ConnectionError && ['bad_answer', 'server_unreachable'].includes(reasonOf(e) ?? ''));
/** It is a matter of this one speaker, as well as an address at which nothing is asked. The others go on. */
const isItsOwn = (e: unknown): boolean =>
  isSilent(e) || e instanceof PlayerSaidNo || (e instanceof XinuError && e.code === 'house_refused');
const isObject = (v: Value): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const isJoin = (v: Value): boolean => isObject(v) && 'with' in v;
/** A volume and a step are of one speaker alone. */
const isSound = (v: Value): v is JsonObject => isObject(v) && ('volume' in v || 'step' in v);

/** The speakers of one household or several, each asked by itself. */
export class Sonos {
  readonly #clock: Clock;
  readonly #notMine: () => readonly string[];
  /** The last thing that is done with a speaker, or with what a group plays. What comes later begins after it. */
  readonly #last = new Map<string, Promise<unknown>>();
  /** The newest wish of a sort for a speaker. */
  readonly #newest = new Map<string, number>();
  #wishes = 0;
  /** Each request advances each group once, however long the second room takes. */
  readonly #skips = new WeakMap<object, Map<string, Skip>>();
  /** The volume that was asked for last, by its speaker, and whether that act has ended. */
  readonly #wished = new Map<string, Wished>();

  constructor(clock: Clock, notMine: () => readonly string[] = () => []) {
    this.#clock = clock;
    this.#notMine = notMine;
  }

  /**
   * All speakers with what they are now. One that the house has and that is not there is given as silent, so it keeps its
   * room and its names; a new one is given once it has answered itself. Throws when none answers.
   */
  async list(ask: AskPlayer, { known, heard, tapped, notMine = [] }: Sought): Promise<Thing[]> {
    const have = new Set(known.map((k) => k.ref));
    const isMarked = (ref: string): boolean => notMine.includes(ref);
    const isOurs = (ref: string): boolean => !isMarked(ref) && (have.has(ref) || ref === tapped);
    // Whoever announces a thousand of them keeps none of ours waiting.
    const others = heard.filter((ref) => !isOurs(ref) && !isMarked(ref)).slice(0, MOST_SPEAKERS);
    let seeds = [...new Set([...heard.filter(isOurs), ...others, ...have])].filter(
      (ref) => isRef(ref) && !isMarked(ref),
    );
    const households: Group[][] = [];
    let hasAnswered = false;
    while (seeds.length > 0) {
      const now = seeds.slice(0, ASK_AT_ONCE);
      const told = await firstOf(now, async (ref) => ({ ref, groups: await new Player(ref, ask).groups() }));
      hasAnswered ||= told !== null;
      if (told !== null) households.push(told.groups);
      const isOver = new Set([...(told === null ? now : [told.ref]), ...refsOf(households.flat())]);
      // What is left is of another household, or is off.
      seeds = seeds.filter((ref) => !isOver.has(ref));
    }
    if (!hasAnswered) throw new ConnectionError('server_unreachable');
    // One that is not theirs has the others of its household with it. While it is off nobody can tell which these are.
    const seen = new Set(refsOf(households.flat()));
    const isOneOff = notMine.some((ref) => !seen.has(ref));
    const groups = households
      .filter((h) => refsOf(h).some(isOurs) || (!isOneOff && !refsOf(h).some(isMarked)))
      .flat();
    const refs = [...new Set(refsOf(groups))].filter((ref) => !isMarked(ref));
    const news = refs.filter((ref) => !have.has(ref));
    const wanted = new Set([
      ...refs.filter((ref) => have.has(ref)),
      ...news.slice(0, Math.max(0, MOST_SPEAKERS - have.size)),
    ]);
    const things = await this.#thingsOf(groups, wanted, ask);
    const all = new Map(things.filter((x) => x.answers || have.has(x.ref)).map((x) => [x.ref, x]));
    for (const { ref, name } of known)
      if (!all.has(ref)) all.set(ref, { ref, name, abilities: ['media'], answers: false, states: [] });
    if (all.size === 0) throw new ConnectionError('server_unreachable');
    return [...all.values()];
  }
  async #thingsOf(all: readonly Group[], wanted: ReadonlySet<string>, ask: AskPlayer): Promise<Thing[]> {
    const groups = all.filter((g) => g.members.some((m) => wanted.has(m.ref)));
    const leads = new Set(groups.map((g) => g.lead));
    const plays = new Map<string, JsonObject | null>();
    const sounds = new Map<string, JsonObject | null>();
    const following = new Set<string>();
    // One speaker is asked all of it before the next one: each has a program of its own while it is asked.
    await atOnce(ASK_AT_ONCE, [...wanted], async (ref) => {
      const p = new Player(ref, ask);
      sounds.set(ref, await soundOf(p).catch(silently));
      if (leads.has(ref)) plays.set(ref, await playsOf(p).catch(silently));
      else {
        const group = groupFor(all, ref);
        if (group && wanted.has(group.lead) && (await p.leader().catch(silently)) === group.lead)
          following.add(ref);
      }
    });
    return groups.flatMap((g) =>
      g.members
        .filter((m) => wanted.has(m.ref))
        .map(({ ref, name }): Thing => {
          const room = shownText(name);
          const [play, sound] = [plays.get(g.lead), sounds.get(ref) ?? null];
          // On the leader's tile too, omitting an unconfirmed follower must not imply a separation.
          const others = withOf(g, ref).filter((r) => r === g.lead || following.has(r));
          const together = others.length > 0 || g.members.length === 1 ? { with: others } : {};
          // A refresh can settle a pending join. Topology alone cannot say what a follower plays.
          const value =
            play === undefined ||
            play === null ||
            sound === null ||
            groupFor(all, ref) !== g ||
            groupFor(all, g.lead) !== g ||
            (ref !== g.lead && !following.has(ref))
              ? sound
              : { ...play, ...sound, ...together };
          return {
            ...{ ref, name: room === '' ? 'Sonos speaker' : `${room} speaker`, abilities: ['media'] },
            ...(room === '' ? {} : { room }),
            answers: sound !== null,
            states: value === null ? [] : [{ ability: 'media', value }],
          };
        }),
    );
  }

  /** One wish for one speaker. What plays is a matter of its whole group, and how loud it is of itself alone. */
  act(ask: AskPlayer, w: SonosWish): Promise<SonosDone> {
    const n = ++this.#wishes;
    const sort = `${w.ref} ${sortOf(w.value) ?? n}`;
    if (sortOf(w.value) !== undefined) this.#newest.set(sort, n);
    const isNewest = (): boolean => (this.#newest.get(sort) ?? n) === n;
    const volume = isObject(w.value) ? w.value['volume'] : undefined;
    const wished: Wished | null = typeof volume === 'number' ? { volume, isOver: false } : null;
    if (wished !== null) this.#wished.set(w.ref, wished);
    // Of two volumes, and of play and pause, the later one counts: the older one that still waits is not even begun.
    return this.#inTurn(w.ref, () =>
      isNewest() ? this.#act(ask, w) : Promise.resolve<SonosDone>({ result: 'no_answer', also: [] }),
    ).finally(() => {
      if (wished !== null) wished.isOver = true;
    });
  }
  /**
   * What turns a room down for the sake of another does not wait its turn there. So a volume that was asked for that room
   * in the meantime counts, and is never gone over. Ask before the room is read, and call the answer right before the write.
   */
  #notOver(ref: string, most: number): () => number {
    const was = this.#wished.get(ref);
    const wasOver = was?.isOver ?? true;
    return () => {
      const now = this.#wished.get(ref);
      return now === undefined || (now === was && wasOver) ? most : Math.min(most, now.volume);
    };
  }
  #inTurn<T>(of: string, fn: () => Promise<T>): Promise<T> {
    const mine = (this.#last.get(of) ?? Promise.resolve()).then(fn);
    this.#last.set(
      of,
      mine.catch(() => undefined),
    );
    return mine;
  }
  async #act(send: AskPlayer, wish: SonosWish): Promise<SonosDone> {
    const w: Attempt = { ...wish, changes: { lower: new Map(), unsure: new Map() }, volumes: new Map() };
    const ask: AskPlayer = (ref, { volume, unmute, ...q }, what, affected) => {
      if (what === 'question') return send(ref, q, what);
      const { requireGroup } = w;
      let refs = affected === undefined ? [ref] : involved(affected);
      // A reduction guards its own write. A start guards every room that will sound at its checked volume.
      const volumes =
        volume === undefined
          ? new Map([...w.volumes].filter(([room]) => refs.includes(room)))
          : new Map([[ref, volume]]);
      const beforeSend = () => {
        this.#ours(refs);
        if (volumes.size > 0 && w.withinLimits?.(volumes) === false)
          throw new CannotDo('The volume would exceed the current speaker limit.');
      };
      beforeSend();
      const checks: NearCheck[] = [];
      if (requireGroup !== undefined) {
        let lead: string | null = null;
        checks.push(
          sourceCheck(ref, async (source) => {
            if (source === null || (requireGroup === null && source !== ref))
              throw new CannotDo('I could not confirm the speaker group.');
            if (requireGroup !== null) {
              this.#ours([requireGroup]);
              const other = new Player(requireGroup, send);
              if (requireGroup === ref || (await other.leader().catch(silently)) !== source)
                throw new CannotDo('The speaker group changed.');
            }
            lead = source;
          }),
          groupCheck((groups) => {
            const group = groupFor(groups, ref);
            if (
              !group ||
              group.lead !== lead ||
              groupFor(groups, group.lead) !== group ||
              (requireGroup === null ? group.members.length !== 1 : groupFor(groups, requireGroup) !== group)
            )
              throw new CannotDo('The speaker group changed.');
            refs = refsOf([group]);
          }),
        );
      } else if (affected !== undefined) {
        checks.push(groupCheck((groups) => this.#stillTogether(groups, affected)));
      }
      // The last read before unmuting must still match the volume checked against the current limit.
      if (unmute)
        checks.push(
          volumeCheck((now) => {
            if (now !== volume) throw new CannotDo('I could not confirm the speaker volume.');
          }),
        );
      if (checks.length === 0) return send(ref, { ...q, beforeSend }, what);
      const dispatch = () => send(ref, { ...q, beforeSend, checks }, what);
      // Only one restore may hold its own channel while asking another room, even for opposite joins.
      return typeof requireGroup === 'string' ? this.#inTurn('restore', dispatch) : dispatch();
    };
    const p = new Player(w.ref, ask);
    const partial = (words = partialStart(w)): SonosDone => ({
      result: 'failed',
      also: [],
      others: true,
      words,
    });
    try {
      const result = await this.#do(p, ask, w).catch((e: unknown) => {
        // Only an explicit 800 from the write itself permits another attempt. A readback can fail too.
        const { station, queue } = w.changes;
        if (e instanceof WriteRefused && e.code === 800 && station === undefined && queue === undefined)
          return this.#do(p, ask, w);
        throw e;
      });
      if (result !== 'confirmed' && changed(w.changes)) return partial();
      if (result === 'refused' || result === 'no_answer') return { result, also: [] };
      const done = await this.#after(p, ask, w, result);
      return changed(w.changes) ? { ...done, others: true } : done;
    } catch (e) {
      if (e instanceof PartialStart) {
        if (isSound(w.value)) {
          const { also } = await this.#after(p, ask, w, 'sent');
          if (also.length > 0) return { result: 'failed', also, words: e.message };
        }
        return partial(e.message);
      }
      if (changed(w.changes) && (e instanceof CannotDo || isItsOwn(e))) {
        const why =
          e instanceof CannotDo
            ? e.message
            : e instanceof WriteRefused
              ? 'The speaker refused the request.'
              : undefined;
        return partial(partialStart(w, why));
      }
      if (e instanceof CannotDo) return { result: 'refused', also: [], words: e.message };
      if (e instanceof PlayerSaidNo) return { result: 'refused', also: [] };
      if (isSilent(e)) return { result: 'no_answer', also: [] };
      throw e;
    }
  }
  /** A separation can release the old volume. The source and the latest group must agree before that. */
  async #after(
    p: Player,
    ask: AskPlayer,
    { value }: SonosWish,
    result: 'sent' | 'confirmed',
  ): Promise<SonosDone> {
    const heard: SonosDone['also'] = [];
    const other = isObject(value) ? value['with'] : undefined;
    const isMoved = typeof other === 'string';
    try {
      const isOwn = isSound(value);
      const sound = await soundOf(p);
      if (isOwn || value === 'alone') heard.push({ ability: 'media', value: sound });
      const volume = isOwn ? value['volume'] : undefined;
      if (typeof volume === 'number' && volume > 0 && sound['muted'] === true && result === 'confirmed')
        return { result: 'failed', also: heard, words: 'I set the volume, but the speaker is still muted.' };
      const { follows } = await p.source();
      if (value === 'alone') {
        const play = follows === undefined ? await p.transport().catch(silently) : null;
        const group = groupFor(await p.groups(), p.ref);
        const single = group?.lead === p.ref && group.members.length === 1;
        if (single && follows === undefined) {
          const also: SonosDone['also'] = [];
          if (play !== null && play !== 'changing')
            also.push({ ability: 'media', value: { play, ...sound, with: [] } });
          return { result: 'confirmed', also, others: true };
        }
        // A group that has not yet parted can still answer later. A contradictory singleton cannot.
        if (single || result === 'confirmed') return { result: 'no_answer', also: heard };
        return { result, also: heard, others: true };
      }
      const lead = follows === undefined ? p : new Player(follows, ask);
      // A follower can confirm its own volume and mute without asking an excluded leader what plays.
      const plays = this.#notMine().includes(lead.ref) ? null : await playsOf(lead).catch(silently);
      if (isOwn && plays === null) return { result, also: heard };
      const group = isOwn
        ? undefined
        : isMoved
          ? await this.#joined(p, lead, other)
          : groupFor(await p.groups(), p.ref);
      const together = group === undefined ? {} : { with: withOf(group, p.ref) };
      return {
        result,
        also: plays === null ? [] : [{ ability: 'media', value: { ...plays, ...sound, ...together } }],
        ...(isMoved || (group?.members.length ?? 0) > 1 ? { others: true as const } : {}),
      };
    } catch (e) {
      if (isItsOwn(e)) {
        if (isMoved && result === 'sent') return { result, also: heard, others: true };
        return { result: value === 'alone' || isMoved ? 'no_answer' : result, also: heard };
      }
      throw e;
    }
  }

  async #do(p: Player, ask: AskPlayer, w: Attempt): Promise<Said> {
    const { value } = w;
    if (isObject(value) && favouriteIn(value) === undefined) {
      const { most } = w.allowed(p.ref);
      if (typeof value['volume'] === 'number') return this.#loud(p, Math.min(value['volume'], most));
      if (typeof value['step'] === 'number') return this.#step(p, value['step'], most);
      const other = value['with'];
      return typeof other === 'string' && isRef(other)
        ? this.#join(p, new Player(other, ask), ask, w)
        : 'refused';
    }
    if (value === 'alone') {
      let affected: string[] = [];
      const isAlone = async (): Promise<boolean> => {
        const group = groupFor(await p.groups(), p.ref);
        if (group === undefined) throw new ConnectionError('bad_answer');
        affected = [group.lead, ...refsOf([group])];
        this.#ours(affected);
        return group.lead === p.ref && group.members.length === 1;
      };
      return (await isAlone()) ? 'confirmed' : this.#sure(() => p.standAlone(affected), isAlone);
    }
    if (value === 'next') return this.#nextFor(p, ask, w);
    const { lead, source } = await this.#playbackGroup(p, ask);
    return this.#inTurn(`${lead.ref} plays`, () => this.#plays(p, lead, source, ask, w));
  }
  async #plays(p: Player, lead: Player, source: Source, ask: AskPlayer, w: Attempt): Promise<Said> {
    const { value } = w;
    if (value === 'paused') {
      if ((await lead.transport()) === 'paused') return 'confirmed';
      const { affected } = await this.#group(p, lead);
      return this.#sure(
        () => lead.pause(affected),
        async () => (await lead.transport()) === 'paused',
      );
    }
    const name = favouriteIn(value);
    if (value !== 'playing' && value !== 'radio' && name === undefined) return 'refused';
    const choose = name !== undefined || (value === 'radio' && !isRadio(source.uri));
    if (!choose && (await lead.transport()) === 'playing') return 'confirmed';
    if (!choose && source.uri === '') throw new CannotDo(NOTHING_LINED_UP);
    const chosen = choose ? await chosenOf(p, name) : undefined;
    const station = chosen !== undefined && isRadio(chosen.uri) ? chosen : undefined;

    const { refs } = await this.#group(p, lead);
    const check = () => this.#group(p, lead, refs);
    await this.#allWithin(refs, ask, w, check);
    let group = await check();
    if (station !== undefined) {
      const take = async (): Promise<void> => {
        try {
          await lead.take(group.affected, station.uri, station.meta);
          w.changes.station = 'uncertain';
        } catch (e) {
          if (isSilent(e)) w.changes.station = 'uncertain';
          throw e;
        }
      };
      const isTaken = (uri: string): boolean => (name === undefined ? isRadio(uri) : uri === station.uri);
      const taken = await this.#sure(take, async () => isTaken((await lead.source()).uri));
      if (taken !== 'confirmed') return taken;
      w.changes.station = 'selected';
      // Some speakers release their followers on taking a station. No new room may start unchecked.
      group = await this.#group(lead, lead, refs, 'station');
    } else if (chosen !== undefined) {
      const ready = await this.#lineUp(lead, chosen, group, w);
      if (ready !== 'confirmed') return ready;
      group = await this.#group(lead, lead, refs, 'station');
    }
    return this.#sure(
      () => lead.play(group.affected),
      () => this.#soon(async () => (await lead.transport()) === 'playing'),
    );
  }

  /** Puts it behind what plays now, and goes there. Whatever else is in the queue stays in it. */
  async #lineUp(lead: Player, saved: Saved, { affected, refs }: CheckedGroup, w: Attempt): Promise<Said> {
    let first: number;
    try {
      first = await lead.add(affected, saved);
    } catch (e) {
      if (isSilent(e)) w.changes.queue = 'uncertain';
      throw e;
    }
    w.changes.queue = 'uncertain';
    const queue = queueOf(lead.ref);
    const isThere = async (): Promise<boolean> => (await lead.source()).uri === queue;
    let now = affected;
    if (!(await isThere())) {
      const taken = await this.#sure(() => lead.take(affected, queue), isThere);
      if (taken !== 'confirmed') return taken;
      now = (await this.#group(lead, lead, refs, 'station')).affected;
    }
    const gone = await this.#sure(
      () => lead.goTo(now, first),
      async () => (await lead.track()).position === first,
    );
    if (gone === 'confirmed') w.changes.queue = 'selected';
    return gone;
  }
  /** What the owner has saved, by its name there. */
  async favourites(ask: AskPlayer, ref: string): Promise<string[]> {
    return (await new Player(ref, ask).saved()).map((x) => x.title);
  }

  async #nextFor(p: Player, ask: AskPlayer, w: Attempt): Promise<Said> {
    const request = w.request ?? {};
    const rule = request instanceof RuleSkips ? request : undefined;
    const { lead, refs: initial } = await this.#playbackGroup(p, ask, rule !== undefined);
    // Even on a cache hit, a new member may carry this queue into the next retry.
    const previous = rule?.previous(p.ref, initial);
    const skips = this.#skips.get(request) ?? new Map<string, Skip>();
    const last = skips.get(lead.ref);
    if (last !== undefined) {
      // On a retry this room may already have turned down members of its former group.
      const shared = last.said.finally(() => {
        for (const [ref, name] of last.changes.lower) w.changes.lower.set(ref, name);
        for (const [ref, name] of last.changes.unsure) w.changes.unsure.set(ref, name);
      });
      // Wait for an in-flight confirmation, but keep this room's own answer if two groups merged.
      return rule === undefined ? shared : shared.then((result) => rule.previous(p.ref, initial) ?? result);
    }
    if (previous !== undefined) return previous;
    let writing = false;
    let taken: SkipResult | undefined;
    const beforeWrite = (refs: readonly string[]): void => {
      if (writing) return;
      // Reductions can run in parallel. They must all use the same decision, even on a late reply.
      taken ??= rule?.claim(p.ref, refs);
      if (taken !== undefined) throw new AlreadySkipped(taken);
      writing = true;
    };
    const said = this.#inTurn<Said>(`${lead.ref} plays`, async () => {
      // Some begin to play with it.
      const playing = (await lead.transport()) === 'playing';
      const refs = playing ? undefined : (await this.#group(p, lead)).refs;
      const check = () => this.#group(p, lead, refs);
      if (refs !== undefined) {
        const found = rule?.previous(p.ref, refs);
        if (found !== undefined) return found;
        const guarded: AskPlayer = (ref, q, what, affected) => {
          if (what === 'act') beforeWrite(refs);
          return ask(ref, q, what, affected);
        };
        await this.#allWithin(refs, guarded, w, check);
      }
      const before = await lead.track();
      const { affected, refs: members } = await check();
      const isOther = async (): Promise<boolean> => {
        const after = await lead.track();
        return before.position !== null && after.position !== null && after.position !== before.position;
      };
      beforeWrite(members);
      const result = await this.#sure(
        () => lead.next(affected),
        () => this.#soon(isOther),
      );
      // It has taken it. The same title again is one that repeats, and nothing else will ever say so.
      if (result !== 'sent' && result !== 'confirmed') return result;
      rule?.confirm(members);
      return 'confirmed';
    }).catch((e: unknown) => {
      if (e instanceof AlreadySkipped) return e.result;
      // Share an in-flight read, but let the next attempt make its own after a timeout.
      if (!writing && isSilent(e)) skips.delete(lead.ref);
      throw e;
    });
    skips.set(lead.ref, { said, changes: w.changes });
    this.#skips.set(request, skips);
    return said;
  }
  /** One that was put on mute and is asked for a volume is meant to be heard, but never before it is as loud as that. */
  async #loud(p: Player, n: number): Promise<Said> {
    const result = await this.#setTo(p, n);
    if (result !== 'confirmed' || n === 0) return result;
    try {
      if (!(await p.isMuted())) return result;
      const unmuted = await this.#sure(
        () => p.unmute(n),
        async () => !(await p.isMuted()),
      );
      if (unmuted === 'confirmed') return unmuted;
    } catch (e) {
      if (!(e instanceof CannotDo || isItsOwn(e))) throw e;
    }
    throw new PartialStart(`I set the volume to ${n}, but couldn't confirm that the speaker came off mute.`);
  }
  #setTo = (p: Player, n: number): Promise<Said> =>
    this.#sure(
      () => p.setVolume(n),
      async () => (await p.volume()) === n,
    );
  async #step(p: Player, step: number, most: number): Promise<Said> {
    const now = await p.volume();
    const to = stepped(now, step, most);
    // On mute it is as quiet as it gets, and stays so.
    if (step < 0) return this.#setTo(p, to);
    // How loud one on mute stands nobody has heard, so it does not come back louder than it may be.
    if (await p.isMuted()) return this.#loud(p, Math.min(to, most));
    return to === now ? 'confirmed' : this.#setTo(p, to);
  }
  async #join(p: Player, other: Player, ask: AskPlayer, w: Attempt): Promise<Said> {
    const { lead } = await this.#playbackGroup(other, ask);
    const isThere = async (): Promise<boolean> => {
      if (lead.ref !== p.ref && (await p.source()).follows !== lead.ref) return false;
      await this.#joined(p, lead, other.ref);
      return true;
    };
    if (await isThere()) return 'confirmed';
    const { refs } = await this.#group(other, lead, undefined, p);
    const check = () => this.#group(other, lead, refs, p);
    await this.#allWithin([p.ref], ask, w, check);
    const { affected } = await check();
    return this.#sure(() => p.follow(affected, lead.ref), isThere);
  }
  /** The source can name the new leader while the two rooms still play apart. */
  async #joined(p: Player, lead: Player, other: string): Promise<Group> {
    const groups = await p.groups();
    const group = groupFor(groups, p.ref);
    if (group?.lead !== lead.ref || groupFor(groups, lead.ref) !== group || groupFor(groups, other) !== group)
      throw new ConnectionError('bad_answer');
    return group;
  }
  async #playbackGroup(p: Player, ask: AskPlayer, checkLeader = false) {
    const playing = await leadOf(p, ask);
    // A follower can still name its former leader. Check before sharing even a completed Next.
    const check = checkLeader || playing.lead.ref !== p.ref || this.#notMine().length > 0;
    const refs = check ? (await this.#group(p, playing.lead)).refs : [];
    return { ...playing, refs };
  }
  #ours(refs: readonly string[]): void {
    const excluded = this.#notMine();
    if (refs.some((ref) => excluded.includes(ref)))
      throw new CannotDo('A speaker in this group is marked “Not mine”.');
  }
  /** Compare each side of a join separately. A change of rooms needs a new decision about their volume. */
  #stillTogether(groups: Group[], expected: readonly Membership[]): void {
    if (groups.length === 0) throw new CannotDo("I couldn't check the speaker group.");
    for (const { lead, refs } of expected) {
      const current = groupFor(groups, lead);
      if (current !== undefined) this.#ours([current.lead, ...refsOf([current])]);
      if (
        current?.lead !== lead ||
        current.members.length !== refs.length ||
        new Set(refs).size !== refs.length ||
        refs.some((ref) => groupFor(groups, ref) !== current)
      )
        throw new CannotDo('The speaker group changed.');
    }
  }
  /** Look again after the last wait, including a track read or a volume readback. */
  async #group(
    p: Player,
    lead: Player,
    checked?: readonly string[],
    move?: Player | 'station',
  ): Promise<CheckedGroup> {
    const groups = await lead.groups();
    const mine = groups.filter((g) => g.lead === lead.ref || g.members.some((m) => m.ref === p.ref));
    const [group] = mine;
    const refs = refsOf(mine);
    if (
      mine.length !== 1 ||
      group?.lead !== lead.ref ||
      !refs.includes(p.ref) ||
      !refs.includes(lead.ref) ||
      new Set(refs).size !== refs.length
    )
      throw new CannotDo('The speaker group changed.');
    const affected = [{ lead: group.lead, refs }];
    if (move instanceof Player) {
      const from = groups.filter((g) => g.members.some((m) => m.ref === move.ref));
      const [origin] = from;
      if (from.length !== 1 || origin === undefined || origin === group)
        throw new CannotDo('The speaker group changed.');
      affected.push({ lead: origin.lead, refs: refsOf(from) });
    }
    this.#ours(involved(affected));
    if (
      checked !== undefined &&
      (refs.some((ref) => !checked.includes(ref)) || (move !== 'station' && refs.length !== checked.length))
    )
      throw new CannotDo('The speaker group changed.');
    return { refs, affected };
  }
  /**
   * Before any of these begins to sound: somebody may have left it louder than the owner allows. Each has a limit of its
   * own. When one does not come under it, or does not say how loud it is, nothing begins.
   */
  async #allWithin(
    refs: readonly string[],
    ask: AskPlayer,
    w: Attempt,
    check: () => Promise<CheckedGroup>,
  ): Promise<void> {
    const [tooLoud, unheard]: [string[], string[]] = [[], []];
    const { lower, unsure } = w.changes;
    let stopped: CannotDo | undefined;
    let ownError: unknown;
    let silentReads = 0;
    await atOnce(ASK_AT_ONCE, refs, async (ref) => {
      const { name, most } = w.allowed(ref);
      const p = new Player(ref, ask);
      let expired = false;
      let sent = false;
      let checked = false;
      const lowerIfNeeded = async (): Promise<boolean> => {
        const goal = this.#notOver(ref, most);
        const before = await p.volume();
        // A read can come back after the deadline. It must not start a write then.
        if (expired) return true;
        if (before <= most) {
          w.volumes.set(ref, before);
          return true;
        }
        const { affected } = await check();
        if (expired) return true;
        const set = async (): Promise<void> => {
          sent = true;
          try {
            await p.setVolume(goal(), affected);
          } catch (e) {
            if (!isSilent(e)) sent = false;
            throw e;
          }
        };
        const isLow = async (): Promise<boolean> => {
          const now = await p.volume();
          checked = true;
          if (!expired && now < before) lower.set(ref, name);
          if (!expired && now <= most) w.volumes.set(ref, now);
          return now <= most;
        };
        return (await this.#sure(set, isLow)) === 'confirmed';
      };
      try {
        const late = (): Error => {
          expired = true;
          return new ConnectionError('server_unreachable');
        };
        // The one that was asked has the time of the act, and its silence is that of the act.
        const work = lowerIfNeeded();
        const isLow = await (ref === w.ref ? work : withDeadline(this.#clock, QUIET_MS, work, late));
        if (!isLow) tooLoud.push(name);
      } catch (e) {
        if (e instanceof CannotDo) {
          stopped = e;
          return;
        }
        if (!isItsOwn(e)) throw e;
        // Even a refusal from the room that was asked must wait for the other rooms' writes.
        if (ref === w.ref) ownError = e;
        if (checked) tooLoud.push(name);
        else if (sent) unsure.set(ref, name);
        else {
          unheard.push(name);
          if (isSilent(e) && reasonOf(e) !== 'bad_answer') silentReads++;
        }
      }
    });
    if (stopped !== undefined) throw stopped;
    if (changed(w.changes) && (unsure.size > 0 || tooLoud.length + unheard.length > 0))
      throw new PartialStart(partialStart(w, undefined, tooLoud, unheard));
    if (ownError instanceof Error) throw ownError;
    // A rule can retry its reads. Refusals, unconfirmed reductions and partial effects stay final.
    if (
      w.value === 'next' &&
      w.request instanceof RuleSkips &&
      tooLoud.length === 0 &&
      silentReads > 0 &&
      silentReads === unheard.length
    )
      throw new ConnectionError('server_unreachable');
    if (tooLoud.length + unheard.length > 0) throw new CannotDo(notTurnedDown(tooLoud, unheard));
  }
  /** What it does once it has made up its mind. */
  async #soon(isSo: () => Promise<boolean>): Promise<boolean> {
    for (let i = 1; ; i++) {
      if (await isSo()) return true;
      if (i >= LOOKS) return false;
      await pause(this.#clock, LOOK_MS);
    }
  }
  /**
   * Asks for something once and then looks whether it is so. An answer that got lost is looked up and never asked for a
   * second time: it may have been done. A no counts only when it is not so already.
   */
  async #sure(ask: () => Promise<unknown>, isSo: () => Promise<boolean>): Promise<Said> {
    let isLost = false;
    try {
      await ask();
    } catch (e) {
      if (e instanceof PlayerSaidNo) {
        if (e.code !== 800 && (await isSo())) return 'confirmed';
        throw new WriteRefused(e.code);
      }
      if (!isSilent(e)) throw e;
      isLost = true;
    }
    try {
      if (await isSo()) return 'confirmed';
    } catch (e) {
      // A refusal to answer the readback says nothing about an act already sent.
      if (e instanceof PlayerSaidNo) throw new ConnectionError('bad_answer');
      throw e;
    }
    return isLost ? 'no_answer' : 'sent';
  }
}

interface Wished {
  readonly volume: number;
  isOver: boolean;
}

/** Wishes of one sort undo each other. A step, a title and a group are each their own, and none of them is left out. */
const sortOf = (value: Value): 'plays' | 'volume' | undefined =>
  value === 'playing' || value === 'paused'
    ? 'plays'
    : isObject(value) && 'volume' in value
      ? 'volume'
      : undefined;

/** The favourite with this name, or without one the first station. */
async function chosenOf(p: Player, name: string | undefined): Promise<Saved> {
  const all = await p.saved();
  if (name === undefined) {
    const station = all.find((x) => isRadio(x.uri));
    if (station === undefined) throw new CannotDo(NO_STATION);
    return station;
  }
  const at = savedAs(
    name,
    all.map((x) => x.title),
  );
  const found = typeof at === 'number' ? all[at] : undefined;
  if (found === undefined) throw new CannotDo(at === 'several' ? severalSaved(name) : noneSaved(name));
  return found;
}
/** Null: silent, or it has said no. */
function silently(e: unknown): null {
  if (isItsOwn(e)) return null;
  throw e;
}
/** The first that says something. Null when each of them is silent. What is no matter of one speaker is thrown. */
async function firstOf<T>(refs: readonly string[], fn: (ref: string) => Promise<T>): Promise<T | null> {
  try {
    return await Promise.any(refs.map(fn));
  } catch (e) {
    const all = (e instanceof AggregateError ? e.errors : [e]) as Error[];
    const other = all.find((x) => !isItsOwn(x));
    if (other !== undefined) throw other;
    return null;
  }
}
/** Each of them, so many at a time. */
async function atOnce<T>(n: number, all: readonly T[], fn: (x: T) => Promise<void>): Promise<void> {
  const left = [...all];
  const work = async (): Promise<void> => {
    for (let x = left.shift(); x !== undefined; x = left.shift()) await fn(x);
  };
  await Promise.all(Array.from({ length: Math.min(n, all.length) }, work));
}
const refsOf = (groups: readonly Group[]): string[] => groups.flatMap((g) => g.members.map((m) => m.ref));
/** A room must be listed once, and cannot also lead a different group. */
function groupFor(groups: readonly Group[], ref: string): Group | undefined {
  const mine = groups.filter((g) => g.lead === ref || g.members.some((m) => m.ref === ref));
  const [group] = mine;
  return mine.length === 1 && group?.members.filter((m) => m.ref === ref).length === 1 ? group : undefined;
}
/** The coordinator plays along even when the member list omits it. */
const withOf = (g: Group, ref: string): string[] =>
  [...new Set([...g.members.map((m) => m.ref), g.lead])].filter((m) => m !== ref);

/** A follower and the leader it names must agree on who leads. */
async function leadOf(p: Player, ask: AskPlayer): Promise<{ lead: Player; source: Source }> {
  const source = await p.source();
  if (source.follows === undefined) return { lead: p, source };
  const lead = new Player(source.follows, ask);
  const playing = await lead.source();
  if (playing.follows !== undefined) throw new CannotDo('The speaker group changed.');
  return { lead, source: playing };
}
/** Null while it changes: what it was is over, and what comes is not there yet. */
async function playsOf(lead: Player): Promise<JsonObject | null> {
  const play = await lead.transport();
  if (play === 'changing') return null;
  // A refresh can see a room listed alone before its source has stopped following the old leader.
  const source = await lead.source();
  if (source.follows !== undefined) return null;
  const track = await lead.track();
  const radio = isRadio(source.uri);
  const [title, by] = TV.test(source.uri)
    ? ['TV', undefined]
    : radio
      ? [source.station ?? track.title, source.station === undefined ? undefined : track.title]
      : [track.title, track.by];
  const said = Object.entries({ title, by }).flatMap(([k, v]) => {
    const text = shownText(v ?? '');
    return text === '' ? [] : [[k, text]];
  });
  return { play, ...(radio ? { radio } : {}), ...(Object.fromEntries(said) as JsonObject) };
}
async function soundOf(p: Player): Promise<JsonObject> {
  const [volume, muted] = [await p.volume(), await p.isMuted()];
  return { volume, ...(muted ? { muted } : {}) };
}
