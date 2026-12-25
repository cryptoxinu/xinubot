import type { MessageBlock } from '@xinu/proto';
import { type Swap, findsOf, isMarked, isUnique } from '../redact/withheld.ts';
import type { SqlDriver } from '../store/index.ts';
import type { Gathered, Place } from './gather.ts';
import { type SealedItem, type Source, sourceId } from './items.ts';
import { namedAs } from './named.ts';
import type { Sealed, Sealing } from './sealing.ts';
import { isInWords, isValueLike } from './suspect.ts';
import { tokens, trim } from './text.ts';
import { type Said, readSaid, saidIn, standsIn, textsOf } from './source.ts';

/*
 * The other messages and answers of the owner in which a value stands that is taken now (R-545). Each of them gets the
 * stand-in as well, with an "Undo" of its own.
 */

type Reader = Pick<SqlDriver, 'prepare'>;

/** One value of a message that somebody may have read by now. */
export interface Open {
  group: number;
  words: string;
}
/** Other words of the owner in which the same value stands. */
export interface Other {
  source: Source;
  threadId: string;
  /** What this was worked out on. */
  stored: string;
  blocks: MessageBlock[];
  items: SealedItem[];
}
export type Elsewhere = Said & { places: (Place & { group: number })[] };

/** So many other messages one value is taken out of: the helper gives the words of 200, and one of them is kept back. */
export const MOST_OTHERS = 199;

/** The values of these things, as they stand in the texts. */
export const openIn = (
  groups: readonly Gathered[],
  texts: readonly string[],
  isOpen: (f: Place) => boolean = () => true,
): Open[] =>
  groups.flatMap((g, group): Open[] =>
    g.fields
      .filter((f) => f.secret && g.isHeld !== true && isOpen(f))
      .map((f) => texts[f.block]?.slice(f.start, f.end) ?? '')
      .flatMap((words) => [words, ...(g.by === 'owner' ? valuesIn(words) : [])])
      .map((words) => ({ group, words })),
  );
/** The owner saved whole sentences: elsewhere the value in them stands without the rest. */
const valuesIn = (words: string): string[] => {
  const list = tokens(words);
  if (list.length < 2) return [];
  return list.flatMap((t, i) => (isValueLike(list, i) && !isInWords(t) ? [trim(t.text)] : []));
};

/**
 * A marked value in this conversation, and one that stands nowhere by chance in the others of the space. An ordinary word
 * only where it stands as this secret: anywhere else it is only a word.
 */
export function elsewhere(
  r: Reader,
  of: Pick<Said, 'threadId' | 'space'> & { source: Source | null },
  { open, groups }: { open: readonly Open[]; groups: readonly Pick<Gathered, 'title'>[] },
  isKept: (text: string, at: Place, thread: string) => boolean,
): Elsewhere[] {
  const swaps = open.map((o): Swap => ({
    ...{ words: o.words, standIn: '', item: String(o.group) },
    where: namedAs(groups[o.group]?.title ?? ''),
  }));
  if (swaps.length === 0) return [];
  const without =
    (isIt: (words: string) => boolean) =>
    ({ where, ...s }: Swap): Swap =>
      isIt(s.words) || where === undefined ? s : { ...s, where };
  const [here, there] = [findsOf(swaps.map(without(isMarked))), findsOf(swaps.map(without(isUnique)))];
  const out: Elsewhere[] = [];
  for (const source of saidIn(r, of.space, of.threadId)) {
    if (out.length >= MOST_OTHERS) break;
    if (of.source !== null && sourceId(source) === sourceId(of.source)) continue;
    const other = readSaid(r, source);
    if (other === null) continue;
    const finds = other.threadId === of.threadId ? here : there;
    const places = other.blocks.flatMap((b, block) => {
      const text = b.type === 'text' ? b.text : '';
      const closed = standsIn(b);
      return finds(text)
        .filter((p) => !closed.some((c) => c.start < p.end && p.start < c.end))
        .map(({ start, end, item }) => ({ block, start, end, group: Number(item) }))
        .filter((p) => !isKept(text, p, other.threadId));
    });
    if (places.length > 0) out.push({ ...other, places });
  }
  return out;
}

const wordsAt = ({ blocks, places }: Elsewhere, group: number): string[] => {
  const texts = textsOf(blocks);
  return places.filter((p) => p.group === group).map((p) => texts[p.block]?.slice(p.start, p.end) ?? '');
};
/** For each thing, how it stands in the others: what is sealed with it. */
export const wordsOf = (others: readonly Elsewhere[], groups: readonly Gathered[]): string[][][] =>
  groups.map((_, group) =>
    others.flatMap((o) => {
      const words = wordsAt(o, group);
      return words.length === 0 ? [] : [words];
    }),
  );
/** What the others say. When it is another text by now, all of it is worked out again. */
export const keysOf = (list: readonly Elsewhere[]): string =>
  JSON.stringify(list.map((o) => [sourceId(o.source), o.blocks]));

/** The others as they stand from here on. `sealed` has their words in the order of `wordsOf`. */
export function rewritten(
  sealing: Pick<Sealing, 'rewrite'>,
  others: readonly Elsewhere[],
  groups: readonly Gathered[],
  sealed: readonly Sealed[],
): Other[] {
  const next = groups.map(() => 0);
  return others.map((o) => {
    const own = groups.flatMap((g, group) => {
      const places = o.places.filter((p) => p.group === group);
      const s = sealed[group];
      if (places.length === 0 || s === undefined) return [];
      const said = s.elsewhere?.[next[group] ?? 0];
      next[group] = (next[group] ?? 0) + 1;
      if (said === undefined) throw new TypeError('the words of a message came back from no seal');
      return [{ g: { ...g, places }, s, said }];
    });
    const { blocks, items } = sealing.rewrite(
      ...([o.blocks, textsOf(o.blocks), own.map((x) => x.g), own.map((x) => x.s)] as const),
    );
    return {
      ...{ source: o.source, threadId: o.threadId, stored: JSON.stringify(o.blocks), blocks },
      items: items.map((s, i): SealedItem => ({ ...s, how: 'same', said: own[i]?.said ?? '' })),
    };
  });
}

/** What goes out of all that was made of the values, and the stand-in of each. */
export function swapsOf(
  open: readonly Open[],
  sealed: readonly Sealed[],
  written: { blocks: readonly MessageBlock[]; items: readonly SealedItem[] },
): Swap[] {
  const names = new Map(written.items.map((s) => [s.item, nameIn(written.blocks, s)]));
  return open.map(({ group, words }) => {
    const item = sealed[group]?.item ?? '';
    return { words, item, standIn: names.get(item) ?? '[vault: removed]' };
  });
}
const nameIn = (blocks: readonly MessageBlock[], { at }: SealedItem): string => {
  const b = blocks[at.blockIndex];
  return b?.type === 'text' ? b.text.slice(at.range.start, at.range.end) : '';
};
