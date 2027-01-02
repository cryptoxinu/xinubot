import type { Json, JsonObject } from '@xinu/proto';
import { type Visitor, inContent, isObject } from './content.ts';
import { put } from './edits.ts';
import { type Place, finderOf, isMarked, isUnique, stopsIn } from './spellings.ts';

export { isMarked, isUnique };

/** Words that go, and what stands there from now on: the stand-in of the item in the vault that has them. */
export interface Swap {
  words: string;
  standIn: string;
  item: string;
  /** How the item is called, where its stand-in does not say it any more. */
  named?: string;
  /** Only where this says so, as elsewhere the words can be ordinary ones. */
  where?: (text: string, at: Place) => boolean;
}
export type { Place };
/** No ordinary word is taken for it: the words are none, or the place where they stand says what they are. */
const isSure = (s: Swap): boolean => s.where !== undefined || isMarked(s.words);
/** Values that were found after a run had read them. */
export interface Held {
  /** The conversation, and those of its helpers. Nowhere else is a word taken for the value. */
  threads: readonly string[];
  swaps: readonly Swap[];
  /** The whole texts of the owner in which the values stood. */
  was?: readonly string[];
}
/** Whose words are read. Null: the owner's own as they are stored, which the intake has read. */
export type Whose = {
  /** Null: it is of none, and only what is no ordinary word goes. */
  thread: string | null;
  /** A copy that a run holds, in which also the words of the owner are the old ones. Else those stay. */
  inMemory?: true;
  /** The text is the owner's, in such a copy. */
  isOwners?: boolean;
} | null;

interface Range extends Place {
  kind: string;
  item?: string;
}
type Put = Place & { text: string; item: string };

export type Finds = (text: string) => Put[];
/** What goes out of each text, in its order. */
export function findsOf(swaps: readonly Swap[]): Finds {
  // The longest first: a value can be a part of another one.
  const all = [...swaps]
    .sort((a, b) => b.words.length - a.words.length)
    .map((s) => ({ ...s, find: finderOf(s.words) }));
  return (text) => {
    const out: Put[] = [];
    for (const s of all)
      for (const p of s.find(text))
        if (!out.some((x) => x.start < p.end && p.start < x.end) && s.where?.(text, p) !== false)
          out.push({ ...p, text: s.standIn, item: s.item });
    return out.sort((a, b) => a.start - b.start);
  };
}

/**
 * Whether a stored text says one of the words. JSON is read first: it writes a line end before a value as a letter, and
 * then the value would look like the end of a longer word.
 */
export function isSaid(stored: string, finds: Finds): boolean {
  let value: Json = stored;
  try {
    value = JSON.parse(stored) as Json;
  } catch {
    // It is a plain text.
  }
  const holds = (v: Json): boolean => {
    if (typeof v === 'string') return finds(v).length > 0;
    if (typeof v === 'number') return finds(String(v)).length > 0;
    if (Array.isArray(v)) return v.some(holds);
    return isObject(v) && Object.entries(v).some(([name, x]) => finds(name).length > 0 || holds(x));
  };
  return holds(value);
}

/** A text and the field with the places into it: of a block, and of a question in the owner's own words. */
const RANGED = [
  ['text', 'ranges', (v: JsonObject): boolean => v['type'] === 'text'],
  ['answer', 'answerRanges', (v: JsonObject): boolean => typeof v['prompt'] === 'string'],
] as const;

export interface Ways {
  /** Finds in the owner's own words, where they are others. Null: those stay. */
  owner?: Finds | null;
  /** The text is one that an app shows, so the stand-in says which item it stands for. */
  chips?: boolean;
  /** The value is content as a whole: the words of a call, or the state of a screen. */
  whole?: 'args' | 'all';
  /** A number in any field of it can be the value, as in what a bot composed for the screen. */
  numbers?: boolean;
}

const OWNERS: ReadonlySet<unknown> = new Set(['owner', 'file', 'described']);
/** A message of the owner, a part of a conversation with their words, and their words as the notes repeat them. */
const isOwners = (v: JsonObject, name: string): boolean =>
  ('blocks' in v && v['role'] === 'owner') || ('block' in v && OWNERS.has(v['kind'])) || name === 'words';

/** Any stored value without the words, in all that it says. What points into a text points at the same afterwards. */
export function swapped<T>(value: T, swaps: readonly Swap[], o: Ways = {}): T {
  const all = findsOf(swaps);
  const { owner = all } = o;
  const marked = findsOf(swaps.filter(isSure));
  const key = (name: string): string => put(name, marked(name), []).text;
  const visitor = (finds: Finds, isTheirs: boolean): Visitor => {
    const own: Visitor = {
      ...{ key, numbers: o.numbers === true },
      text: (s) => put(s, finds(s), []).text,
      enter(v, name) {
        if (isTheirs || !isOwners(v, name)) return own;
        return owner === null ? null : visitor(owner, true);
      },
      object: (after, before) => ranged(after, before, finds, { owner, chips: o.chips === true }),
    };
    return own;
  };
  return inContent(value as Json, visitor(all, false), o.whole ?? null) as T;
}

/** The texts of an object that something points into. */
function ranged(
  out: JsonObject,
  before: JsonObject,
  finds: Finds,
  o: { owner: Finds | null; chips: boolean },
): JsonObject {
  for (const [text, ranges, mayHave] of RANGED) {
    const [said, there] = [before[text], before[ranges]];
    if (typeof said !== 'string' || (there !== undefined && !Array.isArray(there))) continue;
    // The answer to a question is the owner's.
    const isAnswer = text === 'answer' && mayHave(before);
    const changes = isAnswer ? (o.owner?.(said) ?? []) : finds(said);
    if (isAnswer) out[text] = said;
    if (changes.length === 0) continue;
    const done = put(said, changes, (there ?? []) as unknown as Range[]);
    const own = done.places.map((p, i): Range => {
      const { item = '' } = changes[i] ?? {};
      return { ...p, kind: 'vault', ...(item === '' ? {} : { item }) };
    });
    const all = [...done.ranges, ...(o.chips && mayHave(before) ? own : [])];
    out[text] = done.text;
    if (all.length > 0) out[ranges] = all.sort((a, b) => a.start - b.start) as unknown as Json;
  }
  // A part of the conversation: the places of what another hand wrote lie beside its block.
  const { block, strange } = before;
  if (isObject(block) && typeof block['text'] === 'string' && Array.isArray(strange))
    out['strange'] = put(block['text'], finds(block['text']), strange as unknown as Place[])
      .ranges as unknown as Json;
  return out;
}

/**
 * What goes out of the owner's words in a copy of a conversation: a marked value wherever it stands, and one that can be
 * an ordinary word only in the text in which it was given.
 */
export function inTheirs(swaps: readonly Swap[], was: readonly string[]): Finds {
  const [ofMarked, ofPlain] = [findsOf(swaps.filter(isSure)), findsOf(swaps.filter((s) => !isSure(s)))];
  return (text) => {
    const places = was.flatMap((w) => linesOf(text, w.trim()));
    const isGiven = (p: Place): boolean => places.some((w) => w.start <= p.start && p.end <= w.end);
    const marked = ofMarked(text);
    const plain =
      places.length === 0
        ? []
        : ofPlain(text).filter((p) => isGiven(p) && !marked.some((m) => m.start < p.end && p.start < m.end));
    return [...marked, ...plain].sort((x, y) => x.start - y.start);
  };
}
/** Where a text stands as whole lines of another one. */
function linesOf(text: string, lines: string): Place[] {
  const out: Place[] = [];
  if (lines === '') return out;
  for (let at = text.indexOf(lines); at >= 0; at = text.indexOf(lines, at + 1)) {
    const end = at + lines.length;
    const isWhole = /(?:^|\n)\s*$/.test(text.slice(0, at)) && /^\s*(?:\n|$)/.test(text.slice(end));
    if (isWhole) out.push({ start: at, end });
  }
  return out;
}

/** Until the runs of a conversation have ended, what they still hold in memory goes out of all that is stored or sent. */
export class WithheldList {
  readonly #all = new Set<Held>();

  add(held: Held): () => void {
    // An object of its own for each call, so that one end does not take back what another one still needs.
    const own = { ...held };
    this.#all.add(own);
    return () => void this.#all.delete(own);
  }

  /** Without a conversation only what is no ordinary word, for that stands nowhere by chance. */
  #for(whose: NonNullable<Whose>): Held[] {
    const { thread } = whose;
    return [...this.#all].flatMap((h) => {
      if (thread !== null) return h.threads.includes(thread) ? [h] : [];
      const swaps = h.swaps.filter(isSure);
      return swaps.length === 0 ? [] : [{ ...h, swaps }];
    });
  }
  in(text: string, whose: Whose): Put[] {
    if (whose === null || this.#all.size === 0) return [];
    const held = this.#for(whose);
    const swaps = held.flatMap((h) => h.swaps);
    if (whose.isOwners !== true) return findsOf(swaps)(text);
    return inTheirs(
      swaps,
      held.flatMap((h) => h.was ?? []),
    )(text);
  }
  /** Whether the text stops inside of a value that would go out there. */
  stopsIn(text: string, whose: Whose): boolean {
    if (whose === null || this.#all.size === 0) return false;
    return this.#for(whose).some((h) => h.swaps.some((s) => stopsIn(text, s.words)));
  }
  /** In a log nothing is lost with a word too much. */
  inLog(text: string): Put[] {
    return findsOf([...this.#all].flatMap((h) => h.swaps))(text);
  }
  without<T>(value: T, whose: Whose, whole?: 'args'): T {
    if (whose === null || this.#all.size === 0) return value;
    const held = this.#for(whose);
    if (held.length === 0) return value;
    const owner =
      whose.inMemory === true ? (s: string): Put[] => this.in(s, { ...whose, isOwners: true }) : null;
    return swapped(
      value,
      held.flatMap((h) => h.swaps),
      { owner, ...(whole === undefined ? {} : { whole }) },
    );
  }
}
