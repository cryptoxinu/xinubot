import type { MessageBlock } from '@xinu/proto';
import { othersFirst } from '../clock.ts';
import { type Finds, type Swap, findsOf, isMarked, isUnique } from '../redact/withheld.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import type { Gathered, Place } from './gather.ts';
import { type SealedItem, type Source, sourceId } from './items.ts';
import { namedAs } from './named.ts';
import type { Sealed, Sealing } from './sealing.ts';
import { isInWords, isValueLike } from './suspect.ts';
import { tokens, trim } from './text.ts';
import { type Said, newest, readSaid, saidIn, standsIn, storedOf, textsOf } from './source.ts';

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
  /** In how many places each item stands. */
  counts: ReadonlyMap<string, number>;
}
export type Elsewhere = Said & { places: (Place & { group: number })[] };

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

/** So many are read, and so many written anew, before everything else has its turn. */
const [PAGE, AT_ONCE] = [100, 25];
/** What somebody is asked about each place: whether the owner has said there that these words are no secret. */
export type IsKept = (text: string, at: Place, thread: string) => boolean;

/**
 * How values are found in other words of the owner: a marked one in this conversation, and in the others of the space one
 * that stands nowhere by chance. An ordinary word only where it stands as this secret: anywhere else it is only a word.
 */
export function findersOf(values: readonly { words: string; item: string; title: string }[]): {
  here: Finds;
  there: Finds;
} {
  const finds = (isIt: (words: string) => boolean): Finds =>
    findsOf(
      values.map(({ words, item, title }): Swap => {
        const where = isIt(words) ? undefined : namedAs(title);
        return { words, item, standIn: '', ...(where === undefined ? {} : { where }) };
      }),
    );
  return { here: finds(isMarked), there: finds(isUnique) };
}
/** The places of these words that are open: no stand-in is there, and the owner has not said that they are no secret. */
export const openAt = (said: Said, finds: Finds, isKept: IsKept): (Place & { item: string })[] =>
  said.blocks.flatMap((b, block) => {
    const text = b.type === 'text' ? b.text : '';
    const closed = standsIn(b);
    return finds(text)
      .filter((p) => !closed.some((c) => c.start < p.end && p.start < c.end))
      .map(({ start, end, item }) => ({ block, start, end, item }))
      .filter((p) => !isKept(text, p, said.threadId));
  });

export interface Others {
  others: Elsewhere[];
  /** Whether that is still all of it: no other words of the owner hold a value by now. */
  isStill: (r: Reader) => boolean;
}
/** Looks through all that the owner said in the space, a page at a time. */
export async function elsewhere(
  store: Pick<Store, 'readTx'>,
  of: Pick<Said, 'threadId' | 'space'> & { source: Source | null },
  { open, groups }: { open: readonly Open[]; groups: readonly Pick<Gathered, 'title'>[] },
  isKept: IsKept,
): Promise<Others> {
  if (open.length === 0) return { others: [], isStill: () => true };
  const { here, there } = findersOf(
    open.map((o) => ({ words: o.words, item: String(o.group), title: groups[o.group]?.title ?? '' })),
  );
  const own = of.source === null ? null : sourceId(of.source);
  const lookAt = (r: Reader, source: Source): Elsewhere | null => {
    const other = sourceId(source) === own ? null : readSaid(r, source);
    if (other === null) return null;
    const places = openAt(other, other.threadId === of.threadId ? here : there, isKept);
    return places.length === 0
      ? null
      : { ...other, places: places.map(({ item, ...p }) => ({ ...p, group: Number(item) })) };
  };
  const [all, until] = store.readTx((r) => [saidIn(r, of.space, of.threadId), newest(r)] as const);
  const others: Elsewhere[] = [];
  /** What the others say, as it is stored. When it is another text by now, all of it is worked out again. */
  const known = new Map<string, string>();
  for (let i = 0; i < all.length; i += PAGE) {
    store.readTx((r) => {
      const found = all.slice(i, i + PAGE).flatMap((source) => lookAt(r, source) ?? []);
      others.push(...found);
      for (const [id, stored] of storedOf(
        r,
        found.map((o) => sourceId(o.source)),
      ))
        known.set(id, stored);
    });
    await othersFirst();
  }
  const isOpen = ({ blocks, places, threadId }: Elsewhere): boolean => {
    const texts = textsOf(blocks);
    return places.every((p) => !isKept(texts[p.block] ?? '', p, threadId));
  };
  return {
    others,
    isStill: (r) => {
      const now = storedOf(r, [...known.keys()]);
      return (
        [...known].every(([id, stored]) => now.get(id) === stored) &&
        others.every(isOpen) &&
        saidIn(r, of.space, of.threadId, until).every(
          (source) => known.has(sourceId(source)) || lookAt(r, source) === null,
        )
      );
    },
  };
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

/** The others as they stand from here on. `sealed` has their words in the order of `wordsOf`. */
export async function rewritten(
  sealing: Pick<Sealing, 'rewrite'>,
  others: readonly Elsewhere[],
  groups: readonly Gathered[],
  sealed: readonly Sealed[],
): Promise<Other[]> {
  const next = groups.map(() => 0);
  const one = (o: Elsewhere): Other => {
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
      counts: new Map(own.map((x) => [x.s.item, x.g.places.length])),
    };
  };
  const all: Other[] = [];
  for (let i = 0; i < others.length; i += AT_ONCE) {
    if (i > 0) await othersFirst();
    all.push(...others.slice(i, i + AT_ONCE).map(one));
  }
  return all;
}

/** What goes out of all that was made of a value, and its stand-in. `title`: how the thing is called. */
export type Value = Swap & { title: string };
/** The values with their stand-ins. */
export function swapsOf(
  open: readonly Open[],
  groups: readonly Pick<Gathered, 'title'>[],
  sealed: readonly Sealed[],
  written: { blocks: readonly MessageBlock[]; items: readonly SealedItem[] },
): Value[] {
  const names = new Map(written.items.map((s) => [s.item, nameIn(written.blocks, s)]));
  return open.map(({ group, words }) => {
    const item = sealed[group]?.item ?? '';
    return {
      ...{ words, item, standIn: names.get(item) ?? '[vault: removed]' },
      title: groups[group]?.title ?? '',
    };
  });
}
const nameIn = (blocks: readonly MessageBlock[], { at }: SealedItem): string => {
  const b = blocks[at.blockIndex];
  return b?.type === 'text' ? b.text.slice(at.range.start, at.range.end) : '';
};
