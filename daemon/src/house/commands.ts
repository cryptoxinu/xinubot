import type { HousePart, HouseView } from '@xinu/proto';
import en from '../../../shared/grammar/house.en.json' with { type: 'json' };
import { classOf, classOfPart } from './classes.ts';
import { type Fact, FactReader } from './facts.ts';
import { type Grammar, Language, type Verb, type Words, wordsOf } from './grammar.ts';
import { type Ability, type Value, isAct, shownText, stateOf } from './model.ts';
import { type Meaning, Names } from './names.ts';
import { settingsOf } from './settings.ts';
import { isOneThing } from '../runtime/one-thing.ts';

/** One thing that is done to one or more parts. */
export interface Act {
  do: 'act';
  parts: string[];
  /** Of many: those that seem to be so already. They are asked as well, as a row can be an old one. */
  same: string[];
  ability: Ability;
  value: Value;
  /** Of "everything" and "all": what was not touched although it is there, and why. */
  left: { part: string; why: 'named' | 'leave_alone' | 'guarded' }[];
  /** "everything", "all lights": more than one name for one thing. */
  many: boolean;
  /** It is one thing by its name, and this act needs the owner's signature (R-477). */
  isGuarded?: true;
}
export interface RunScene {
  do: 'scene';
  group: string;
}
/** What a sentence of the owner asks of the house, with every word of it accounted for (R-475). */
export type Command =
  | Act
  | RunScene
  /** "Turn the lamp on and close the blinds": in the order in which he said them. */
  | { do: 'several'; steps: (Act | RunScene)[] }
  | { do: 'ask'; parts: string[]; words: string; ability: Ability; value: Value }
  /** "Save this as a scene called Dinner", with the name as he wrote it. */
  | { do: 'save'; name: string };

export interface HouseCommands {
  /** Null when a word is left over or can be meant in two ways: then a model reads the sentence. */
  read(text: string, house: HouseView, language: string): Command | null;
}

const GRAMMARS: Readonly<Record<string, Language>> = { en: new Language(en) };
/** A sentence of a command is short. A longer text is talk. */
const MAX_WORDS = 30;

/** What a clause does, and what it is about, so that "it" in the next one is understood. */
type Step =
  | { is: 'acts'; acts: Act[]; about: string[]; isBare: boolean }
  | { is: 'scene'; group: string }
  | { is: 'ask'; ask: Command & { do: 'ask' } }
  /** "but leave the hall light on". */
  | { is: 'except'; parts: string[]; stays: 'on' | 'off' | null };
interface Frame {
  verb: Verb | null;
  rest: Words;
  /** "is" may stand in it, and a thing may be "locked". */
  isSaid: boolean;
}
/** How the wish was put. */
interface Manner {
  words: string[];
  /** "Can you ...": it can ask for a thing as well as whether it can be done. */
  asks: boolean;
  isPolite: boolean;
  isSaid: boolean;
}

const unique = <T>(list: readonly T[]): T[] => [...new Map(list.map((x) => [JSON.stringify(x), x])).values()];
const joined = (words: Words): string => words.join(' ');

class Reader {
  readonly #l: Language;
  readonly #g: Grammar;
  readonly #names: Names;
  readonly #facts: FactReader;

  constructor(l: Language, view: HouseView) {
    this.#l = l;
    this.#g = l.g;
    this.#names = new Names(view, l);
    this.#facts = new FactReader(l);
  }

  read(text: string): Command | null {
    const given = wordsOf(text);
    if (given.length === 0 || given.length > MAX_WORDS) return null;
    const words = this.#l.tidy(given);
    const found = this.#readings(words);
    const all =
      found.length > 0
        ? found
        : unique(
            this.#l.meant(words, this.#names.words()).flatMap((way) => this.#readings(this.#l.tidy(way))),
          );
    return all.length === 1 ? (all[0] ?? null) : null;
  }

  #readings(given: Words): Command[] {
    const manner = this.#mannerOf(given);
    if (manner === null) return [];
    const { words, asks, isPolite, isSaid } = manner;
    const { left, rest } = this.#leading(words);
    const ways = new Sentence(rest, this.#names.inside(rest), this.#l, (clause, before) =>
      this.#clause(clause, before, isSaid),
    ).ways();
    return unique(
      ways.flatMap((steps) => {
        const all = left === null ? steps : [...steps, { is: 'except' as const, parts: left, stays: null }];
        // "Can you dim lights?" asks what can be done, and "can you dim the lights?" asks for it.
        if (asks && !isPolite && all.some((s) => s.is === 'acts' && s.isBare)) return [];
        return this.#commandOf(all) ?? [];
      }),
    );
  }

  // How it is put.

  /** The words without what only makes them polite. Null for a question that asks for nothing. */
  #mannerOf(given: Words): Manner | null {
    const g = this.#g;
    let words = [...given];
    const isQuestion = words.at(-1) === '?';
    if (isQuestion) words.pop();
    const cuts = this.#names.inside(words);
    if (cuts.size === words.length - 1 && !isQuestion)
      return { words, asks: false, isPolite: false, isSaid: false };
    let [asks, isPolite, isSaid, isAsked] = [false, false, false, false];
    const start = (list: readonly string[]): number => {
      const n = this.#l.of(list).at(words, 0);
      return n > 0 && n < words.length && !this.#names.inside(words).has(n) ? n : 0;
    };
    const end = (list: readonly string[]): number => {
      const n = this.#l.of(list).atEnd(words);
      return n > 0 && n < words.length && !this.#names.inside(words).has(words.length - n) ? n : 0;
    };
    for (let was = -1; was !== words.length;) {
      was = words.length;
      if (words[0] === ',') words = words.slice(1);
      if (words.at(-1) === ',') words = words.slice(0, -1);
      const ask = start(g.ask);
      if (ask > 0) [words, asks, isAsked] = [words.slice(ask), true, true];
      const please = start(g.please);
      // "Just the lamp on" is about the others too.
      if (please > 0 && (words[0] !== 'just' || this.#verbs(words.slice(1)).length > 1)) {
        isPolite ||= words[0] === 'please';
        words = words.slice(please);
      }
      words = words.slice(start(g.greet));
      words = words.slice(start(g.wish));
      const want = start(g.want);
      if (want > 0) [words, isSaid, isAsked] = [words.slice(want), true, true];
      const sure = start(g.sure);
      if (sure > 0) [words, isSaid] = [words.slice(sure), true];
      const last = end(g.ask_end);
      if (last > 0 && isQuestion) [words, isAsked] = [words.slice(0, -last), true];
      const more = end(g.end);
      if (more > 0) {
        isPolite ||= words.at(-1) === 'please';
        words = words.slice(0, -more);
      }
    }
    return isQuestion && !isAsked ? null : { words, asks, isPolite, isSaid };
  }

  /** "Except for the hall, turn everything off." */
  #leading(words: string[]): { left: string[] | null; rest: string[] } {
    const but = this.#l.of(this.#g.but).at(words, 0);
    const comma = words.indexOf(',');
    if (but === 0 || comma < but + 1) return { left: null, rest: words };
    const left = this.#exceptions(words.slice(but, comma));
    return left === null ? { left: null, rest: [] } : { left, rest: words.slice(comma + 1) };
  }

  // One clause.

  #clause(words: Words, before: Step | null, isSaid: boolean): Step[] {
    const manner = this.#mannerOf(words);
    if (manner === null || manner.words.length === 0) return [];
    const said = { ...manner, isSaid: manner.isSaid || isSaid };
    const except = this.#staying(said.words);
    if (except !== null) return [except];
    const scene = this.#scene(said.words);
    const frames = this.#verbs(said.words).map((v) => ({ ...v, isSaid: said.isSaid }));
    const acts = frames.flatMap((f) => this.#acts(f, null, before));
    const found = [...(scene === null ? [] : [scene]), ...acts];
    if (found.length > 0) return unique(found);
    // "In the kitchen, turn off the lights", and "turn the lights off in the kitchen".
    const [at, n] = this.#butIn(said.words);
    const left = at === 0 ? null : this.#exceptions(said.words.slice(at + n));
    const placed = [
      ...this.#placed(said.words).map(([rest, within]) => ({ rest, within, but: null })),
      ...(left === null ? [] : this.#placed(said.words.slice(0, at))).map(([rest, within]) => ({
        ...{ rest, within, but: left },
      })),
    ];
    return unique(
      placed.flatMap(({ rest, within, but }) =>
        this.#verbs(rest).flatMap((v) => this.#acts({ ...v, isSaid: said.isSaid }, within, before, but)),
      ),
    );
  }

  /** With each verb that it can begin with, and with none. */
  #verbs(words: Words): { verb: Verb | null; rest: Words }[] {
    const found = (Object.entries(this.#g.verbs) as [Verb, string[]][]).flatMap(([verb, list]) => {
      const n = this.#l.of(list).at(words, 0);
      return n === 0 ? [] : [{ verb, rest: words.slice(n), n }];
    });
    const most = Math.max(0, ...found.map((f) => f.n));
    return [
      { verb: null, rest: words },
      ...found.filter((f) => f.n === most).map(({ verb, rest }) => ({ verb, rest })),
    ];
  }

  #placed(words: Words): [Words, string[]][] {
    const out: [Words, string[]][] = [];
    for (let at = 1; at < words.length; at++) {
      const [front, back] = [words.slice(0, at), words.slice(at)];
      if (this.#names.isPlace(front) && !this.#isLoose(front)) {
        const ids = this.#names.place(front);
        if (ids !== null) out.push([back[0] === ',' ? back.slice(1) : back, ids]);
      }
      if (this.#names.isPlace(back) && !this.#isLoose(back)) {
        const ids = this.#names.place(back);
        if (ids !== null) out.push([front, ids]);
      }
    }
    return out;
  }
  /** "off" and "of" are no places to be in, and "on" alone is what a lamp is. */
  #isLoose = (words: Words): boolean => this.#l.of(this.#g.in).at(words, 0) === words.length;

  /** Each thing that the words can name, with what the words before and behind it ask of it. */
  #acts(f: Frame, within: string[] | null, before: Step | null, left: string[] | null = null): Step[] {
    const cuts = this.#names.inside(f.rest);
    const found: Step[] = [];
    const take = (rest: Words, but: string[] | null): void => {
      const n = rest.length;
      const heads = range(0, n).filter((i) => !cuts.has(i));
      const fronts = heads.flatMap((i) => {
        const facts = this.#facts.before(rest.slice(0, i));
        return facts === null ? [] : [{ at: i, facts }];
      });
      const backs = new Map(
        heads.flatMap((i) => {
          const facts = this.#facts.after(rest.slice(i), f.isSaid);
          return facts === null ? [] : [[i, facts] as const];
        }),
      );
      for (const front of fronts)
        for (const [end, facts] of backs) {
          if (end <= front.at) continue;
          const what = this.#owned(rest.slice(front.at, end), facts);
          const step = this.#step(f.verb, [...front.facts, ...facts], what, but, within, before);
          if (step !== null) found.push(step);
        }
      const all = backs.get(0);
      const step = all === undefined ? null : this.#unnamed(f.verb, all, but, within, before);
      if (step !== null) found.push(step);
    };
    take(f.rest, left);
    if (found.length === 0 && left === null) {
      const [at, but] = this.#butIn(f.rest);
      const named = at === 0 ? null : this.#exceptions(f.rest.slice(at + but));
      if (named !== null) take(f.rest.slice(0, at), named);
    }
    return unique(found);
  }

  /** "the lamp's brightness" is the brightness of the lamp. */
  #owned(what: Words, facts: readonly Fact[]): Words {
    const [last = '', mark] = [what.at(-1), this.#g.possessive];
    if (facts[0]?.is !== 'about' || !last.endsWith(mark)) return what;
    return [...what.slice(0, -1), last.slice(0, -mark.length)];
  }

  /** "Dim it to 30", and with no thing at all: "and close them", "volume 30", "21 degrees". */
  #unnamed(
    verb: Verb | null,
    facts: readonly Fact[],
    but: string[] | null,
    within: string[] | null,
    before: Step | null,
  ): Step | null {
    if (facts.length === 0 && verb === null) return null;
    const isWarmth = facts.some(
      (f) =>
        (f.is === 'about' && f.what === 'target') ||
        (f.is === 'value' && 'n' in f.said && (f.said.unit === 'c' || f.said.unit === 'f')),
    );
    const isLoud = facts.some((f) => f.is === 'about' && f.what === 'volume');
    if (isWarmth || isLoud) {
      const kind = isWarmth ? 'thermostat' : 'speaker';
      const ids = (within ?? this.#names.all).filter((id) => this.#names.part(id)?.kind === kind);
      if (ids.length === 0) return null;
      const m: Meaning = ids.length === 1 ? { parts: ids, how: 'name' } : { ask: ids };
      return this.#made(verb, facts, [{ m, words: [] }], but);
    }
    if (before?.is !== 'acts' || within !== null) return null;
    return this.#made(verb, facts, [{ m: sameAs(before), words: [] }], but);
  }

  #step(
    verb: Verb | null,
    facts: readonly Fact[],
    what: Words,
    given: string[] | null,
    within: string[] | null,
    before: Step | null,
  ): Step | null {
    const { it, rest, other } = this.#g;
    if (this.#l.of(it).has(joined(what))) {
      const isWarm = before === null && this.#unnamed(verb, facts, given, within, null);
      if (isWarm !== false) return isWarm;
      return before?.is === 'acts' && within === null
        ? this.#made(verb, facts, [{ m: sameAs(before), words: [] }], given)
        : null;
    }
    // "Turn the lamp on and everything else off."
    const others = this.#l.of(other).at(what, 0);
    const spoken = before?.is === 'acts' ? before.about : before?.is === 'except' ? before.parts : null;
    if (spoken !== null && (others > 0 || this.#l.of(rest).has(joined(what)))) {
      const m =
        others > 0
          ? this.#names.resolve([...this.#g.every.slice(0, 1), ...what.slice(others)], within)
          : ({ parts: within ?? this.#names.all, how: 'everything' } satisfies Meaning);
      if (m === null || !('parts' in m)) return null;
      const parts = m.parts.filter((id) => !spoken.includes(id));
      return this.#made(verb, facts, [{ m: { ...m, parts }, words: what }], given);
    }
    const [at, n] = given === null ? this.#butIn(what) : [0, 0];
    const but = at === 0 ? given : this.#exceptions(what.slice(at + n));
    if (at > 0 && but === null) return null;
    // Asking for "music" is no order to a speaker.
    if (verb === 'play' && what.includes('music')) return null;
    const named = at === 0 ? what : what.slice(0, at);
    const isAll =
      // "All but the hall", and "lock the house". "All" by itself says nothing of what.
      (but !== null && within === null && this.#l.of(this.#g.every).has(joined(named))) ||
      (verb === 'lock' && this.#l.of(this.#g.house).has(this.#names.bare(named)));
    const things = isAll
      ? [{ m: { parts: this.#names.all, how: 'everything' as const }, words: named }]
      : this.#listed(named, within);
    return things === null ? null : this.#made(verb, facts, things, but);
  }

  /** "a, b and c": the longest name that the words begin with, and then the rest. Null when a word is left over. */
  #listed(words: Words, within: string[] | null): { m: Meaning; words: Words }[] | null {
    const and = this.#l.of(this.#g.and);
    const both = this.#l.of(this.#g.both).at(words, 0);
    for (let n = words.length; n > 0; n--) {
      if (n < words.length && and.at(words, n) === 0) continue;
      const m = this.#names.resolve(words.slice(0, n), within);
      if (m === null) continue;
      if (n === words.length) return [{ m, words }];
      let from = n;
      while (and.at(words, from) > 0) from += and.at(words, from);
      const more = this.#listed(words.slice(from), within);
      if (more !== null) return [{ m, words: words.slice(0, n) }, ...more];
    }
    // "both the lamp and the fan"
    const two = both === 0 ? null : this.#listed(words.slice(both), within);
    return two?.length === 2 && two.every((t) => 'parts' in t.m && t.m.how === 'name') ? two : null;
  }

  #butIn(words: Words): [number, number] {
    const but = this.#l.of(this.#g.but);
    for (let i = 1; i < words.length - 1; i++) if (but.at(words, i) > 0) return [i, but.at(words, i)];
    return [0, 0];
  }
  /** What is to be left alone. Null when one of the names is not known: something would be touched that he spared. */
  #exceptions(words: Words): string[] | null {
    const and = this.#l.of(this.#g.and);
    const whole = this.#names.resolveAll(words);
    if (whole.length > 0) return whole;
    for (let n = words.length - 1; n > 0; n--) {
      if (and.at(words, n) === 0) continue;
      const one = this.#names.resolveAll(words.slice(0, n));
      let from = n;
      while (and.at(words, from) > 0) from += and.at(words, from);
      const more = one.length === 0 ? null : this.#exceptions(words.slice(from));
      if (more !== null) return [...one, ...more];
    }
    return null;
  }

  /** "leave the hall light on", "not the hall light". */
  #staying(words: Words): Step | null {
    const { keep_alone, but, alone, switched } = this.#g;
    const n = this.#l.of(keep_alone).at(words, 0) || this.#l.of(but).at(words, 0);
    if (n === 0) return null;
    const rest = words.slice(n);
    const ends = [
      { list: alone, stays: null },
      { list: switched.on, stays: 'on' as const },
      { list: switched.off, stays: 'off' as const },
    ];
    for (const { list, stays } of ends) {
      const last = this.#l.of(list).atEnd(rest);
      const parts = last === 0 || last === rest.length ? null : this.#exceptions(rest.slice(0, -last));
      if (parts !== null) return { is: 'except', parts, stays };
    }
    const isNot = this.#l.of(but).at(words, 0) > 0 || !['leave', 'keep'].includes(words[0] ?? '');
    const parts = isNot ? this.#exceptions(rest) : null;
    return parts === null ? null : { is: 'except', parts, stays: null };
  }

  #scene(words: Words): Step | null {
    const { run, scene, switched } = this.#g;
    const word = this.#l.of(scene);
    const n = this.#l.of(run).at(words, 0);
    const verb = this.#l.of(this.#g.verbs.set).at(words, 0);
    const bodies = [words, ...(n === 0 ? [] : [words.slice(n)])];
    // "turn movie night on"
    if (verb > 0 && this.#l.of(switched.on).atEnd(words) > 0) bodies.push(words.slice(verb, -1));
    for (const body of bodies)
      for (const name of [
        body,
        body.slice(0, -word.atEnd(body) || undefined),
        afterScene(this.#names.bare(body), word),
      ]) {
        const found = name.length === 0 ? null : this.#names.scene(name);
        if (found !== null) return { is: 'scene', group: found.id };
      }
    return null;
  }

  // What comes of it.

  #made(
    verb: Verb | null,
    facts: readonly Fact[],
    things: readonly { m: Meaning; words: Words }[],
    but: readonly string[] | null,
  ): Step | null {
    const ids = unique(things.flatMap(({ m }) => ('ask' in m ? m.ask : m.parts)));
    const isRoom = things.some(({ m }) => 'parts' in m && m.how === 'room');
    const parts = ids.flatMap((id) => this.#names.part(id) ?? []);
    const settings = settingsOf(verb, facts, parts);
    if (settings === null || settings.length === 0) return null;
    const [first] = things;
    if (first !== undefined && 'ask' in first.m)
      return this.#asked(first.m.ask, first.words, settings, things, but);
    if (isRoom) {
      // A room is warm or loud or bright. It is not "off" and not "30", and code asks no more of it than that.
      const isClear = facts.some((f) => f.is === 'about') || settings.every((s) => s.ability === 'target');
      if (!isClear || things.length > 1) return null;
    }
    const acts: Act[] = [];
    for (const s of settings) {
      const act = this.#act(s.ability, s.value, things, new Set(but ?? []));
      if (act === null) return null;
      acts.push(act);
    }
    const about = ids.filter((id) => but?.includes(id) !== true);
    const isBare = things.some(({ m }) => 'parts' in m && m.isBare === true);
    return { is: 'acts', acts, about, isBare };
  }

  /** One of several, for one thing to be done to it. A choice inside a longer sentence would leave the rest hanging. */
  #asked(
    ids: readonly string[],
    words: Words,
    settings: readonly { ability: Ability; value: Value }[],
    things: readonly unknown[],
    but: readonly string[] | null,
  ): Step | null {
    const [set] = settings;
    if (set === undefined || settings.length > 1 || things.length > 1 || but !== null) return null;
    const { ability, value } = set;
    const fits = ids.filter((id) => this.#can(id, ability, value));
    // With one of them left he may still mean another: a model can say so.
    if (fits.length < 2 || fits.some((id) => this.#isGuarded(id, ability, value))) return null;
    return { is: 'ask', ask: { do: 'ask', parts: fits, words: this.#names.bare(words), ability, value } };
  }

  #act(ability: Ability, value: Value, things: readonly { m: Meaning }[], named: Set<string>): Act | null {
    const act: Act = { do: 'act', parts: [], same: [], ability, value, left: [], many: false };
    let able = 0;
    for (const { m } of things) {
      if ('ask' in m) return null;
      if (m.how === 'name') {
        for (const id of m.parts) {
          if (named.has(id) || !this.#can(id, ability, value)) return null;
          if (this.#isGuarded(id, ability, value)) {
            // One thing by its name gets a card with its button. Of two, a model says that each is asked for alone.
            if (things.length > 1 || m.parts.length > 1 || !this.#canBeSigned(id)) return null;
            act.isGuarded = true;
          }
          act.parts.push(id);
        }
        able += m.parts.length;
        continue;
      }
      act.many = true;
      able += this.#addMany(act, m.parts, named, m.how === 'everything');
    }
    act.parts = unique(act.parts);
    act.same = unique(act.same).filter((id) => !act.parts.includes(id));
    if (named.size > 0 && !act.many) return null;
    // "Unlock everything" is for a model to answer: there is nothing in it that code may do.
    if (
      act.parts.length === 0 &&
      act.left.some((l) => this.#isGuarded(l.part, ability, value) && this.#can(l.part, ability, value))
    )
      return null;
    return able === 0 && act.left.length === 0 ? null : act;
  }

  /** Of many, those that it concerns: of class `open`, able to, and, for on and off, not so already. The number of the able. */
  #addMany(act: Act, ids: readonly string[], named: Set<string>, everything: boolean): number {
    let able = 0;
    for (const id of ids) {
      const part = this.#names.part(id);
      if (part === undefined) continue;
      if (everything && act.ability !== 'lock' && classOfPart(part.kind, part.limits) === 'guarded') {
        // "Everything" never holds one of these, and the answer says so (R-475, point 3).
        act.left.push({ part: id, why: 'guarded' });
        continue;
      }
      if (!this.#can(id, act.ability, act.value)) continue;
      able += 1;
      const isSame = act.ability === 'power' && stateOf(part.state, 'power')?.value !== opposite(act.value);
      const isSpared = named.has(id) || part.leaveAlone || this.#isGuarded(id, act.ability, act.value);
      if (isSame) {
        if (!isSpared) act.same.push(id);
        continue;
      }
      if (named.has(id)) act.left.push({ part: id, why: 'named' });
      else if (part.leaveAlone) act.left.push({ part: id, why: 'leave_alone' });
      else if (this.#isGuarded(id, act.ability, act.value)) act.left.push({ part: id, why: 'guarded' });
      else act.parts.push(id);
    }
    return able;
  }

  #can(id: string, ability: Ability, value: Value): boolean {
    const part = this.#names.part(id);
    if (part === undefined || part.limits.tellsOnly?.includes(ability) === true) return false;
    return part.abilities.includes(ability) && isAct(ability, value, part.limits);
  }
  /** What it moves is known, and it is no camera, which has a page of its own. */
  #canBeSigned(id: string): boolean {
    const part = this.#names.part(id);
    return part !== undefined && part.limits.unsaid !== true && part.kind !== 'camera';
  }
  #isGuarded(id: string, ability: Ability, value: Value): boolean {
    const part: HousePart | undefined = this.#names.part(id);
    return part === undefined || classOf(part.kind, ability, value, part.limits) === 'guarded';
  }

  /** The clauses as one command. Null where two of them do not go together, or a choice stands beside something else. */
  #commandOf(steps: readonly Step[]): Command | null {
    const done: (Act | RunScene)[] = [];
    const wishes: Wish[] = [];
    // "Leave the hall light on and turn everything else off."
    const spared: (Step & { is: 'except' })[] = [];
    for (const s of steps) {
      if (s.is === 'ask') return steps.length === 1 ? s.ask : null;
      if (s.is === 'scene') {
        // A scene is done whole, so what he wants left alone may be in it. A model can say so.
        if (steps.some((x) => x.is === 'except')) return null;
        done.push({ do: 'scene', group: s.group });
      } else if (s.is === 'acts')
        for (const act of s.acts) {
          for (const w of wishes) if (!giveWay(w, { act, about: s.about })) return null;
          for (const e of spared) if (!spare(act, e)) return null;
          done.push(act);
          wishes.push({ act, about: s.about });
        }
      else {
        if (done.length === 0) spared.push(s);
        for (const earlier of done) if (earlier.do !== 'act' || !spare(earlier, s)) return null;
      }
    }
    const [first] = done;
    if (first === undefined) return null;
    // Beside something else its card would hold up the rest, or say that all was done.
    if (done.length > 1 && done.some((d) => d.do === 'act' && d.isGuarded === true)) return null;
    // One order, however it was said.
    const at = (id: string): number => this.#names.all.indexOf(id);
    for (const d of done) if (d.do === 'act') d.left.sort((a, b) => at(a.part) - at(b.part));
    return done.length === 1 ? first : { do: 'several', steps: done };
  }
}

/** The ways to cut a sentence into clauses that each say something. */
class Sentence {
  readonly #words: Words;
  readonly #cuts: ReadonlySet<number>;
  readonly #l: Language;
  readonly #read: (clause: Words, before: Step | null) => Step[];

  constructor(
    words: Words,
    cuts: ReadonlySet<number>,
    l: Language,
    read: (clause: Words, before: Step | null) => Step[],
  ) {
    [this.#words, this.#cuts, this.#l, this.#read] = [words, cuts, l, read];
  }

  ways(from = 0, before: Step | null = null): Step[][] {
    const then = this.#l.of(this.#l.g.then);
    const verbs = Object.values(this.#l.g.verbs);
    const words = this.#words;
    const out: Step[][] = [];
    for (let to = from + 1; to <= words.length; to++) {
      const isEnd = to === words.length;
      // Who dictates leaves the "and" away: a new verb is a new clause as well.
      const isNext = then.at(words, to) > 0 || verbs.some((list) => this.#l.of(list).at(words, to) > 0);
      if (!isEnd && (!isNext || this.#cuts.has(to))) continue;
      const steps = this.#read(words.slice(from, to), before);
      if (steps.length === 0) continue;
      let next = to;
      while (then.at(words, next) > 0) next += then.at(words, next);
      if (!isEnd && next >= words.length) continue;
      for (const step of steps) {
        if (isEnd) out.push([step]);
        // "it" is the last thing that he named, also behind "but leave the hall on".
        else
          for (const more of this.ways(next, step.is === 'except' ? (before ?? step) : step))
            out.push([step, ...more]);
      }
    }
    return out;
  }
}

const opposite = (power: Value): Value => (power === 'off' ? 'on' : 'off');
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const sameAs = (before: Step & { is: 'acts' }): Meaning => ({
  parts: before.about,
  how: before.about.length === 1 ? 'name' : 'every',
});
function afterScene(name: string, word: { at(w: Words, at: number): number }): string[] {
  const words = name.split(' ');
  return words.slice(word.at(words, 0));
}

interface Wish {
  act: Act;
  /** All that he spoke of, also what is so already. */
  about: readonly string[];
}
/**
 * Whether two acts of one sentence can both be. What he named by itself goes before what "everything" said of it; two
 * different wishes for one thing are a slip or a joke, and code does not choose.
 */
function giveWay(earlier: Wish, later: Wish): boolean {
  const both = earlier.about.filter((p) => later.about.includes(p));
  const isOff = ({ act }: Wish): boolean => act.ability === 'power' && act.value === 'off';
  const clash = earlier.act.ability === later.act.ability || isOff(earlier) || isOff(later);
  if (both.length === 0 || !clash) return true;
  if (!earlier.act.many || later.act.many) return false;
  const { act } = earlier;
  const spared = act.parts.filter((p) => both.includes(p));
  act.parts = act.parts.filter((p) => !spared.includes(p));
  act.same = act.same.filter((p) => !both.includes(p));
  act.left.push(...spared.map((part) => ({ part, why: 'named' as const })));
  return true;
}
/** "But leave the hall light on", behind an act: off what many were to do, and nothing where it was not meant. */
function spare(act: Act, s: Step & { is: 'except' }): boolean {
  if (s.stays !== null && (act.ability !== 'power' || act.value === s.stays)) return false;
  const spared = act.parts.filter((p) => s.parts.includes(p));
  if (spared.length > 0 && !act.many) return false;
  act.parts = act.parts.filter((p) => !spared.includes(p));
  act.same = act.same.filter((p) => !s.parts.includes(p));
  act.left.push(...spared.map((part) => ({ part, why: 'named' as const })));
  return true;
}

/** "Save this as a scene called Movie night": the name in his own spelling. */
function savedName(text: string, g: Grammar): string | null {
  const plain = text.trim().replace(/^(?:please|ok|okay|hey)[,\s]+/iu, '');
  for (const phrase of [...g.save].sort((a, b) => b.length - a.length)) {
    const found = new RegExp(`^${phrase.split(' ').join('\\s+')}:?\\s+(\\S.*)$`, 'isu').exec(plain)?.[1];
    if (found === undefined) continue;
    const name = shownText(found.replace(/[\s.!,]+$/u, '').replace(/^["“'‘]|["”'’]$/gu, ''));
    const isName = name !== '' && !name.includes('?') && name.split(' ').length <= 5 && isOneThing(name);
    return isName ? name : null;
  }
  return null;
}

export const houseCommands: HouseCommands = {
  read(text, house, language) {
    const own = GRAMMARS[language.slice(0, 2)];
    for (const l of new Set([own, GRAMMARS['en']])) {
      if (l === undefined) continue;
      const name = savedName(text, l.g);
      if (name !== null) return { do: 'save', name };
      const command = new Reader(l, house).read(text);
      if (command !== null) return command;
    }
    return null;
  },
};
/** The languages that code reads. */
export const LANGUAGES = Object.keys(GRAMMARS);
export const languageOf = (language: string): Language => GRAMMARS[language.slice(0, 2)] ?? new Language(en);
