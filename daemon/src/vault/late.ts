import type { MessageBlock } from '@xinu/proto';
import type { Clock, Redactor } from '../ports.ts';
import { put } from '../redact/edits.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import type { Belongs } from './belongs.ts';
import { saidBefore } from './earlier.ts';
import { endOfWords } from './doubt.ts';
import { type Gathered, LONGER, type Place, gather, heldBack } from './gather.ts';
import { type Known, isStillHeld, knownIn } from './holding.ts';
import { type Other, type Value, elsewhere, openIn, rewritten, swapsOf, wordsOf } from './elsewhere.ts';
import { type SealedItem, type Source, heldIn, readTake, sourceId } from './items.ts';
import { type LookInput, type Read, type SecondLook, holdUnread } from './reader/look.ts';
import { KINDS } from './kinds.ts';
import { quoted } from './reader/marks.ts';
import { withReader } from './recognise.ts';
import type { Sealing } from './sealing.ts';
import { type Said, readSaid, standsIn, textsOf } from './source.ts';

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
   * The message as it is once what was held back stands in it again, the parts that the reader names in that text, each
   * with the doubt where it ends, and the items that it says are no secret.
   */
  of(read: Read | null): { texts: string[]; none: string[]; read: Read | null };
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
  isStill: (r: Reader) => boolean;
  /** Items that go: what was held back, and what is no secret after all. */
  gone: string[];
  /** Words that a model has not seen stand in it again. */
  isMore: boolean;
  /** Words that were held back have their own name in the vault now. */
  isNamed: boolean;
  /** Each value, and the item that has it from here on. */
  values: Value[];
  /** One of them went on in plain words until now. The others were held back. */
  isOpen: boolean;
  /** The texts in which they stood. */
  was: string[];
}
/** `todo`: null when nothing is to change. `known`: what the words that were held turned out to be. */
export interface Outcome {
  todo: Settled | null;
  known: Known[];
}
interface LateOptions {
  store: () => Store;
  redactor: () => Redactor;
  clock: Clock;
  sealing: Sealing;
  belongs: Belongs;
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
   * only what is named as a secret stays held. `op`: the same for each new try, as the helper gives the words of an item
   * to one operation alone. `before`: what the messages before it said of words that stand here as well.
   */
  async settled(
    op: string,
    source: Source,
    { pending, before = [] }: { pending?: Pending | undefined; before?: readonly Known[] } = {},
  ): Promise<Outcome> {
    const answer = pending === undefined ? null : await pending.answer;
    const first = pending?.of(answer);
    const { store, clock } = this.#o;
    const [said, held] = store().readTx((r) => [readSaid(r, source), heldIn(r, source)] as const);
    if (said === null || (pending === undefined && held.length === 0)) return NOTHING;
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
    if (isAsAsked && first.read === null && held.length === 0) return NOTHING;
    const m = this.#lookAt(said, blocks, places);
    const read = isAsAsked ? first.read : await this.#o.second.read(m);
    const wasHeld = places.filter((p) => held.includes(p.item));
    const isIn = (list: readonly Place[], p: Place): boolean =>
      list.some((x) => x.block === p.block && x.start <= p.start && p.end <= x.end);
    const wordsAt = (p: Place): string => texts[p.block]?.slice(p.start, p.end) ?? '';
    const own = texts.map((text, i) => {
      const more = (read?.more[i] ?? []).map((f) => (isAsAsked ? f : endOfWords(text, f)));
      this.#o.count.added += more.length;
      const again = knownIn(text, before).filter((f) => !standsIn(blocks[i]).some((r) => isOver(r, f)));
      return withReader(text, again, more).filter((f) => !this.#isKept(text, f, said));
    });
    const groups = gather(texts, own);
    const now = groups.flatMap((g) => g.places);
    const isFree = (list: readonly Place[], p: Place): boolean =>
      !list.some((x) => x.block === p.block && isOver(x, p));
    // Without a reader what is named as a secret stays, and what repeats words that stay held themselves.
    const least = read === null ? holdUnread(m).flatMap((l, block) => l.map((p) => ({ ...p, block }))) : [];
    const stay = least.filter((p) => isIn(wasHeld, p) && isFree(now, p));
    stay.push(...wasHeld.filter((p) => isStillHeld(wordsAt(p), before) && isFree([...now, ...stay], p)));
    const known = [
      ...groups.flatMap((g) =>
        g.fields.flatMap((f) =>
          f.secret ? [{ words: wordsAt(f), is: { kind: g.kind, field: nameOf(g.kind, f.name) } }] : [],
        ),
      ),
      ...stay.map((p) => ({ words: wordsAt(p), is: null })),
    ];
    const isSame = gone.length === held.length && wasHeld.every((p) => isIn(stay, p));
    if (groups.length === 0 && (gone.length === 0 || isSame)) return { todo: null, known };
    const all = stay.length === 0 ? groups : [...groups, heldBack(stay)];
    const isMore = places.some((p) => !isIn([...now, ...stay], p));
    const isNamed = wasHeld.some((p) => !isFree(now, p));
    const open = (f: Place): boolean => !isIn(places, f);
    const todo = await this.#sealed(op, said, { blocks, groups: all, isOpen: open });
    return { todo: { ...todo, gone, isMore, isNamed }, known };
  }

  /** It was not written, so what the helper holds for "Put back" goes. */
  undo(s: Settled): Promise<void> {
    return this.#o.sealing.undo(s);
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
    const groups = this.#o.belongs.of({ thread, source }, m.blocks, m.groups);
    const open = openIn(groups, texts);
    // What a device that may be a stranger's says changes no other words of the owner, as nothing could take that back.
    const spread = said.stranger === undefined ? open : [];
    const { others, isStill } = await elsewhere(
      store(),
      said,
      { open: spread, groups },
      (text, at, threadId) => this.#o.redactor().isKept(text, at, threadId),
    );
    const { sealed, stamp } = await sealing.seal({ op, space, thread }, m.blocks, texts, groups, {
      elsewhere: wordsOf(others, groups),
      apart: [source, ...others.map((o) => o.source)].map(sourceId),
    });
    const written = sealing.rewrite(m.blocks, texts, groups, sealed);
    return {
      ...{
        source,
        stored: JSON.stringify(said.blocks),
        ...written,
        stamp,
        gone: [],
        isMore: false,
        isNamed: false,
      },
      others: await rewritten(sealing, others, groups, sealed),
      isStill,
      values: swapsOf(open, groups, sealed, written),
      isOpen: openIn(groups, texts, m.isOpen).length > 0,
      was: textsOf(said.blocks).filter((text) => text !== ''),
    };
  }
}

const NOTHING: Outcome = { todo: null, known: [] };
/** The longer reading of a value is one as well. */
const nameOf = (kind: Gathered['kind'], field: string): string =>
  field === LONGER ? (KINDS[kind].secret[0] ?? field) : field;
const isOver = (a: Pick<Place, 'start' | 'end'>, b: Pick<Place, 'start' | 'end'>): boolean =>
  a.start < b.end && b.start < a.end;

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
