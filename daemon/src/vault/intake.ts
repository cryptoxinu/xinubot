import type { MessageBlock } from '@xinu/proto';
import type { Helper } from '../helper/client.ts';
import type { Logger } from '../log.ts';
import type { Clock, Redactor } from '../ports.ts';
import { PLACEHOLDERS } from '../redact/patterns.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import { Belongs, type BelongsOptions } from './belongs.ts';
import { type Earlier, earlier, saidBefore } from './earlier.ts';
import { readingOf } from './file-text.ts';
import { isCorrection } from './followup.ts';
import { endOfWords } from './doubt.ts';
import { type Other, type Value, elsewhere, openIn, rewritten, swapsOf, wordsOf } from './elsewhere.ts';
import { type Gathered, type Place, gather, heldBack, moreAfter } from './gather.ts';
import { type SealedItem, type Source, type Take, sourceId } from './items.ts';
import { Holding, type Repeats } from './holding.ts';
import { FILE_FIELD, isSecretField } from './kinds.ts';
import { Late, type Pending } from './late.ts';
import type { Typed } from './left-out.ts';
import { anotherAnswer } from './question.ts';
import type { Turn } from './reader/ask.ts';
import type { VaultReader } from './reader/child.ts';
import { type Look, type LookInput, type Read, SecondLook } from './reader/look.ts';
import { type Found, leftIn, recognise, signInCodes, withReader } from './recognise.ts';
import { whole } from './rest.ts';
import type { SealedFile } from './sealed-file.ts';
import { type Sealed, Sealing } from './sealing.ts';
import { fileNameInShort } from './short.ts';
import { standsIn } from './source.ts';

/*
 * The way of the owner's words in (rule 21). Nothing here keeps a value: it lives as long as the call that seals it, or
 * as long as a reader that is late, and what comes out of here names it only by its item.
 */

export interface Taken {
  /** An incoming private thread must be known before the message and its takes are written. */
  threadId?: string;
  /** Each value replaced by its stand-in, with a range of kind `vault`. */
  blocks: MessageBlock[];
  items: SealedItem[];
  /** Codes of a sign-in: taken out and not kept. */
  codes: number;
  /** The name of a file held a value: it stands under its short form, and nothing of it is kept. */
  renamed: boolean;
  /** The net was asked as well. */
  net: boolean;
  /** Each value that was taken, by the item that has it. */
  values: Value[];
  /** Other words of the owner in the space in which one of them stands, as they are from here on (R-545). */
  others: Other[];
  /** Whether those are all of them, asked in the transaction that writes them. */
  isStill: (r: Pick<SqlDriver, 'prepare'>) => boolean;
  /** What the vault held of these kinds when the values were sealed. Null: it was not asked. */
  stamp: string | null;
  /** What the reader said, for another try with the same words. */
  look?: Look;
  /** The reader is not done. Until it is, a held item stands where a value may be, and `Late` puts right what it says. */
  late?: Pending;
  /** The words that are held back, so that the next message that says one of them is held as well. */
  holds?: { space: string; words: string[] };
  /** Files of the message with a secret in them, by the place of their block: each becomes an item (L84a). */
  files?: { at: number; blob: string; taken: Taken }[];
  /** It repeats such a word itself: what the messages before it said, once they are settled. */
  repeats?: Repeats['over'];
}
/** Nothing was taken, so nothing stands elsewhere. */
const NOWHERE: Pick<Taken, 'values' | 'others'> = { values: [], others: [] };
/** A file under `home/`: its path stands where a message has its thread. */
export interface FileHow {
  path: string;
  /** The stand-ins that are this file's own. Any other is what somebody wrote by hand. */
  stands: ReadonlySet<string>;
  /** What the file holds now: the lines that differ are the owner's. */
  inForce: string | null;
}
interface How {
  whole?: boolean;
  net?: boolean;
  file?: FileHow;
  look?: Look;
  /** Typed under the lock: this part of the first block is a value, whatever it looks like. */
  hidden?: { start: number; end: number };
}
export interface TakeInput {
  blocks: readonly MessageBlock[];
  space: string;
  thread: string;
  op: string;
  /** These words answer a question on a card, which the run goes on with at once. */
  asked?: string;
  /** They stand here already, and the owner saves them. */
  source?: Source;
  /**
   * From a device of which the owner has still to say that it is theirs (R-541). What it gives changes no other words of
   * theirs, as nothing could take that back.
   */
  isInQuestion?: boolean;
  /** Called with the values that are found, before they are sealed. */
  found?(values: { words: string; title: string }[]): Promise<void>;
}
export interface IntakeOptions extends Pick<BelongsOptions, 'itemOfTask' | 'names'> {
  helper: () => Helper | null;
  store: () => Store;
  redactor: () => Redactor;
  clock: Clock;
  log: () => Logger;
  /** Who reads what code could not decide (R-312, step 4). Null: this build has none, and code decides alone. */
  reader?: () => VaultReader | null;
  /** Another recogniser, for a test that makes it blind. */
  recognise?: typeof recognise;
}

interface TypedMore {
  file?: SealedFile;
  isAttached?: boolean;
  isNew?: boolean;
}

/** "And a 6 at the end": a piece of what the message before gave is kept with it, in a field of its own. */
function goingOn(groups: Gathered[], last: Earlier | undefined): Gathered[] {
  const [one, ...more] = groups;
  if (one === undefined || more.length > 0 || one.corrects !== undefined || last?.item === undefined)
    return groups;
  if (one.by !== 'reader') return groups;
  const name = moreAfter(last.fields ?? []);
  const fields = one.fields.map((f) => ({ ...f, name: f.secret ? name : f.name }));
  return [{ ...one, kind: last.kind, title: last.title, fields, corrects: last.item }];
}

export class Intake {
  readonly #o: IntakeOptions;
  readonly #count = { missed: 0, codes: 0 };
  /** Of the reader (rule 33): messages it read in time, late and never, parts it added and messages held back. */
  readonly #read = { read: 0, late: 0, unread: 0, added: 0, held: 0 };
  readonly #second: SecondLook;
  readonly #sealing: Sealing;
  readonly #belongs: Belongs;
  /** What is found once a message is stored. */
  readonly late: Late;
  readonly holding: Holding;

  constructor(o: IntakeOptions) {
    this.#o = o;
    this.holding = new Holding(o.clock);
    this.#second = new SecondLook({ clock: o.clock, log: o.log, reader: () => o.reader?.() ?? null });
    this.#sealing = new Sealing(o);
    this.#belongs = new Belongs(o);
    this.late = new Late({
      ...{ store: o.store, redactor: o.redactor, clock: o.clock, count: this.#read },
      ...{ second: this.#second, sealing: this.#sealing, belongs: this.#belongs },
    });
  }

  /** What was done since the start, for health (rule 24). */
  get counts(): Readonly<Record<'sealed' | 'failed' | 'missed' | 'codes' | 'putBack' | 'forgotten', number>> {
    const { sealed, failed, ...later } = this.#sealing.counts;
    return { sealed, failed, ...this.#count, ...later };
  }
  get readerCounts(): Readonly<Record<'read' | 'late' | 'unread' | 'added' | 'held', number>> {
    return this.#read;
  }

  /**
   * Takes what is worth keeping out of what the owner gave, and has it sealed. Nothing is stored here: the caller writes
   * the items and the blocks in one transaction, or takes the seal back with `undo`. `whole`: the owner said to keep
   * it, so without a find the whole of it is a note. `net`: what the redactor still sees is a note as well, after the
   * store refused what this gave before. `file`: any program could have written it, so nothing in it is compared with
   * what the vault holds, and each value is an item of its own.
   */
  async take(input: TakeInput, how: How = {}): Promise<Taken> {
    const { redactor } = this.#o;
    const net = how.net === true;
    const { file } = how;
    const stands = input.blocks.map((b) => (input.source === undefined ? [] : standsIn(b)));
    const blocks = input.blocks.map((b, i) => (stands[i]?.length === 0 ? plain(b, file?.stands) : b));
    // The owner saves what is left of a message: all of it, so nobody looks for a part.
    const standIns = blocks.flatMap((b, i) =>
      (stands[i] ?? []).map((r) => (b.type === 'text' ? b.text.slice(r.start, r.end) : '')),
    );
    const isRest = standIns.length > 0;
    const renamed = blocks.some((b, i) => isRenamed(b, input.blocks[i]));
    const texts = blocks.map((b) => (b.type === 'text' ? b.text : ''));
    const codes = texts.map((text) => (file === undefined && !isRest ? signInCodes(text) : []));
    const read = this.#o.recognise ?? recognise;
    const alone = isRest
      ? texts.map(() => [])
      : texts.map((text) => (file === undefined ? read : readingOf(file.path, file.inForce))(text));
    // A message that gives something by itself is read with the one before it only when it puts that one right.
    const gives = alone.some((f) => f.length > 0);
    const said = file === undefined ? this.#said(input) : [];
    // "Which size?", "44": only a question that names a secret makes a bare answer one, whatever was said before it.
    const another = gives ? null : anotherAnswer(texts.join(' '), said);
    const last =
      file === undefined && !isRest && another === null && (!gives || texts.some(isCorrection))
        ? this.#o.store().readTx((r) => earlier(r, input.thread, this.#o.clock.now()))
        : undefined;
    const before = gives ? undefined : last;
    const first = texts.findIndex((text) => text !== '');
    const isOpen = (text: string, f: Place | Found): boolean => !redactor().isKept(text, f, input.thread);
    const byCode = texts.map((text, i) => {
      const finds = before !== undefined && i === first ? read(text, before) : (alone[i] ?? []);
      return finds.filter((f) => isOpen(text, f));
    });
    // Without a find by code the whole of it is kept, so there is nothing more to look for.
    const isWhole = how.whole === true && !byCode.some((f) => f.length > 0);
    const look =
      file !== undefined || isWhole || another?.isNone === true
        ? null
        : (how.look ?? (await this.#look({ texts, found: byCode, closed: codes, said }, before)));
    const [more, drop] = look?.how === 'read' ? [look.more, look.drop] : [[], []];
    const found = texts.map((text, i) => {
      const own = withReader(
        text,
        // What the reader read may be of an earlier try, so a find is told by its place.
        (byCode[i] ?? []).filter((f) => !drop[i]?.some((d) => d.start === f.start && d.end === f.end)),
        (more[i] ?? []).filter((f) => isOpen(text, f)).map((f) => endOfWords(text, f)),
      );
      const all = net ? this.#withNet(input.thread, text, own, codes[i] ?? []) : own;
      return i === 0 && how.hidden !== undefined ? withHidden(all, how.hidden) : all;
    });
    // What was typed under the lock is kept, also when it looks like the code of a sign-in.
    if (how.hidden !== undefined) codes[0] = (codes[0] ?? []).filter((c) => !meets(c, how.hidden));
    if (net && file === undefined) this.#count.missed += 1;
    const things = gather(texts, found);
    let groups =
      file === undefined
        ? this.#belongs.of({ thread: input.thread, source: input.source }, blocks, things, { last, before })
        : things;
    if (found.flat().some((f) => f.isPart === true)) groups = goingOn(groups, last);
    if (isRest) groups = whole(texts, stands, standIns);
    else if (groups.length === 0 && how.whole === true) groups = whole(texts, codes);
    const removed = codes.flatMap((list, block) => list.map((c) => ({ ...c, block })));
    const repeats = this.holding.repeatsIn(
      input.space,
      file === undefined && how.whole !== true ? texts : [],
    );
    const back = this.#heldBack(input, texts, { look, again: repeats.places }, [
      ...groups.flatMap((g) => g.places),
      ...removed,
    ]);
    if (back !== undefined) groups = [...groups, back];
    const gone = removed.filter((c) => !groups.some((g) => g.places.some((p) => overlaps(p, c))));
    this.#count.codes += gone.length;
    const again = look === null ? {} : { look };
    if (groups.length === 0 && gone.length === 0 && look?.how !== 'late')
      return {
        ...{ blocks, items: [], codes: 0, renamed, net, stamp: '', ...NOWHERE, ...again },
        isStill: repeats.isAll,
      };
    // What stands in a file is nowhere compared with what the owner has said.
    const open = file === undefined && input.isInQuestion !== true ? openIn(groups, texts) : [];
    if (open.length > 0)
      await input.found?.(open.map((v) => ({ words: v.words, title: groups[v.group]?.title ?? '' })));
    const { others, isStill } = await elsewhere(
      this.#o.store(),
      { threadId: input.thread, space: input.space, source: input.source ?? null },
      { open, groups },
      (text, at, thread) => redactor().isKept(text, at, thread),
    );
    const { sealed, stamp } = await this.#sealing.seal(input, blocks, texts, groups, {
      ...{ isFile: file !== undefined, elsewhere: wordsOf(others, groups) },
      apart: [...(input.source === undefined ? [] : [input.source]), ...others.map((o) => o.source)].map(
        sourceId,
      ),
    });
    const written = this.#sealing.rewrite(blocks, texts, groups, sealed, gone, file?.stands);
    const taken = {
      threadId: input.thread,
      ...{ ...written, codes: gone.length, renamed, net, stamp, ...again },
      values: swapsOf(open, groups, sealed, written),
      others: await rewritten(this.#sealing, others, groups, sealed),
      isStill: (r: Pick<SqlDriver, 'prepare'>) => repeats.isAll() && isStill(r),
      ...(back === undefined ? {} : heldIn(back, texts, input.space)),
      ...(repeats.places.length === 0 ? {} : { repeats: repeats.over }),
    };
    if (look?.how !== 'late') return taken;
    const m = { blocks, texts, byCode, groups: groups.filter((g) => g !== back), sealed, gone };
    return { ...taken, late: { answer: look.answer, of: (read) => this.#lateOf(m, read) } };
  }

  /**
   * One thing from a form. It stood in no message, so nothing is rewritten and only the seal is made. `isNew`: it is an item
   * of its own, whatever the vault holds already.
   */
  async takeTyped(
    input: Omit<TakeInput, 'blocks'>,
    typed: Typed,
    /** `isAttached`: the file itself is what the owner gave, so it alone is put back, and it is always a new item. */
    { file: kept, isAttached = false, isNew = isAttached }: TypedMore = {},
  ): Promise<Taken> {
    const all = [...typed.fields, ...(kept === undefined ? [] : [{ name: FILE_FIELD, value: kept.field }])];
    const texts = all.map((f) => f.value);
    const fields = all.map((f, block) => ({
      ...{ name: f.name, secret: isSecretField(typed.kind, f.name) },
      ...{ block, start: 0, end: f.value.length },
    }));
    const places = fields
      .filter((f) => !isAttached || f.name === FILE_FIELD)
      .map(({ block, start, end }) => ({ block, start, end }));
    const group: Gathered = {
      ...{ kind: typed.kind, by: 'owner', fields, places, title: typed.title },
      // A code goes into a page of just this origin, so it is kept as it was typed, also with its "www.".
      ...(typed.kind === 'code' && typed.site !== undefined ? { site: typed.site } : {}),
    };
    // The site is read as it would be in a message, from words that hold no value.
    const words = [...texts.map(() => ''), typed.site ?? ''];
    const blocks = words.map((text): MessageBlock => ({ type: 'text', text, inputKind: 'typed' }));
    const { sealed, stamp } = await this.#sealing.seal(input, blocks, texts, [group], { isFile: isNew });
    const at = { blockIndex: 0, range: { start: 0, end: 0, kind: 'vault' as const } };
    const file = kept === undefined ? {} : { file: kept };
    return {
      threadId: input.thread,
      ...{ blocks: [], items: sealed.map((s) => ({ ...s, ...file, at })) },
      ...{ codes: 0, renamed: false, net: false, stamp, ...NOWHERE, isStill: () => true },
    };
  }

  /**
   * What somebody else sent, once the owner keeps it (R-705). Nothing in it is compared with what the vault holds: their
   * words change no item of the owner. The text is of no message here, so nothing is rewritten.
   */
  async takeSent(
    input: Omit<TakeInput, 'blocks'>,
    { text, things }: { text: string; things: readonly Gathered[] },
  ): Promise<Taken> {
    // Without a thread, whose last site it could else be taken for.
    const { sealed, stamp } = await this.#sealing.seal({ ...input, thread: '' }, [], [text], things, {
      isFile: true,
    });
    const at = { blockIndex: 0, range: { start: 0, end: 0, kind: 'vault' as const } };
    return {
      threadId: input.thread,
      ...{ blocks: [], items: sealed.map((s) => ({ ...s, at })) },
      ...{ codes: 0, renamed: false, net: false, stamp, ...NOWHERE, isStill: () => true },
    };
  }

  /** What was said just before: in the thread, or on the card that is answered. */
  #said({ asked, thread }: TakeInput): Turn[] {
    const now = this.#o.clock.now();
    return asked === undefined
      ? this.#o.store().readTx((r) => saidBefore(r, thread, { now }))
      : [{ isBot: true, text: asked }];
  }

  async #look(
    m: Pick<LookInput, 'texts' | 'found' | 'closed' | 'said'>,
    open: Earlier | undefined,
  ): Promise<Look | null> {
    const look = await this.#second.look({
      ...m,
      ...(open === undefined ? {} : { open }),
    });
    if (look !== null) this.#read[look.how] += 1;
    if (look?.how === 'read') this.#read.added += look.more.flat().length;
    return look;
  }

  /**
   * What could be a value and nobody has read, and `again`, the words that stand in a message that is held: one note,
   * which one tap puts back.
   */
  #heldBack(
    input: TakeInput,
    texts: readonly string[],
    { look, again }: { look: Look | null; again: readonly Place[] },
    taken: readonly Place[],
  ): Gathered | undefined {
    const hold = look === null || look.how === 'read' ? [] : look.hold;
    const open = hold.flatMap((list, block) => list.map((p) => ({ ...p, block })));
    const places = [...open, ...again.filter((p) => !open.some((x) => overlaps(x, p)))]
      .sort((a, b) => a.block - b.block || a.start - b.start)
      .filter((p) => !taken.some((t) => overlaps(t, p)))
      .filter((p) => !this.#o.redactor().isKept(texts[p.block] ?? '', p, input.thread));
    if (places.length === 0) return undefined;
    this.#read.held += 1;
    return heldBack(places);
  }

  /**
   * What the reader says of a message that is stored meanwhile: the text as it stands there once what was held back is
   * in it again, the parts to take, and the items that are no secret after all.
   */
  #lateOf(
    m: {
      blocks: readonly MessageBlock[];
      texts: readonly string[];
      byCode: readonly (readonly Found[])[];
      groups: readonly Gathered[];
      sealed: readonly Sealed[];
      gone: readonly Place[];
    },
    read: Read | null,
  ): ReturnType<Pending['of']> {
    const drop = (read?.drop ?? []).flatMap((list, block) => list.map((f) => ({ ...f, block })));
    const isNone = (g: Gathered): boolean =>
      drop.length > 0 && g.fields.every((f) => drop.some((d) => overlaps(d, f)));
    const names = m.texts.map((text, i) => (read?.more[i] ?? []).map((f) => endOfWords(text, f)));
    // "Live", and the reader knows the whole of it, "live and let die": the thing is made anew with the longer one.
    const isPart = (f: Place): boolean =>
      names[f.block]?.some(
        (x) => x.start <= f.start && f.end <= x.end && x.end - x.start > f.end - f.start,
      ) ?? false;
    const isAnew = (g: Gathered): boolean => g.fields.some((f) => f.secret && isPart(f));
    const goes = (g: Gathered): boolean => isNone(g) || isAnew(g);
    const none = m.groups.flatMap((g, i) => (goes(g) ? (m.sealed[i]?.item ?? []) : []));
    const stay = m.groups.flatMap((g, i) => {
      const sealed = m.sealed[i];
      return goes(g) || sealed === undefined ? [] : [{ g, sealed }];
    });
    const [groups, sealed] = [stay.map((x) => x.g), stay.map((x) => x.sealed)];
    const taken = [...groups.flatMap((g) => g.places), ...m.gone];
    const anew = m.groups.filter((g) => !isNone(g) && isAnew(g)).flatMap((g) => g.fields);
    const more = names.map((list, block) =>
      withReader(
        m.texts[block] ?? '',
        (m.byCode[block] ?? []).filter((f) => anew.some((x) => x.block === block && x.start === f.start)),
        list,
      ),
    );
    // Each part goes along as a range, as those move with the stand-ins that are put before them.
    const carrying = m.blocks.map((b, block): MessageBlock => {
      if (b.type !== 'text') return b;
      const open = (more[block] ?? []).filter((f) => !taken.some((p) => overlaps(p, { ...f, block })));
      const parts = open.map((find) => ({ start: find.start, end: find.end, kind: 'quoted' as const, find }));
      return { ...b, ranges: [...(b.ranges ?? []), ...parts] };
    });
    const { blocks } = this.#sealing.rewrite(carrying, m.texts, groups, sealed, m.gone);
    const texts = blocks.map((b) => (b.type === 'text' ? b.text : ''));
    if (read === null) return { texts, none, read };
    const moved = blocks.map((b) =>
      ((b.type === 'text' ? b.ranges : undefined) ?? []).flatMap((r) => {
        const { find } = r as { find?: Found };
        return find === undefined ? [] : [{ ...find, start: r.start, end: r.end }];
      }),
    );
    return { texts, none, read: { more: moved, drop: texts.map(() => []) } };
  }

  undo(taken: Pick<Taken, 'items'> | undefined): Promise<void> {
    return this.#sealing.undo(taken);
  }
  putBack(op: string, take: Take): Promise<string[]> {
    return this.#sealing.putBack(op, take);
  }
  countForgotten(): void {
    this.#sealing.countForgotten();
  }

  #withNet(
    thread: string,
    text: string,
    own: readonly Found[],
    codes: readonly { start: number; end: number }[],
  ): Found[] {
    const out = [...own];
    const left = (): Found[] =>
      leftIn(text, [...out, ...codes]).filter((f) => !this.#o.redactor().isKept(text, f, thread));
    for (let more = left(); more.length > 0; more = left())
      out.push(...more.map((f): Found => ({ ...f, kind: 'note', field: 'text' })));
    return out;
  }
}

const heldIn = (back: Gathered, texts: readonly string[], space: string): Pick<Taken, 'holds'> => ({
  holds: { space, words: back.places.map((p) => texts[p.block]?.slice(p.start, p.end) ?? '') },
});
const meets = (a: { start: number; end: number }, b: { start: number; end: number } | undefined): boolean =>
  b !== undefined && a.start < b.end && b.start < a.end;
/** What was found where the owner typed under the lock, if one find is the whole of it; else all of it is a note. */
function withHidden(found: readonly Found[], hidden: { start: number; end: number }): Found[] {
  const its = found.filter((f) => meets(f, hidden));
  if (its.length === 1 && its[0] !== undefined && its[0].start <= hidden.start && its[0].end >= hidden.end)
    return [...found];
  const note: Found = { ...hidden, kind: 'note', field: 'text', by: 'owner' };
  return [...found.filter((f) => !its.includes(f)), note].sort((a, b) => a.start - b.start);
}
const overlaps = (a: Place, b: Place): boolean => a.block === b.block && a.start < b.end && b.start < a.end;

/** As long as the name of a file in a message may be. */
const LONGEST_NAME = 255;
const isRenamed = (now: MessageBlock, before: MessageBlock | undefined): boolean =>
  now.type === 'attachment' && before?.type === 'attachment' && now.name !== before.name;

/** What reads like a stand-in or a placeholder, in words that somebody wrote: `[vault: Netflix]`, `[removed: 4471]`. */
const LIKE_STAND_IN = /\[(\s*(?:vault|removed)\s*:[^\][]*)\]/giu;
/** The innermost first, until none is left: one can stand in another. A placeholder of ours holds no word of theirs. */
function withoutStandIns(text: string, own?: ReadonlySet<string>): string {
  for (let now = text; ;) {
    const next = now.replace(LIKE_STAND_IN, (m: string, words: string) =>
      own?.has(m) === true || PLACEHOLDER.test(m) ? m : `(${words})`,
    );
    if (next === now) return now;
    now = next;
  }
}
const PLACEHOLDER = new RegExp(`^${PLACEHOLDERS.source}$`);
/** Only the daemon says where the vault stands in a text, and no file is named by a value. */
function plain(b: MessageBlock, own?: ReadonlySet<string>): MessageBlock {
  if (b.type === 'attachment') return { ...b, name: fileNameInShort(b.name, LONGEST_NAME) };
  if (b.type !== 'text') return b;
  // Other brackets, as long as before: what points into the text stays right, and the words inside are read.
  const text = withoutStandIns(b.text, own);
  if (b.ranges === undefined) return { ...b, text };
  const ranges = b.ranges.filter((r) => r.kind === 'pasted' || r.kind === 'quoted');
  return { ...b, text, ranges: ranges.map(({ start, end, kind }) => ({ start, end, kind })) };
}
