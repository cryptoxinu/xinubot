import type { Json, JsonObject } from '@xinu/proto';
import { put } from './edits.ts';

/** Words that go, and what stands there from now on: the stand-in of the item in the vault that has them. */
export interface Swap {
  words: string;
  standIn: string;
  item: string;
}
interface Place {
  start: number;
  end: number;
}
interface Range extends Place {
  kind: string;
  item?: string;
}

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Where the words stand as words of their own: `4471` is no part of `44718`. */
export function placesIn(text: string, words: string): Place[] {
  const out: Place[] = [];
  if (words === '') return out;
  const isIn = (a: string | undefined, b: string | undefined): boolean =>
    /[\p{L}\d]/u.test(a ?? '') && /[\p{L}\d]/u.test(b ?? '');
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + words.length)) {
    const end = at + words.length;
    if (!isIn(text[at - 1], words[0]) && !isIn(words.at(-1), text[end])) out.push({ start: at, end });
  }
  return out;
}

/** What goes out of a text, in its order. */
export function putsIn(text: string, swaps: readonly Swap[]): (Place & { text: string; item: string })[] {
  const out: (Place & { text: string; item: string })[] = [];
  // The longest first: a value can be a part of another one.
  for (const s of [...swaps].sort((a, b) => b.words.length - a.words.length))
    for (const p of placesIn(text, s.words))
      if (!out.some((x) => x.start < p.end && p.start < x.end))
        out.push({ ...p, text: s.standIn, item: s.item });
  return out.sort((a, b) => a.start - b.start);
}

/** A text and the field with the places into it: of a block, and of a question in the owner's own words. */
const RANGED = [
  ['text', 'ranges', (v: JsonObject): boolean => v['type'] === 'text'],
  ['answer', 'answerRanges', (v: JsonObject): boolean => typeof v['prompt'] === 'string'],
] as const;

/**
 * Any stored value without the words, in every text of it. What points into a text points at the same things afterwards.
 * `chips`: the text is one that an app shows, so the stand-in says which item it stands for.
 */
export function swapped<T>(value: T, swaps: readonly Swap[], chips = false): T {
  const go = (v: Json): Json => {
    if (typeof v === 'string') return put(v, putsIn(v, swaps), []).text;
    if (Array.isArray(v)) return v.map(go);
    if (!isObject(v)) return v;
    const out: JsonObject = {};
    for (const [name, inner] of Object.entries(v)) out[name] = go(inner);
    for (const [text, ranges, mayHave] of RANGED) {
      const [said, there] = [v[text], v[ranges]];
      if (typeof said !== 'string' || (there !== undefined && !Array.isArray(there))) continue;
      const changes = putsIn(said, swaps);
      if (changes.length === 0) continue;
      const done = put(said, changes, (there ?? []) as unknown as Range[]);
      const own = done.places.map((p, i): Range => ({ ...p, kind: 'vault', item: changes[i]?.item ?? '' }));
      const all = [...done.ranges, ...(chips && mayHave(v) ? own : [])].sort((a, b) => a.start - b.start);
      out[text] = done.text;
      if (all.length > 0) out[ranges] = all as unknown as Json;
    }
    // A part of the conversation: the places of what another hand wrote lie beside its block.
    const { block, strange } = v;
    if (isObject(block) && typeof block['text'] === 'string' && Array.isArray(strange))
      out['strange'] = put(block['text'], putsIn(block['text'], swaps), strange as unknown as Place[])
        .ranges as unknown as Json;
    return out;
  };
  return go(value as Json) as T;
}

/**
 * Values that were found after a run had read them. What runs still holds them in its memory, so until it has ended they
 * go out of everything that is stored or sent.
 */
export class WithheldList {
  readonly #all = new Set<Swap>();

  add(swaps: readonly Swap[]): () => void {
    // An object of its own for each call, so that one end does not take back what another one still needs.
    const own = swaps.map((s) => ({ ...s }));
    for (const s of own) this.#all.add(s);
    return () => {
      for (const s of own) this.#all.delete(s);
    };
  }
  in(text: string): ReturnType<typeof putsIn> {
    return this.#all.size === 0 ? [] : putsIn(text, [...this.#all]);
  }
  without<T>(value: T): T {
    return this.#all.size === 0 ? value : swapped(value, [...this.#all]);
  }
}
