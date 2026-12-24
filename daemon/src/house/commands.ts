import type { HouseView } from '@xinu/proto';
import en from '../../../shared/grammar/house.en.json' with { type: 'json' };
import { classOf, classOfPart } from './classes.ts';
import { type Ability, type Value, isAct, stateOf } from './model.ts';
import { type Grammar, Names, wordsOf } from './names.ts';

/** What a sentence of the owner asks of the house, with every word of it accounted for (R-475). */
export type Command =
  | {
      do: 'act';
      parts: string[];
      ability: Ability;
      value: Value;
      /** Of "everything" and "all": what was not touched although it is there, and why. */
      left: { part: string; why: 'named' | 'leave_alone' | 'guarded' }[];
      /** "everything", "all lights": more than one name for one thing. */
      many: boolean;
    }
  | { do: 'scene'; group: string }
  | { do: 'ask'; parts: string[]; words: string; ability: Ability; value: Value };

export interface HouseCommands {
  /** Null when a word is left over: then a model reads the sentence. */
  read(text: string, house: HouseView, language: string): Command | null;
}

const GRAMMARS: Readonly<Record<string, Grammar>> = { en };
/** A sentence of a command is short. A longer text is talk. */
const MAX_WORDS = 30;

interface Slots {
  what?: string[];
  scene?: string[];
  value?: Value;
}

const same = (a: Command, b: Command): boolean => JSON.stringify(a) === JSON.stringify(b);
const without = <T>(list: readonly T[], from: number, to: number): T[] => [
  ...list.slice(0, from),
  ...list.slice(to),
];

class Reader {
  readonly #g: Grammar;
  readonly #names: Names;

  constructor(g: Grammar, view: HouseView) {
    this.#g = g;
    this.#names = new Names(view, g);
  }

  read(text: string): Command | null {
    const words = this.#withoutFillers(wordsOf(text));
    if (words.length === 0 || words.length > MAX_WORDS) return null;
    const found: Command[] = [];
    const add = (c: Command | null): void => {
      if (c !== null && !found.some((f) => same(f, c))) found.push(c);
    };
    for (const form of this.#g.scenes)
      for (const slots of this.#match(form, words)) {
        const scene = this.#names.scene(slots.scene ?? []);
        if (scene !== null) add({ do: 'scene', group: scene.id });
      }
    if (found.length > 0) return found.length === 1 ? (found[0] ?? null) : null;
    for (const [main, but] of this.#splits(words))
      for (const form of this.#g.forms)
        for (const say of form.say)
          for (const slots of this.#match(say, main)) {
            const value = form.value ?? slots.value;
            if (value !== undefined && slots.what !== undefined)
              add(this.#command(slots.what, but, form.ability as Ability, value));
          }
    // Two readings of one sentence: code does not guess.
    return found.length === 1 ? (found[0] ?? null) : null;
  }

  #withoutFillers(given: string[]): string[] {
    let words = given;
    const { start, end } = this.#g.fillers;
    for (let changed = true; changed;) {
      changed = false;
      if (words[0] === ',') [words, changed] = [words.slice(1), true];
      if (words.at(-1) === ',') [words, changed] = [words.slice(0, -1), true];
      for (const f of start) {
        const n = f.split(' ').length;
        if (words.length > n && words.slice(0, n).join(' ') === f) {
          [words, changed] = [words.slice(n), true];
          // "Could you …?" asks for something, and any other question is one.
          if (words.at(-1) === '?') words = words.slice(0, -1);
        }
      }
      for (const f of end) {
        const n = f.split(' ').length;
        if (words.length > n && words.slice(-n).join(' ') === f)
          [words, changed] = [words.slice(0, -n), true];
      }
    }
    return words;
  }

  /** The sentence as it stands, and with what follows a "but" taken off its end. */
  #splits(words: string[]): [string[], string[] | null][] {
    const out: [string[], string[] | null][] = [[words, null]];
    for (let i = 1; i < words.length - 1; i++) {
      const but = this.#phraseAt(words, i, this.#g.but);
      if (but === 0) continue;
      const main = words.slice(0, i);
      if (main.at(-1) === ',') main.pop();
      out.push([main, words.slice(i + but)]);
      break;
    }
    return out;
  }

  /** The number of words of the longest phrase of a list that stands here. */
  #phraseAt(words: readonly string[], at: number, phrases: readonly string[]): number {
    let most = 0;
    for (const p of phrases) {
      const ws = p.split(' ');
      if (ws.length > most && ws.every((w, i) => words[at + i] === w)) most = ws.length;
    }
    return most;
  }

  /** Each way in which the words fill a form. The slot `what` or `scene` takes any words, the others their own. */
  *#match(form: string, words: readonly string[]): Generator<Slots> {
    const [head = '', slot = '', tail = ''] = form.split(/\{(what|scene)\}/);
    const before = head.trim() === '' ? [] : head.trim().split(' ');
    const after = tail.trim() === '' ? [] : tail.trim().split(' ');
    if (!before.every((w, i) => words[i] === w)) return;
    const rest = words.slice(before.length);
    if (slot === '') return;
    for (let n = 1; n <= rest.length; n++) {
      const value = this.#tail(after, rest.slice(n));
      if (value !== null) yield { [slot]: rest.slice(0, n), ...value };
    }
  }

  /** What stands after the name: words of the form, and at the end a value. Null when it does not fit in full. */
  #tail(form: readonly string[], words: readonly string[]): Pick<Slots, 'value'> | null {
    const slot = /^\{(\w+)\}$/.exec(form.at(-1) ?? '')?.[1];
    const fixed = slot === undefined ? form : form.slice(0, -1);
    if (!fixed.every((w, i) => words[i] === w)) return null;
    const rest = words.slice(fixed.length);
    if (slot === undefined) return rest.length === 0 ? {} : null;
    const value = this.#value(slot, rest.join(' '));
    return value === null ? null : { value };
  }

  #value(slot: string, text: string): Value | null {
    if (text === '') return null;
    if (slot === 'colour') return this.#g.colours[text] ?? this.#g.whites[text] ?? null;
    const units = slot === 'level' ? this.#g.percent : this.#g.degrees;
    if (slot === 'level' && this.#g.levels[text] !== undefined) return this.#g.levels[text];
    const unit = units.filter((u) => text.endsWith(` ${u}`)).sort((a, b) => b.length - a.length)[0];
    const n = this.#number(unit === undefined ? text : text.slice(0, -unit.length - 1));
    if (n === null) return null;
    if (slot === 'level') return Number.isInteger(n) && n <= 100 ? n : null;
    return n >= 5 && n <= 40 ? Math.round(n * 10) : null;
  }

  #number(text: string): number | null {
    if (/^\d{1,4}(·\d)?$/.test(text)) return Number(text.replace('·', '.'));
    const { ones, tens, hundred } = this.#g.numbers;
    if (hundred.includes(text)) return 100;
    const alone = ones.indexOf(text);
    if (alone >= 0) return alone;
    const [ten = '', one, more] = text.split(/[ -]/);
    const base = tens[ten];
    if (base === undefined || more !== undefined) return null;
    if (one === undefined) return base;
    const add = ones.indexOf(one);
    return add >= 1 && add <= 9 ? base + add : null;
  }

  #command(what: string[], tail: string[] | null, ability: Ability, value: Value): Command | null {
    const [main, inner] = tail === null ? this.#butIn(what) : [what, tail];
    const but =
      inner === null ? [] : this.#listed(inner)?.flatMap((phrase) => [this.#names.resolveAll(phrase)]);
    // A name after "but" that nobody knows: something would be touched that was to be left alone.
    if (but === undefined || but.some((found) => found.length === 0)) return null;
    const named = new Set(but.flat());
    const of = abilityOf(ability, value);
    const phrases = this.#names.resolve(main) === null ? this.#listed(main) : [main];
    if (phrases === undefined) return null;
    const act: Command & { do: 'act' } = { do: 'act', parts: [], ability: of, value, left: [], many: false };
    for (const phrase of phrases) {
      const m = this.#names.resolve(phrase);
      if (m === null) return null;
      if ('ask' in m) {
        // A choice inside a longer sentence would leave the rest of it hanging.
        if (phrases.length > 1 || named.size > 0) return null;
        const fits = m.ask.filter((id) => this.#can(id, of, value));
        if (fits.length === 0 || fits.some((id) => this.#isGuarded(id, of, value))) return null;
        if (fits.length === 1) return { ...act, parts: fits };
        return { do: 'ask', parts: fits, words: this.#names.bare(phrase), ability: of, value };
      }
      if (m.how === 'name') {
        for (const id of m.parts) {
          // What needs a signature is no command of the grammar (until L92c, which makes its card).
          if (named.has(id) || !this.#can(id, of, value) || this.#isGuarded(id, of, value)) return null;
          act.parts.push(id);
        }
        continue;
      }
      act.many = true;
      this.#addMany(act, m.parts, named, m.how === 'everything');
    }
    act.parts = [...new Set(act.parts)];
    if (named.size > 0 && !act.many) return null;
    return act.parts.length === 0 && act.left.length === 0 ? null : act;
  }

  /** Of many, those that it concerns: of class `open`, able to, and, for on and off, not so already. */
  #addMany(
    act: Command & { do: 'act' },
    ids: readonly string[],
    named: Set<string>,
    everything: boolean,
  ): void {
    for (const id of ids) {
      const part = this.#names.part(id);
      if (part === undefined) continue;
      if (everything && classOfPart(part.kind, part.limits) === 'guarded') {
        // "Everything" never holds one of these, and the answer says so (R-475, point 3).
        act.left.push({ part: id, why: 'guarded' });
        continue;
      }
      if (!this.#can(id, act.ability, act.value)) continue;
      const now = stateOf(part.state, act.ability)?.value;
      if (act.ability === 'power' && now !== (act.value === 'off' ? 'on' : 'off')) continue;
      if (named.has(id)) act.left.push({ part: id, why: 'named' });
      else if (part.leaveAlone) act.left.push({ part: id, why: 'leave_alone' });
      else if (this.#isGuarded(id, act.ability, act.value)) act.left.push({ part: id, why: 'guarded' });
      else act.parts.push(id);
    }
  }

  #can(id: string, ability: Ability, value: Value): boolean {
    const part = this.#names.part(id);
    return part !== undefined && part.abilities.includes(ability) && isAct(ability, value, part.limits);
  }
  #isGuarded(id: string, ability: Ability, value: Value): boolean {
    const part = this.#names.part(id);
    return part === undefined || classOf(part.kind, ability, value, part.limits) === 'guarded';
  }

  #butIn(what: string[]): [string[], string[] | null] {
    for (let i = 1; i < what.length - 1; i++) {
      const but = this.#phraseAt(what, i, this.#g.but);
      if (but > 0) return [what.slice(0, i), what.slice(i + but)];
    }
    return [what, null];
  }

  /** "a, b and c" as its phrases. Undefined when one of them is empty. */
  #listed(words: readonly string[]): string[][] | undefined {
    if (this.#names.resolve(words) !== null) return [[...words]];
    let rest = [...words];
    const out: string[][] = [[]];
    while (rest.length > 0) {
      const and = this.#phraseAt(rest, 0, this.#g.and);
      if (and > 0) {
        rest = without(rest, 0, and);
        // ", and" is one word between two names.
        const more = this.#phraseAt(rest, 0, this.#g.and);
        if (more > 0) rest = without(rest, 0, more);
        out.push([]);
      } else out.at(-1)?.push(rest.shift() ?? '');
    }
    return out.some((p) => p.length === 0) ? undefined : out;
  }
}

/** A colour word can name a white, which is another ability of a lamp. */
const abilityOf = (ability: Ability, value: Value): Ability =>
  ability === 'colour' && typeof value === 'number' ? 'white' : ability;

export const houseCommands: HouseCommands = {
  read(text, house, language) {
    const own = GRAMMARS[language.slice(0, 2)];
    for (const g of new Set([own, GRAMMARS['en']])) {
      const command = g === undefined ? null : new Reader(g, house).read(text);
      if (command !== null) return command;
    }
    return null;
  },
};
/** The languages that code reads. */
export const LANGUAGES = Object.keys(GRAMMARS);
export const grammarOf = (language: string): Grammar =>
  GRAMMARS[language.slice(0, 2)] ?? en;
