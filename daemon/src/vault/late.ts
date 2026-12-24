import type { MessageBlock } from '@xinu/proto';
import type { Clock, Redactor } from '../ports.ts';
import { put } from '../redact/edits.ts';
import { type Swap, findsOf, isMarked } from '../redact/withheld.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import { saidBefore } from './earlier.ts';
import { type Gathered, type Place, gather, heldBack } from './gather.ts';
import { type SealedItem, type Source, heldIn, readTake, sourceId } from './items.ts';
import { type LookInput, type Read, type SecondLook, holdUnread } from './reader/look.ts';
import { quoted } from './reader/marks.ts';
import type { Sealed, Sealing } from './sealing.ts';
import { type Said, readSaid, saidIn, standsIn, textsOf } from './source.ts';

/*
 * What is found once a message is stored: by a reader that was slow, or by the model that answers (R-312, steps 4 and 5).
 * It is worked out here and written by the gateway (`LateWords`), in one transaction with all that was made of the words.
 */

type Reader = Pick<SqlDriver, 'prepare'>;

/** A message that the reader still reads. */
export interface Pending {
  /** Null: it never will. */
  answer: Promise<Read | null>;
  /**
   * The message as it is once what was held back stands in it again, the parts that the reader names in that text, and
   * the items that it says are no secret.
   */
  of(read: Read | null): { texts: string[]; none: string[]; read: Read | null };
}
/** Other words of the owner in which the same value stands. */
interface Other {
  source: Source;
  /** What this was worked out on. */
  stored: string;
  blocks: MessageBlock[];
  items: SealedItem[];
}
/** What becomes of a message, for one transaction. */
export interface Settled {
  source: Source;
  /** The blocks that this was worked out on. When they are others by now, it is worked out again. */
  stored: string;
  blocks: MessageBlock[];
  items: SealedItem[];
  stamp: string | null;
  others: Other[];
  /** Whether no other words of the owner hold the value by now. */
  isStill(r: Reader): boolean;
  /** Items that go: what was held back, and what is no secret after all. */
  gone: string[];
  /** Words that a model has not seen stand in it again. */
  isMore: boolean;
  /** What went on in plain words until now, and the item that has it from here on. */
  open: Swap[];
  /** The texts in which they stood. */
  was: string[];
}
/** One value of a message that somebody may have read by now. */
interface Open {
  group: number;
  words: string;
}

/** So many other messages one value is taken out of. */
const MOST_OTHERS = 200;

interface LateOptions {
  store: () => Store;
  redactor: () => Redactor;
  clock: Clock;
  sealing: Sealing;
  second: SecondLook;
  count: { added: number };
}

export class Late {
  readonly #o: LateOptions;

  constructor(o: LateOptions) {
    this.#o = o;
  }

  /**
   * What the model that answers names in a stored message, word for word. Null: the words do not stand there, or the
   * owner said that they are no secret.
   */
  async caught(op: string, said: Said, quote: string): Promise<Settled | null> {
    const texts = textsOf(said.blocks);
    const found = said.blocks.map((b, i) =>
      quoted(texts[i] ?? '', quote, standsIn(b)).filter((f) => !this.#isKept(texts[i] ?? '', f, said)),
    );
    const groups = gather(texts, found);
    if (groups.length === 0) return null;
    return this.#sealed(op, said, { blocks: said.blocks, groups, isOpen: () => true });
  }

  /**
   * Reads what was held back, and puts right what the reader says of a message. `pending`: it was asked when the message
   * came. When the message says something else by now, or nobody was asked, the reader is asked anew. Without an answer
   * only what is named as a secret stays held. Null: nothing is to change. `op`: the same for each new try, as the helper
   * gives the words of an item to one operation alone.
   */
  async settled(op: string, source: Source, pending?: Pending): Promise<Settled | null> {
    const answer = pending === undefined ? null : await pending.answer;
    const first = pending?.of(answer);
    const { store, clock } = this.#o;
    const [said, held] = store().readTx((r) => [readSaid(r, source), heldIn(r, source)] as const);
    if (said === null || (pending === undefined && held.length === 0)) return null;
    const there = new Set(said.blocks.flatMap(standsIn).map((r) => r.item));
    const gone = [...held, ...(first?.none ?? [])].filter((item) => there.has(item));
    const back = new Map<string, string[]>();
    for (const item of gone) {
      const take = store().readTx((r) => readTake(r, item, source, clock.now()));
      back.set(item, await this.#o.sealing.putBack(op, take));
    }
    const { blocks, places } = withWords(said.blocks, back);
    const texts = textsOf(blocks);
    const isAsAsked = first !== undefined && JSON.stringify(first.texts) === JSON.stringify(texts);
    if (isAsAsked && first.read === null && held.length === 0) return null;
    const m = this.#lookAt(said, blocks, places);
    const read = isAsAsked ? first.read : await this.#o.second.read(m);
    const wasHeld = places.filter((p) => held.includes(p.item));
    const isIn = (list: readonly Place[], p: Place): boolean =>
      list.some((x) => x.block === p.block && x.start <= p.start && p.end <= x.end);
    if (read !== null) {
      const own = read.more.map((list, i) => list.filter((f) => !this.#isKept(texts[i] ?? '', f, said)));
      this.#o.count.added += own.flat().length;
      const groups = gather(texts, own);
      if (groups.length === 0 && gone.length === 0) return null;
      const now = groups.flatMap((g) => g.places);
      const isMore = places.some((p) => !isIn(now, p));
      const open = (f: Place): boolean => !isIn(places, f);
      return { ...(await this.#sealed(op, said, { blocks, groups, isOpen: open })), gone, isMore };
    }
    const least = holdUnread(m).flatMap((list, block) => list.map((p) => ({ ...p, block })));
    const stay = least.filter((p) => isIn(wasHeld, p));
    if (gone.length === held.length && wasHeld.every((p) => isIn(stay, p))) return null;
    const groups = stay.length === 0 ? [] : [heldBack(stay)];
    return { ...(await this.#sealed(op, said, { blocks, groups, isOpen: () => false })), gone, isMore: true };
  }

  /** It was not written, so what the helper holds for "Put back" goes. */
  undo(s: Settled): Promise<void> {
    return this.#o.sealing.undo(s);
  }
  async forget(items: readonly string[]): Promise<void> {
    for (const item of items) await this.#o.sealing.forget(item);
  }

  #isKept(text: string, at: { start: number; end: number }, { threadId }: Said): boolean {
    return this.#o.redactor().isKept(text, at, threadId);
  }

  #lookAt(said: Said, blocks: readonly MessageBlock[], places: readonly Place[]): LookInput {
    const { store } = this.#o;
    const { source, asked, threadId, at } = said;
    const before =
      'messageId' in source
        ? store().readTx((r) => saidBefore(r, threadId, { now: at, until: source.messageId }))
        : [{ isBot: true as const, text: asked ?? '' }];
    return {
      ...{ texts: textsOf(blocks), found: blocks.map(() => []), closed: blocks.map(standsIn), said: before },
      must: blocks.map((_, block) => places.filter((p) => p.block === block)),
    };
  }

  /** Seals the things, and what the owner said of them in other messages. */
  async #sealed(
    op: string,
    said: Said,
    m: { blocks: MessageBlock[]; groups: Gathered[]; isOpen: (f: Place) => boolean },
  ): Promise<Settled> {
    const { store, sealing } = this.#o;
    const { source, threadId: thread, space } = said;
    const texts = textsOf(m.blocks);
    const open = m.groups.flatMap((g, group): Open[] =>
      g.fields
        .filter((f) => f.secret && m.isOpen(f))
        .map((f) => ({ group, words: texts[f.block]?.slice(f.start, f.end) ?? '' })),
    );
    const others = store().readTx((r) => this.#elsewhere(r, said, open));
    const { sealed, stamp } = await sealing.seal({ op, space, thread }, m.blocks, texts, m.groups, {
      elsewhere: m.groups.map((_, group) =>
        others.flatMap((o) => {
          const words = wordsAt(o, group);
          return words.length === 0 ? [] : [words];
        }),
      ),
      apart: [source, ...others.map((o) => o.source)].map(sourceId),
    });
    const written = sealing.rewrite(m.blocks, texts, m.groups, sealed);
    const names = new Map(written.items.map((s) => [s.item, nameIn(written.blocks, s)]));
    return {
      ...{ source, stored: JSON.stringify(said.blocks), ...written, stamp, gone: [], isMore: false },
      others: this.#ofOthers(others, m.groups, sealed),
      isStill: (r) => keysOf(this.#elsewhere(r, said, open)) === keysOf(others),
      open: open.map(({ group, words }) => {
        const item = sealed[group]?.item ?? '';
        return { words, item, standIn: names.get(item) ?? '[vault: removed]' };
      }),
      was: textsOf(said.blocks).filter((text) => text !== ''),
    };
  }

  /** Other words of the owner in this thread that hold one of the values. An ordinary word there is only a word. */
  #elsewhere(r: Reader, said: Said, open: readonly Open[]): Elsewhere[] {
    const swaps = open
      .filter((o) => isMarked(o.words))
      .map((o): Swap => ({ words: o.words, standIn: '', item: String(o.group) }));
    if (swaps.length === 0) return [];
    const finds = findsOf(swaps);
    const out: Elsewhere[] = [];
    for (const source of saidIn(r, said.threadId)) {
      if (out.length >= MOST_OTHERS) break;
      if (sourceId(source) === sourceId(said.source)) continue;
      const other = readSaid(r, source);
      if (other === null) continue;
      const places = other.blocks.flatMap((b, block) => {
        const text = b.type === 'text' ? b.text : '';
        const closed = standsIn(b);
        return finds(text)
          .filter((p) => !closed.some((c) => c.start < p.end && p.start < c.end))
          .filter((p) => !this.#isKept(text, p, other))
          .map(({ start, end, item }) => ({ block, start, end, group: Number(item) }));
      });
      if (places.length > 0) out.push({ ...other, places });
    }
    return out;
  }

  #ofOthers(others: readonly Elsewhere[], groups: readonly Gathered[], sealed: readonly Sealed[]): Other[] {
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
      const { blocks, items } = this.#o.sealing.rewrite(
        ...([o.blocks, textsOf(o.blocks), own.map((x) => x.g), own.map((x) => x.s)] as const),
      );
      return {
        ...{ source: o.source, stored: JSON.stringify(o.blocks), blocks },
        items: items.map((s, i): SealedItem => ({ ...s, how: 'same', said: own[i]?.said ?? '' })),
      };
    });
  }
}

type Elsewhere = Said & { places: (Place & { group: number })[] };
const wordsAt = ({ blocks, places }: Elsewhere, group: number): string[] => {
  const texts = textsOf(blocks);
  return places.filter((p) => p.group === group).map((p) => texts[p.block]?.slice(p.start, p.end) ?? '');
};
const keysOf = (list: readonly Elsewhere[]): string =>
  JSON.stringify(list.map((o) => [sourceId(o.source), o.blocks]));
const nameIn = (blocks: readonly MessageBlock[], { at }: SealedItem): string => {
  const b = blocks[at.blockIndex];
  return b?.type === 'text' ? b.text.slice(at.range.start, at.range.end) : '';
};

/** A message with the owner's words where the stand-ins of these items are, and where they stand. */
function withWords(
  blocks: readonly MessageBlock[],
  words: ReadonlyMap<string, readonly string[]>,
): { blocks: MessageBlock[]; places: (Place & { item: string })[] } {
  const n = new Map<string, number>();
  const places: (Place & { item: string })[] = [];
  const out = blocks.map((b, block): MessageBlock => {
    if (b.type !== 'text' || b.ranges === undefined) return b;
    const its = b.ranges
      .filter((r) => r.kind === 'vault' && r.item !== undefined && words.has(r.item))
      .sort((x, y) => x.start - y.start);
    if (its.length === 0) return b;
    const puts = its.map(({ start, end, item = '' }) => {
      const at = n.get(item) ?? 0;
      n.set(item, at + 1);
      return { start, end, text: words.get(item)?.[at] ?? '' };
    });
    const done = put(
      b.text,
      puts,
      b.ranges.filter((r) => !its.includes(r)),
    );
    done.places.forEach((p, i) => places.push({ block, ...p, item: its[i]?.item ?? '' }));
    const next: MessageBlock = { ...b, text: done.text, ranges: done.ranges };
    if (done.ranges.length === 0) delete next.ranges;
    return next;
  });
  return { blocks: out, places };
}
