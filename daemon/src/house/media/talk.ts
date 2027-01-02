import type { HouseView, MessageBlock } from '@xinu/proto';
import { withDeadline } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import { orderRun } from '../../engine/again.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Clock } from '../../ports.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../../runtime/turn-handlers.ts';
import type { Tx } from '../../store/index.ts';
import { OWN } from '../far/where.ts';
import { type OneHouse, chosen, housesIn, readIn } from '../far/which.ts';
import type { House } from '../house.ts';
import { type Value, isOfNow, stateOf } from '../model.ts';
import { namedIn } from '../orders.ts';
import { groupOf } from '../plays-with.ts';
import { type PartRow, readParts } from '../rows.ts';
import type { HouseTalk } from '../talk.ts';
import type { Target } from '../acts.ts';
import { stepIn, volumeIn } from '../volume.ts';
import { ALREADY_ALONG, NOTHING_PLAYS, listed, partName, playsAlong } from '../words.ts';
import {
  type MediaSaid,
  type MediaWish,
  type NameSaid,
  mediaSaid,
  namesSaid,
  withoutSpotify,
} from './said.ts';
import { savedAs } from './saved.ts';

/** For so long at most "quieter" is about what was last asked for in this talk, when nothing else was said since. */
const REMEMBERED_MS = 30 * 60_000;
const MOST_TALKS = 100;
/** Somebody may have used the app of the maker since. With no answer within this, what is known counts. */
const LOOK_MS = 2_500;

/** What was last asked of speakers in a talk. */
interface Last {
  at: number;
  /** The message that asked for it, and its run. */
  message: string;
  runId: string;
  parts: string[];
  wish: Exclude<MediaWish, { do: 'same' }>;
}
/** `ask`: any of them can be meant. `line`: there is nothing to do, and why. */
type Plan =
  | { targets: Target[]; also: string; last: Pick<Last, 'parts' | 'wish'> }
  | { ask: string[]; value: Value }
  | { line: string };

const textIn = (blocks: string): string =>
  (JSON.parse(blocks) as MessageBlock[]).flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
const mediaOf = (p: PartRow): { play?: unknown } =>
  (stateOf(p.state, 'media')?.value ?? {}) as { play?: unknown };
const isPlaying = (p: PartRow): boolean => isOfNow(p.reach) && mediaOf(p).play === 'playing';
const hasSaved = (p: PartRow): boolean => p.limits.plays?.includes('favourite') === true;
const isSpeaker = (p: PartRow): boolean => p.abilities.includes('media') && p.limits.plays !== undefined;

interface MediaParts {
  house: House;
  talk: HouseTalk;
  clock: Clock;
  /** Says why nothing here steers Spotify, and what works in its place. */
  noSpotify: (t: Tx, at: { threadId: string; runId: string }) => undefined;
}

/** "Quieter", "pause everywhere", "the same in the living room": code reads it, and knows of what it is said. */
export class MediaTalk {
  readonly #p: MediaParts;
  readonly #last = new Map<string, Last>();

  constructor(p: MediaParts) {
    this.#p = p;
    p.talk.onAsked((t, { threadId, runId }, targets) => {
      if (runId !== undefined) this.#noteAsked(t, threadId, runId, targets);
    });
  }

  async handle(m: FirstMessage, ctx: HandlerContext): Promise<HandlerAnswer> {
    const { talk, clock } = this.#p;
    const all = ctx.read((r) => readParts(r).filter(isSpeaker));
    const bare = withoutSpotify(m.words);
    if (all.length === 0 && bare === null) return 'pass';
    const at = { ...m, words: bare ?? m.words };
    const read = ctx.read((r) =>
      this.#inOneHouse(r, at, all, (view, ids, words) => mediaSaid(words, view, ids)),
    );
    const names =
      read !== null
        ? null
        : ctx.read((r) =>
            this.#inOneHouse(r, at, all, (view, ids, words) => {
              const found = namesSaid(words, view, ids);
              return found.length === 0 ? null : found;
            }),
          );
    const one = read ?? names;
    const speakers = one?.speakers ?? all;
    const ids = new Set(speakers.map((p) => p.id));
    const said = names === null ? (read?.means ?? null) : await this.#saved(names.means, speakers);
    // What came from there may well play on a speaker of the house, and that one can be paused.
    const isHeard =
      said !== null && (said.wish.do === 'favourite' || !['play', 'same'].includes(said.wish.do));
    const plays = speakers.some(isPlaying);
    if (bare !== null && !(isHeard && (plays || said.wish.do === 'favourite'))) {
      if (!ctx.read((r) => this.#isOfMusic(r, bare, all))) return 'pass';
      return { handled: (t) => this.#p.noSpotify(t, { threadId: m.threadId, runId: m.runId }) };
    }
    const last = ctx.read((r) => this.#lastBefore(r, m));
    // "Quieter" by itself needs no talk before it while something plays. "Next one" and "skip it" can mean a task just as
    // well: once something else was said, a model reads them, which knows the talk. With the name of a service it is music.
    const isAlone = said?.isLoose === true && last?.isJustSaid !== true && bare === null;
    if (said === null || (isAlone && said.wish.do !== 'step')) return 'pass';
    // The music plays, and the heating was just spoken of: which of the two "it" is, a model reads from the talk.
    if (isAlone && said.isVague && ctx.read((r) => this.#isOfOther(r, m, ids))) return 'pass';
    await this.#look(speakers);
    const speakersNow = (r: Reader): PartRow[] => readParts(r).filter((p) => isSpeaker(p) && ids.has(p.id));
    const found = ctx.read((r) => {
      const row = r.prepare('SELECT device_id, created_at FROM messages WHERE id = ?').get([m.id]);
      const all = speakersNow(r);
      const playing = all.filter(isPlaying).map((p) => p.id);
      const mine = last?.isJustSaid === true || last?.parts.some((id) => playing.includes(id)) ? last : null;
      return {
        plan: isAlone && playing.length === 0 ? null : planOf(said, all, mine),
        cause: `you:${String(row?.['device_id'])}` as const,
        age: clock.now() - Number(row?.['created_at'] ?? 0),
      };
    });
    const { plan } = found;
    if (plan === null) return 'pass';
    const place = { threadId: m.threadId, runId: m.runId };
    return {
      handled: (t) => {
        if ('line' in plan) return talk.say(t, place, plan.line);
        if ('ask' in plan) return talk.which(t, place, plan.ask, { ability: 'media', value: plan.value });
        this.#remember(m.threadId, { ...plan.last, at: clock.now(), message: m.id, runId: m.runId });
        if (one !== null) talk.last.keep(m.threadId, one.home);
        return talk.carry(t, place, plan.targets, { ...found, also: plan.also });
      },
    };
  }

  /** Whether it asks for music at all, wherever that would play. */
  #isOfMusic(r: Reader, words: string, all: readonly PartRow[]): boolean {
    const [view, ids] = [this.#p.house.view(r), new Set(all.map((p) => p.id))];
    return mediaSaid(words, view, ids) !== null || namesSaid(words, view, ids).length > 0;
  }
  /**
   * What is said in the one house of which it is said. Null: it means nothing here, or nobody can tell which house it is.
   */
  #inOneHouse<T>(
    r: Reader,
    m: FirstMessage,
    all: readonly PartRow[],
    read: (view: HouseView, speakers: ReadonlySet<string>, words: string) => T | null,
  ): { means: T; speakers: PartRow[]; home: string } | null {
    const { house, talk } = this.#p;
    const speakersOf = ({ id }: OneHouse): PartRow[] => all.filter((p) => (p.home ?? OWN) === id);
    const { readings } = readIn(m.words, housesIn(house.view(r)), (words, h) => {
      const there = speakersOf(h);
      return there.length === 0 ? null : read(h.view, new Set(there.map((p) => p.id)), words);
    });
    const row = r.prepare('SELECT device_id FROM messages WHERE id = ?').get([m.id]);
    const one = chosen(r, readings, {
      device: String(row?.['device_id']),
      last: talk.last.in(m.threadId),
    });
    if (one === null) return null;
    return { means: one.means, speakers: speakersOf(one.house), home: one.house.id };
  }

  /** Of what they may have named that which is saved there. Null: nothing is called so, and they may mean anything. */
  async #saved(names: readonly NameSaid[], speakers: readonly PartRow[]): Promise<MediaSaid | null> {
    const able = speakers.filter((p) => hasSaved(p) && isOfNow(p.reach));
    // One list is that of its whole household, so one speaker of each account is asked.
    const asked = [...new Map(able.map((p) => [p.via?.account ?? p.id, p.id])).values()];
    const lists = await Promise.all(asked.map((id) => this.#p.house.favourites(id)));
    const found = names.find((n) => lists.some((titles) => savedAs(n.name, titles) !== 'none'));
    if (found === undefined) return null;
    const { name, place, isEverywhere } = found;
    return { wish: { do: 'favourite', name }, place, isEverywhere, isLoose: false };
  }

  /** What music was last asked for here. `isJustSaid`: nothing else was said since, and it is not long ago. */
  #lastBefore(r: Reader, m: FirstMessage): (Last & { isJustSaid: boolean }) | null {
    const last = this.#last.get(m.threadId);
    if (last === undefined) return null;
    const isOver =
      this.#p.clock.now() - last.at > REMEMBERED_MS ||
      r
        .prepare(
          `SELECT 1 AS n FROM messages WHERE thread_id = ?1
             AND n > (SELECT n FROM messages WHERE id = ?2) AND n < (SELECT n FROM messages WHERE id = ?3)
             AND (role = 'owner' OR run_id IS NOT ?4) LIMIT 1`,
        )
        .get([m.threadId, last.message, m.id, last.runId]) !== undefined;
    return { ...last, isJustSaid: !isOver };
  }
  /** A sentence that code does not read a bot carries out, and "quieter" after it is about the same speaker. */
  #noteAsked(t: Tx, threadId: string, runId: string, targets: readonly Target[]): void {
    const speakers = new Set(
      readParts(t)
        .filter(isSpeaker)
        .map((p) => p.id),
    );
    const of = targets.filter((x) => x.ability === 'media' && speakers.has(x.part));
    const message = t
      .prepare(
        `SELECT id FROM messages WHERE run_id = ${orderRun('?')} AND role = 'owner' ORDER BY n DESC LIMIT 1`,
      )
      .get([runId])?.['id'];
    const [first] = of;
    if (first === undefined || typeof message !== 'string') return;
    const last = { parts: of.map((x) => x.part), wish: wishIn(first.value) };
    this.#remember(threadId, { ...last, at: this.#p.clock.now(), message, runId });
  }
  /**
   * Whether this talk was last about a thing at home that is no speaker. What the owner and the bot said last counts, and
   * where they name nothing, the last card of the house.
   */
  #isOfOther(r: Reader, m: FirstMessage, speakers: ReadonlySet<string>): boolean {
    const since = this.#p.clock.now() - REMEMBERED_MS;
    const lastOf = r.prepare(
      `SELECT blocks FROM messages WHERE thread_id = ?1 AND role = ?2 AND created_at >= ?3
         AND n < (SELECT n FROM messages WHERE id = ?4) ORDER BY n DESC LIMIT 1`,
    );
    const said = ['owner', 'bot'].flatMap((role) => {
      const row = lastOf.get([m.threadId, role, since, m.id]);
      return row === undefined ? [] : [...namedIn(this.#p.house, r, textIn(String(row['blocks'])))];
    });
    if (said.length > 0) return !said.some((id) => speakers.has(id));
    const card = r
      .prepare(
        `SELECT body ->> '$.parts' AS parts FROM cards WHERE thread_id = ? AND kind = 'house' AND created_at >= ?
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get([m.threadId, since]);
    const shown = card === undefined ? [] : (JSON.parse(String(card['parts'])) as string[]);
    return shown.length > 0 && !shown.some((id) => speakers.has(id));
  }
  #remember(thread: string, last: Last): void {
    this.#last.delete(thread);
    this.#last.set(thread, last);
    if (this.#last.size > MOST_TALKS) this.#last.delete(this.#last.keys().next().value as string);
  }
  /** Asks once what plays where, when what is known of it is old. One question brings all speakers of an account. */
  async #look(speakers: readonly PartRow[]): Promise<void> {
    const { house, clock } = this.#p;
    const isOld = (p: PartRow): boolean => {
      const told = stateOf(p.state, 'media');
      return told === undefined || house.acts.isOld(p, told);
    };
    const old = new Map(speakers.filter(isOld).map((p) => [p.via?.account ?? p.id, p.id]));
    if (old.size === 0) return;
    const late = (): Error => new XinuError('timeout', 'the speakers take their time');
    const all = Promise.allSettled([...old.values()].map((id) => house.read(id)));
    await withDeadline(clock, LOOK_MS, all, late).catch(() => undefined);
  }
}

/** What is done where. Null: nobody can tell what is meant, so a model reads the sentence. */
export function planOf(said: MediaSaid, speakers: readonly PartRow[], last: Last | null): Plan | null {
  const by = (ids: readonly string[]): PartRow[] => speakers.filter((p) => ids.includes(p.id));
  const { wish, isEverywhere } = said;
  const place = said.place === null || isEverywhere ? null : by(said.place);
  if (wish.do === 'same') return sameThere(said, speakers, last);
  const there = speakers.filter((p) => isOfNow(p.reach));
  const playing = there.filter(isPlaying);
  const isForPlaying = wish.do === 'pause' || wish.do === 'next' || (wish.do === 'step' && isEverywhere);
  if (place === null && isForPlaying && playing.length === 0) return { line: NOTHING_PLAYS };

  let of = place ?? (isEverywhere ? (isForPlaying ? playing : there) : implied(there, playing, last));
  // In a room with two of them the one that plays is meant.
  if (place !== null && isForPlaying && place.some(isPlaying)) of = place.filter(isPlaying);
  const value = valueOf(wish);
  if (of.length === 0) return there.length === 0 ? null : { ask: there.map((p) => p.id), value };

  const isOfGroup = ['play', 'pause', 'next', 'radio', 'favourite'].includes(wish.do);
  const leads = isOfGroup ? onePerGroup(of) : of;
  if (wish.do === 'next' && place === null && !isEverywhere && leads.length > 1)
    return { ask: leads.map((p) => p.id), value };
  const [first, ...others] = leads;
  const targets =
    (wish.do === 'radio' || wish.do === 'favourite') && first !== undefined
      ? // One station in several rooms is one music, and not the same twice with an echo.
        [target(first, value), ...others.map((p) => target(p, { with: first.id }))]
      : leads.map((p) => target(p, value));
  return {
    targets,
    also: isOfGroup ? alongOf(leads, speakers) : '',
    last: { parts: of.map((p) => p.id), wish },
  };
}

/** Of what is spoken when no place is named: what was just asked for, else what plays, else the only one there is. */
function implied(there: readonly PartRow[], playing: PartRow[], last: Last | null): readonly PartRow[] {
  const mine = there.filter((p) => last?.parts.includes(p.id) === true);
  const heard = mine.filter(isPlaying);
  if (heard.length > 0) return heard;
  if (playing.length > 0) return playing;
  if (mine.length > 0) return mine;
  return there.length === 1 ? there : [];
}

/** "The same in the living room": it plays along, or it is made quieter or paused as well. */
function sameThere(said: MediaSaid, speakers: readonly PartRow[], last: Last | null): Plan | null {
  if (said.place === null) return null;
  const { place } = said;
  const there = speakers.filter((p) => place.includes(p.id));
  const all = [...new Set([...(last?.parts ?? []), ...place])];
  const outside = speakers.filter((p) => !place.includes(p.id) || said.isEverywhere);
  // A room in which nothing plays is not meant to be quieter: what plays elsewhere is wanted there.
  const isMusic = !there.some(isPlaying) && outside.some(isPlaying);
  const isDone = last !== null && ['pause', 'step', 'volume'].includes(last.wish.do) && !isMusic;
  if (last !== null && (isDone || last.wish.do === 'alone')) {
    const plan = planOf({ ...said, wish: last.wish }, speakers, last);
    return plan !== null && 'targets' in plan ? { ...plan, last: { parts: all, wish: last.wish } } : plan;
  }
  const mine = outside.filter((p) => last?.parts.includes(p.id) === true);
  const groups = onePerGroup(outside.filter(isPlaying));
  const source = mine.find(isPlaying) ?? mine[0] ?? (groups.length === 1 ? groups[0] : undefined);
  if (source === undefined) return null;
  const along = groupOf(source);
  const joining = there.filter((p) => !along.includes(p.id));
  if (joining.length === 0) return { line: ALREADY_ALONG };
  return {
    targets: joining.map((p) => target(p, { with: source.id })),
    also: '',
    last: { parts: all, wish: last?.wish.do === 'radio' ? last.wish : { do: 'play' } },
  };
}

const target = (p: PartRow, value: Value): Target => ({ part: p.id, ability: 'media', value });
function valueOf(wish: Exclude<MediaWish, { do: 'same' }>): Value {
  if (wish.do === 'step') return { step: wish.by };
  if (wish.do === 'volume') return { volume: wish.to };
  if (wish.do === 'favourite') return { favourite: wish.name };
  return wish.do === 'play' ? 'playing' : wish.do === 'pause' ? 'paused' : wish.do;
}
/** The wish that an act carries out. One that joins a room to another wants to hear what plays there. */
function wishIn(value: Value): Last['wish'] {
  const volume = volumeIn(value ?? undefined);
  if (volume !== undefined) return { do: 'volume', to: volume };
  const by = stepIn(value);
  if (by !== 0) return { do: 'step', by };
  if (value === 'paused') return { do: 'pause' };
  return value === 'next' || value === 'radio' || value === 'alone' ? { do: value } : { do: 'play' };
}
/** Those that play together do it as one, so one of them is asked for all. */
function onePerGroup(of: readonly PartRow[]): PartRow[] {
  const leads: PartRow[] = [];
  for (const p of of) if (!leads.some((l) => groupOf(l).includes(p.id))) leads.push(p);
  return leads;
}
/** Those that go along with it, by name: the card shows only the one that was asked. */
function alongOf(leads: readonly PartRow[], all: readonly PartRow[]): string {
  const others = new Set(leads.flatMap(groupOf));
  const names = all.filter((p) => others.has(p.id) && !leads.includes(p)).map(partName);
  return names.length === 0 ? '' : ` ${playsAlong(listed(names), names.length)}`;
}
