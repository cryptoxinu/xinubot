import { withDeadline } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import { worksByMode } from '../../policy/access.ts';
import type { Clock } from '../../ports.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../../runtime/turn-handlers.ts';
import type { Reader } from '../../engine/rows.ts';
import { OWN } from '../far/where.ts';
import { type OneHouse, chosen, housesIn, readIn } from '../far/which.ts';
import type { House } from '../house.ts';
import { type Value, isOfNow, stateOf } from '../model.ts';
import { groupOf } from '../plays-with.ts';
import { type PartRow, readParts } from '../rows.ts';
import type { HouseTalk } from '../talk.ts';
import type { Target } from '../acts.ts';
import { ALREADY_ALONG, NOTHING_PLAYS, listed, playsAlong } from '../words.ts';
import { type MediaSaid, type MediaWish, mediaSaid } from './said.ts';

/** For so long "quieter" is about what was last asked for in this talk. */
const REMEMBERED_MS = 30 * 60_000;
const MOST_TALKS = 100;
/** Somebody may have used the app of the maker since. With no answer within this, what is known counts. */
const LOOK_MS = 2_500;

/** What was last asked of speakers in a talk. */
interface Last {
  at: number;
  parts: string[];
  wish: Exclude<MediaWish, { do: 'same' }>;
}
/** `ask`: any of them can be meant. `line`: there is nothing to do, and why. */
type Plan =
  | { targets: Target[]; also: string; last: Omit<Last, 'at'> }
  | { ask: string[]; value: Value }
  | { line: string };

const mediaOf = (p: PartRow): { play?: unknown } =>
  (stateOf(p.state, 'media')?.value ?? {}) as { play?: unknown };
const isPlaying = (p: PartRow): boolean => isOfNow(p.reach) && mediaOf(p).play === 'playing';
const isSpeaker = (p: PartRow): boolean => p.abilities.includes('media') && p.limits.plays !== undefined;

/** "Quieter", "pause everywhere", "the same in the living room": code reads it, and knows of what it is said. */
export class MediaTalk {
  readonly #p: { house: House; talk: HouseTalk; clock: Clock };
  readonly #last = new Map<string, Last>();

  constructor(p: { house: House; talk: HouseTalk; clock: Clock }) {
    this.#p = p;
  }

  async handle(m: FirstMessage, ctx: HandlerContext): Promise<HandlerAnswer> {
    const { house, talk, clock } = this.#p;
    const all = ctx.read((r) => readParts(r).filter(isSpeaker));
    if (all.length === 0) return 'pass';
    const one = ctx.read((r) => this.#inOneHouse(r, m, all));
    const [said, speakers] = one === null ? [null, []] : [one.means, one.speakers];
    const last = this.#lastIn(m.threadId);
    // "Quieter" by itself needs no talk before it while something plays, and "next" does: it can mean anything.
    const isAlone = said?.isLoose === true && last === null;
    if (said === null || (isAlone && said.wish.do !== 'step')) return 'pass';
    await this.#look(speakers);
    const ids = new Set(speakers.map((p) => p.id));
    const speakersNow = (r: Reader): PartRow[] => readParts(r).filter((p) => isSpeaker(p) && ids.has(p.id));
    const found = ctx.read((r) => {
      const row = r.prepare('SELECT device_id, created_at FROM messages WHERE id = ?').get([m.id]);
      return {
        plan: isAlone && !speakersNow(r).some(isPlaying) ? null : planOf(said, speakersNow(r), last),
        cause: `you:${String(row?.['device_id'])}` as const,
        age: clock.now() - Number(row?.['created_at'] ?? 0),
        isFree: worksByMode(r, { bot: m.bot }),
      };
    });
    const { plan } = found;
    if (plan === null) return 'pass';
    const at = { threadId: m.threadId, runId: m.runId };
    return {
      handled: (t) => {
        if ('line' in plan) return talk.say(t, at, plan.line);
        if ('ask' in plan) return talk.which(t, at, plan.ask, { ability: 'media', value: plan.value });
        this.#remember(m.threadId, { ...plan.last, at: clock.now() });
        if (one !== null) talk.last.keep(m.threadId, one.home);
        return talk.carry(t, at, plan.targets, { ...found, also: plan.also });
      },
    };
  }

  /** What is said, and the speakers of the one house of which it is said. Null: nobody can tell which house that is. */
  #inOneHouse(
    r: Reader,
    m: FirstMessage,
    all: readonly PartRow[],
  ): { means: MediaSaid; speakers: PartRow[]; home: string } | null {
    const { house, talk } = this.#p;
    const speakersOf = ({ id }: OneHouse): PartRow[] => all.filter((p) => (p.home ?? OWN) === id);
    const among = housesIn(house.view(r));
    const { readings } = readIn(m.words, among, (said, h) => {
      const there = speakersOf(h);
      return there.length === 0 ? null : mediaSaid(said, h.view, new Set(there.map((p) => p.id)));
    });
    const row = r.prepare('SELECT device_id FROM messages WHERE id = ?').get([m.id]);
    const one = chosen(r, readings, {
      device: String(row?.['device_id']),
      last: talk.last.in(m.threadId),
    });
    if (one === null) return null;
    return { means: one.means, speakers: speakersOf(one.house), home: one.house.id };
  }

  #lastIn(thread: string): Last | null {
    const last = this.#last.get(thread);
    return last === undefined || this.#p.clock.now() - last.at > REMEMBERED_MS ? null : last;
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

  const isOfGroup = ['play', 'pause', 'next', 'radio'].includes(wish.do);
  const leads = isOfGroup ? onePerGroup(of) : of;
  if (wish.do === 'next' && place === null && !isEverywhere && leads.length > 1)
    return { ask: leads.map((p) => p.id), value };
  const [first, ...others] = leads;
  const targets =
    wish.do === 'radio' && first !== undefined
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
  return wish.do === 'play' ? 'playing' : wish.do === 'pause' ? 'paused' : wish.do;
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
  const names = all.filter((p) => others.has(p.id) && !leads.includes(p)).map((p) => p.name);
  return names.length === 0 ? '' : ` ${playsAlong(listed(names), names.length)}`;
}
