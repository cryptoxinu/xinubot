import type { JsonObject } from '@xinu/proto';
import { pause } from '../../../clock.ts';
import { ConnectionError, reasonOf } from '../../../connections/oauth.ts';
import { XinuError } from '../../../errors.ts';
import type { Clock } from '../../../ports.ts';
import type { Description, Said } from '../../describe/check.ts';
import type { Done, Thing } from '../../describe/run.ts';
import { type Value, shownText } from '../../model.ts';
import { PLACES } from '../../nears.ts';
import { stepped } from '../../volume.ts';
import { NOTHING_LINED_UP, NO_STATION } from '../../words.ts';
import { type AskPlayer, type Group, Player, PlayerSaidNo, type Source, isRadio, isRef } from './player.ts';

/** The key under which the house hears one speaker, in front of its id. */
export const HEARD_AS = 'sonos:';

/** What the rest of the house asks of a description. The requests are not in it: they are the code beside this file. */
export const SONOS: Description = {
  ...{ v: 1, slug: 'sonos', name: 'Sonos', origin: 'near:sonos' },
  can: {
    reads: ['Your speakers, what plays on them, how loud they are, and which of them play together'],
    asks: ['Play, pause, skip, set the volume, start a station that you saved, and join or part rooms'],
  },
  things: { request: { method: 'POST', path: '/' }, each: '', id: '', name: '', kind: 'speaker' },
  abilities: { media: { set: { method: 'POST', path: '/' }, read: {} } },
};
/** What its speakers can do beside play, pause and volume. */
export const SONOS_PLAYS = ['next', 'radio', 'together', 'step'] as const;

/** So many are asked at once, as there are places for the programs that speak with them. */
const ASK_AT_ONCE = PLACES.length;
/** Between two looks whether a station or the next title has begun, and how many of them there are. */
const LOOK_MS = 250;
const LOOKS = 6;
/** Two rooms of one group that are asked for the next title within this were asked by one wish. */
const SAME_WISH_MS = 1_000;
/** Of the sound of a television on a sound bar. */
const TV = /^x-sonos-(?:htastream|vli.*spdif)/;

/** A speaker that the house has already. */
export interface Known {
  ref: string;
  name: string;
}
export interface SonosWish {
  ref: string;
  value: Value;
  /** The volume above which nothing sets it. */
  most: number;
}
/** `others`: more speakers than this one are something else now. `words`: why it could not be done. */
export type SonosDone = Done & { others?: true; words?: string };
class CannotDo extends Error {}

/** Nobody there, or nobody who speaks so, or its program has ended. */
const isSilent = (e: unknown): boolean =>
  (e instanceof XinuError && (e.code === 'house_no_answer' || e.code === 'house_away')) ||
  (e instanceof ConnectionError && ['bad_answer', 'server_unreachable'].includes(reasonOf(e) ?? ''));
/** It is a matter of this one speaker, as well as an address at which nothing is asked. The others go on. */
const isItsOwn = (e: unknown): boolean =>
  isSilent(e) || e instanceof PlayerSaidNo || (e instanceof XinuError && e.code === 'house_refused');
const isObject = (v: Value): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The speakers of one household or several, each asked by itself. */
export class Sonos {
  readonly #clock: Clock;
  /** The last thing that is done with a speaker, or with what a group plays. What comes later begins after it. */
  readonly #last = new Map<string, Promise<unknown>>();
  /** The newest wish of a sort for a speaker. */
  readonly #newest = new Map<string, number>();
  #wishes = 0;
  /** By the leader of a group: a group goes on once, however many of its rooms were asked to. */
  readonly #skips = new Map<string, { by: string; at: number; said: Promise<Said> }>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /**
   * All speakers with what they are now. `heard`: the ids of those that announce themselves. One that the house has and
   * that is not there is given as silent, so it keeps its room and its names. Throws when none answers.
   */
  async list(ask: AskPlayer, known: readonly Known[], heard: readonly string[]): Promise<Thing[]> {
    let seeds = [...new Set([...heard, ...known.map((k) => k.ref)])].filter(isRef);
    const groups = new Map<string, Group>();
    let hasAnswered = false;
    while (seeds.length > 0) {
      const now = seeds.slice(0, ASK_AT_ONCE);
      const told = await firstOf(now, async (ref) => ({ ref, groups: await new Player(ref, ask).groups() }));
      hasAnswered ||= told !== null;
      for (const g of told?.groups ?? []) groups.set(g.lead, g);
      const isOver = new Set([
        ...(told === null ? now : [told.ref]),
        ...[...groups.values()].flatMap((g) => g.members.map((m) => m.ref)),
      ]);
      // What is left is of another household, or is off.
      seeds = seeds.filter((ref) => !isOver.has(ref));
    }
    if (!hasAnswered) throw new ConnectionError('server_unreachable');
    const all = new Map((await this.#thingsOf([...groups.values()], ask)).map((x) => [x.ref, x]));
    for (const { ref, name } of known)
      if (!all.has(ref)) all.set(ref, { ref, name, abilities: ['media'], answers: false, states: [] });
    return [...all.values()];
  }
  async #thingsOf(groups: readonly Group[], ask: AskPlayer): Promise<Thing[]> {
    const leads = new Set(groups.map((g) => g.lead));
    const refs = new Set(groups.flatMap((g) => [g.lead, ...g.members.map((m) => m.ref)]));
    const plays = new Map<string, JsonObject | null>();
    const sounds = new Map<string, JsonObject | null>();
    // One speaker is asked all of it before the next one: each has a program of its own while it is asked.
    await atOnce(ASK_AT_ONCE, [...refs], async (ref) => {
      const p = new Player(ref, ask);
      sounds.set(ref, await soundOf(p).catch(silently));
      if (leads.has(ref)) plays.set(ref, await playsOf(p).catch(silently));
    });
    return groups.flatMap((g) =>
      g.members.map(({ ref, name }): Thing => {
        const room = shownText(name);
        const [play, sound] = [plays.get(g.lead) ?? null, sounds.get(ref) ?? null];
        const value = play === null || sound === null ? null : { ...play, ...sound, with: withOf(g, ref) };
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
    // Of two volumes, and of play and pause, the later one counts: the older one that still waits is not even begun.
    return this.#inTurn(w.ref, () =>
      isNewest() ? this.#act(ask, w) : Promise.resolve({ result: 'no_answer', also: [] }),
    );
  }
  #inTurn<T>(of: string, fn: () => Promise<T>): Promise<T> {
    const mine = (this.#last.get(of) ?? Promise.resolve()).then(fn);
    this.#last.set(
      of,
      mine.catch(() => undefined),
    );
    return mine;
  }
  async #act(ask: AskPlayer, w: SonosWish): Promise<SonosDone> {
    const p = new Player(w.ref, ask);
    try {
      const result = await this.#do(p, ask, w).catch((e: unknown) => {
        // 800: somebody has put it into another group since. Nothing was done, so it may be asked once more.
        if (e instanceof PlayerSaidNo && e.code === 800) return this.#do(p, ask, w);
        throw e;
      });
      return result === 'refused' || result === 'no_answer'
        ? { result, also: [] }
        : { result, ...(await this.#after(p, ask, w)) };
    } catch (e) {
      if (e instanceof CannotDo) return { result: 'refused', also: [], words: e.message };
      if (e instanceof PlayerSaidNo) return { result: 'refused', also: [] };
      if (isSilent(e)) return { result: 'no_answer', also: [] };
      throw e;
    }
  }
  /** What it is now. That this could not be read says nothing of whether the wish was done. */
  async #after(p: Player, ask: AskPlayer, { value }: SonosWish): Promise<Pick<SonosDone, 'also' | 'others'>> {
    try {
      const { lead } = await leadOf(p, ask);
      const [plays, sound] = [await playsOf(lead), await soundOf(p)];
      const isOwn = isObject(value) && !('with' in value);
      const group = isOwn
        ? undefined
        : (await p.groups()).find((g) => g.members.some((m) => m.ref === p.ref));
      const together = group === undefined ? {} : { with: withOf(group, p.ref) };
      const isMoved = value === 'alone' || (isObject(value) && 'with' in value);
      return {
        also: plays === null ? [] : [{ ability: 'media', value: { ...plays, ...sound, ...together } }],
        ...(isMoved || (group?.members.length ?? 0) > 1 ? { others: true as const } : {}),
      };
    } catch (e) {
      if (e instanceof PlayerSaidNo || isSilent(e)) return { also: [] };
      throw e;
    }
  }

  async #do(p: Player, ask: AskPlayer, { value, most }: SonosWish): Promise<Said> {
    if (isObject(value)) {
      if (typeof value['volume'] === 'number') return this.#loud(p, Math.min(value['volume'], most));
      if (typeof value['step'] === 'number')
        return this.#loud(p, stepped(await p.volume(), value['step'], most));
      const other = value['with'];
      return typeof other === 'string' && isRef(other)
        ? this.#join(p, new Player(other, ask), ask, most)
        : 'refused';
    }
    if (value === 'alone') {
      const isAlone = async (): Promise<boolean> =>
        (await p.groups()).some((g) => g.lead === p.ref && g.members.every((m) => m.ref === p.ref));
      return (await isAlone()) ? 'confirmed' : this.#sure(p.standAlone, isAlone);
    }
    const { lead, source } = await leadOf(p, ask);
    if (value === 'next') return this.#nextFor(p, lead);
    return this.#inTurn(`${lead.ref} plays`, () => this.#plays(p, lead, source, value, most));
  }
  async #plays(p: Player, lead: Player, source: Source, value: Value, most: number): Promise<Said> {
    if (value === 'paused')
      return (await lead.transport()) === 'paused'
        ? 'confirmed'
        : this.#sure(lead.pause, async () => (await lead.transport()) === 'paused');
    const isPlaying = (): Promise<boolean> => this.#soon(async () => (await lead.transport()) === 'playing');
    if (value === 'playing') {
      if ((await lead.transport()) === 'playing') return 'confirmed';
      if (source.uri === '') throw new CannotDo(NOTHING_LINED_UP);
      await this.#within(p, most);
      return this.#sure(lead.play, isPlaying);
    }
    if (value !== 'radio') return 'refused';
    if (isRadio(source.uri)) {
      if ((await lead.transport()) === 'playing') return 'confirmed';
    } else {
      const [station] = await p.stations();
      if (station === undefined) throw new CannotDo(NO_STATION);
      const taken = await this.#sure(
        () => lead.take(station.uri, station.meta),
        async () => isRadio((await lead.source()).uri),
      );
      if (taken !== 'confirmed') return taken;
    }
    await this.#within(p, most);
    return this.#sure(lead.play, isPlaying);
  }

  #nextFor(p: Player, lead: Player): Promise<Said> {
    const last = this.#skips.get(lead.ref);
    // Another room of the same group, by the same wish.
    if (last !== undefined && last.by !== p.ref && this.#clock.elapsed() - last.at < SAME_WISH_MS)
      return last.said;
    const said = this.#inTurn(`${lead.ref} plays`, () => this.#skip(lead));
    this.#skips.set(lead.ref, { by: p.ref, at: this.#clock.elapsed(), said });
    return said;
  }
  async #skip(lead: Player): Promise<Said> {
    const { mark } = await lead.track();
    const isOther = async (): Promise<boolean> => (await lead.track()).mark !== mark;
    const isOtherSoon = (): Promise<boolean> => this.#soon(isOther);
    const result = await this.#sure(lead.next, isOtherSoon);
    // It has taken it. The same title again is one that repeats, and nothing else will ever say so.
    return result === 'sent' ? 'confirmed' : result;
  }
  async #loud(p: Player, n: number): Promise<Said> {
    // One that was put on mute and is asked for a volume is meant to be heard.
    const isSet = async (): Promise<boolean> => (await p.volume()) === n;
    const result = await this.#sure(() => p.setVolume(n), isSet);
    if (result !== 'no_answer' && n > 0 && (await p.isMuted())) await p.unmute();
    return result;
  }
  async #join(p: Player, other: Player, ask: AskPlayer, most: number): Promise<Said> {
    const { lead } = await leadOf(other, ask);
    if (lead.ref === p.ref) return 'confirmed';
    const isThere = async (): Promise<boolean> => (await p.source()).follows === lead.ref;
    if (await isThere()) return 'confirmed';
    await this.#within(p, most);
    return this.#sure(() => p.follow(lead.ref), isThere);
  }
  /** Before it begins to sound: somebody may have left it louder than the owner allows. */
  async #within(p: Player, most: number): Promise<void> {
    if ((await p.volume()) > most) await p.setVolume(most);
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
      if (e instanceof PlayerSaidNo && e.code !== 800 && (await isSo())) return 'confirmed';
      if (!isSilent(e)) throw e;
      isLost = true;
    }
    if (await isSo()) return 'confirmed';
    return isLost ? 'no_answer' : 'sent';
  }
}

/** Wishes of one sort undo each other. A step, a title and a group are each their own, and none of them is left out. */
const sortOf = (value: Value): 'plays' | 'volume' | undefined =>
  value === 'playing' || value === 'paused'
    ? 'plays'
    : isObject(value) && 'volume' in value
      ? 'volume'
      : undefined;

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
const withOf = (g: Group, ref: string): string[] => g.members.map((m) => m.ref).filter((m) => m !== ref);

/** Whom to ask about what plays. The speaker says itself whom it follows, so no list of groups can be an old one. */
async function leadOf(p: Player, ask: AskPlayer): Promise<{ lead: Player; source: Source }> {
  const source = await p.source();
  if (source.follows === undefined) return { lead: p, source };
  const lead = new Player(source.follows, ask);
  return { lead, source: await lead.source() };
}
/** Null while it changes: what it was is over, and what comes is not there yet. */
async function playsOf(lead: Player): Promise<JsonObject | null> {
  const play = await lead.transport();
  if (play === 'changing') return null;
  const [source, track] = [await lead.source(), await lead.track()];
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
