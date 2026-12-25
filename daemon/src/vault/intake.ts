import type { MessageBlock } from '@xinu/proto';
import type { Helper } from '../helper/client.ts';
import type { Logger } from '../log.ts';
import type { Clock, Redactor } from '../ports.ts';
import { PLACEHOLDERS } from '../redact/patterns.ts';
import type { Swap } from '../redact/withheld.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import { type Earlier, earlier, saidBefore } from './earlier.ts';
import { readingOf } from './file-text.ts';
import { isCorrection } from './followup.ts';
import { endOfWords } from './doubt.ts';
import {
  type Elsewhere,
  type Other,
  elsewhere,
  keysOf,
  openIn,
  rewritten,
  swapsOf,
  wordsOf,
} from './elsewhere.ts';
import { type Gathered, type Place, gather, heldBack, moreAfter } from './gather.ts';
import { type SealedItem, type Source, type Take, sourceId } from './items.ts';
import { Late, type Pending } from './late.ts';
import { isAnotherAnswer } from './question.ts';
import type { Turn } from './reader/ask.ts';
import type { VaultReader } from './reader/child.ts';
import { type Look, type LookInput, type Read, SecondLook } from './reader/look.ts';
import { type Found, leftIn, recognise, signInCodes, withReader } from './recognise.ts';
import { type Sealed, Sealing } from './sealing.ts';
import { fileNameInShort } from './short.ts';

/*
 * The way of the owner's words in (rule 21). Nothing here keeps a value: it lives as long as the call that seals it, or
 * as long as a reader that is late, and what comes out of here names it only by its item.
 */

export interface Taken {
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
  values: Swap[];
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
}
/** Nothing was taken, so nothing stands elsewhere. */
const NOWHERE: Pick<Taken, 'values' | 'others' | 'isStill'> = {
  ...{ values: [], others: [] },
  isStill: () => true,
};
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
  /** Called with the values that are found, before they are sealed. */
  found?(values: { words: string; title: string }[]): Promise<void>;
}
export interface IntakeOptions {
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

/** "No sorry, 9043": the next version of exactly the item that the message before it gave, and never one more. */
function corrected(groups: Gathered[], texts: readonly string[], last: Earlier | undefined): Gathered[] {
  if (last?.item === undefined || !texts.some(isCorrection)) return groups;
  const [first, ...more] = withoutWrong(groups, texts);
  if (first === undefined) return groups;
  if (first.kind !== last.kind || !mayBeNamed(first.title, last.title)) return groups;
  return [{ ...first, corrects: last.item }, ...more];
}

/** "9043, not 9034", "not 9034, 9043": the value that was wrong is taken out with the right one and makes no item. */
function withoutWrong(groups: Gathered[], texts: readonly string[]): Gathered[] {
  const [one, two, ...more] = groups;
  const [here, there] = [one?.places.at(-1), two?.places[0]];
  if (one === undefined || two === undefined || here === undefined || there === undefined) return groups;
  if (one.kind !== two.kind || here.block !== there.block || two.fields.length > 1) return groups;
  const text = texts[here.block] ?? '';
  const [lead, between] = [text.slice(0, one.places[0]?.start), text.slice(here.end, there.start)];
  const isFirstWrong = ENDS_IN_NOT.test(lead) || IS_WRONG.test(between);
  if (!isFirstWrong && !ENDS_IN_NOT.test(between)) return groups;
  const [right, wrong] = isFirstWrong ? [two, one] : [one, two];
  const places = [...right.places, ...wrong.places].sort((a, b) => a.block - b.block || a.start - b.start);
  return [{ ...right, places }, ...more];
}
const ENDS_IN_NOT =
  /(?<!\p{L})(?:not|instead of|rather than|nicht|statt|anstatt|kein|no|en vez de|pas|au lieu de|non|invece di|não|niet)\W*$/iu;
const IS_WRONG =
  /^\W*(?:(?:is|was|were|ist|war|es|era|est|était|è) )?(?:wrong|not right|a typo|falsch|equivocad\p{L}|faux|sbagliat\p{L})(?!\p{L})/iu;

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

/** "Alarm code" can be the "Shed alarm code" of a minute ago, and is not the "Garage code". */
function mayBeNamed(a: string, b: string): boolean {
  const [short, long] = [a, b].map((x) => x.toLowerCase().split(/\s+/)).sort((x, y) => x.length - y.length);
  return a === '' || b === '' || (short ?? []).every((w) => long?.includes(w) === true);
}

export class Intake {
  readonly #o: IntakeOptions;
  readonly #count = { missed: 0, codes: 0 };
  /** Of the reader (rule 33): messages it read in time, late and never, parts it added and messages held back. */
  readonly #read = { read: 0, late: 0, unread: 0, added: 0, held: 0 };
  readonly #second: SecondLook;
  readonly #sealing: Sealing;
  /** What is found once a message is stored. */
  readonly late: Late;

  constructor(o: IntakeOptions) {
    this.#o = o;
    this.#second = new SecondLook({ clock: o.clock, log: o.log, reader: () => o.reader?.() ?? null });
    this.#sealing = new Sealing(o);
    this.late = new Late({ ...o, second: this.#second, sealing: this.#sealing, count: this.#read });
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
    const blocks = input.blocks.map((b) => plain(b, file?.stands));
    const renamed = blocks.some((b, i) => isRenamed(b, input.blocks[i]));
    const texts = blocks.map((b) => (b.type === 'text' ? b.text : ''));
    const codes = texts.map((text) => (file === undefined ? signInCodes(text) : []));
    const read = this.#o.recognise ?? recognise;
    const alone = texts.map((text) => (file === undefined ? read : readingOf(file.path, file.inForce))(text));
    // A message that gives something by itself is read with the one before it only when it puts that one right.
    const gives = alone.some((f) => f.length > 0);
    const said = file === undefined ? this.#said(input) : [];
    // "Which size?", "44": only a question for a secret makes a bare answer one, whatever was said before it.
    const isAnother = !gives && isAnotherAnswer(texts.join(' '), said);
    const last =
      file === undefined && !isAnother && (!gives || texts.some(isCorrection))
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
      file !== undefined || isWhole || isAnother
        ? null
        : (how.look ?? (await this.#look(input, { texts, found: byCode, closed: codes, said }, before)));
    const [more, drop] = look?.how === 'read' ? [look.more, look.drop] : [[], []];
    const found = texts.map((text, i) => {
      const own = withReader(
        // What the reader read may be of an earlier try, so a find is told by its place.
        (byCode[i] ?? []).filter((f) => !drop[i]?.some((d) => d.start === f.start && d.end === f.end)),
        (more[i] ?? []).filter((f) => isOpen(text, f)).map((f) => endOfWords(text, f)),
      );
      return net ? this.#withNet(input.thread, text, own, codes[i] ?? []) : own;
    });
    if (net && file === undefined) this.#count.missed += 1;
    // "I meant 9043" says no name: it is of the thing that the message before it named.
    let groups = gather(texts, found).map((g) =>
      (g.title === '' || before?.gave === true) && g.kind === before?.kind
        ? { ...g, title: before.title }
        : g,
    );
    groups = corrected(groups, texts, last);
    if (found.flat().some((f) => f.isPart === true)) groups = goingOn(groups, last);
    if (groups.length === 0 && how.whole === true) groups = whole(texts, codes);
    const back =
      look === null || look.how === 'read' ? undefined : this.#heldBack(input, texts, look, groups);
    if (back !== undefined) groups = [...groups, back];
    const removed = codes.flatMap((list, block) => list.map((c) => ({ ...c, block })));
    const gone = removed.filter((c) => !groups.some((g) => g.places.some((p) => overlaps(p, c))));
    this.#count.codes += gone.length;
    const again = look === null ? {} : { look };
    if (groups.length === 0 && gone.length === 0 && look?.how !== 'late')
      return { blocks, items: [], codes: 0, renamed, net, stamp: '', ...NOWHERE, ...again };
    // What stands in a file is nowhere compared with what the owner has said.
    const open = file === undefined ? openIn(groups, texts) : [];
    const find = (r: Pick<SqlDriver, 'prepare'>): Elsewhere[] =>
      elsewhere(
        r,
        { threadId: input.thread, space: input.space, source: input.source ?? null },
        { open, groups },
        (text, at, thread) => redactor().isKept(text, at, thread),
      );
    if (open.length > 0)
      await input.found?.(open.map((v) => ({ words: v.words, title: groups[v.group]?.title ?? '' })));
    const others = this.#o.store().readTx(find);
    const { sealed, stamp } = await this.#sealing.seal(input, blocks, texts, groups, {
      ...{ isFile: file !== undefined, elsewhere: wordsOf(others, groups) },
      apart: [...(input.source === undefined ? [] : [input.source]), ...others.map((o) => o.source)].map(
        sourceId,
      ),
    });
    const written = this.#sealing.rewrite(blocks, texts, groups, sealed, gone, file?.stands);
    const taken = {
      ...{ ...written, codes: gone.length, renamed, net, stamp, ...again },
      values: swapsOf(open, sealed, written),
      others: rewritten(this.#sealing, others, groups, sealed),
      isStill: (r: Pick<SqlDriver, 'prepare'>) => keysOf(find(r)) === keysOf(others),
    };
    if (look?.how !== 'late') return taken;
    const m = { blocks, texts, byCode, groups: groups.filter((g) => g !== back), sealed, gone };
    return { ...taken, late: { answer: look.answer, of: (read) => this.#lateOf(m, read) } };
  }

  /** What was said just before: in the thread, or on the card that is answered. */
  #said({ asked, thread }: TakeInput): Turn[] {
    const now = this.#o.clock.now();
    return asked === undefined
      ? this.#o.store().readTx((r) => saidBefore(r, thread, { now }))
      : [{ isBot: true, text: asked }];
  }

  async #look(
    input: TakeInput,
    m: Pick<LookInput, 'texts' | 'found' | 'closed' | 'said'>,
    open: Earlier | undefined,
  ): Promise<Look | null> {
    const look = await this.#second.look({
      ...m,
      ...(open === undefined ? {} : { open }),
      isAnswer: input.asked !== undefined,
    });
    if (look !== null) this.#read[look.how] += 1;
    if (look?.how === 'read') this.#read.added += look.more.flat().length;
    return look;
  }

  /** What could be a value and nobody has read: one note, which one tap puts back. */
  #heldBack(
    input: TakeInput,
    texts: readonly string[],
    look: Exclude<Look, { how: 'read' }>,
    groups: readonly Gathered[],
  ): Gathered | undefined {
    const taken = groups.flatMap((g) => g.places);
    const places = look.hold
      .flatMap((list, block) => list.map((p) => ({ ...p, block })))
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
    const none = m.groups.flatMap((g, i) => (isNone(g) ? (m.sealed[i]?.item ?? []) : []));
    const stay = m.groups.flatMap((g, i) => {
      const sealed = m.sealed[i];
      return isNone(g) || sealed === undefined ? [] : [{ g, sealed }];
    });
    const [groups, sealed] = [stay.map((x) => x.g), stay.map((x) => x.sealed)];
    const taken = [...groups.flatMap((g) => g.places), ...m.gone];
    const more = read?.more ?? [];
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
  forget(item: string): Promise<void> {
    return this.#sealing.forget(item);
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

/** "Save this" of a message in which nothing was found: all of its words are one note. */
function whole(
  texts: readonly string[],
  codes: readonly (readonly { start: number; end: number }[])[],
): Gathered[] {
  const places = texts.flatMap((text, block) => {
    const out: Place[] = [];
    let at = 0;
    // The code of a sign-in is not kept, also not in a note.
    for (const c of [...(codes[block] ?? []), { start: text.length, end: text.length }]) {
      if (text.slice(at, c.start).trim() !== '') out.push({ block, start: at, end: c.start });
      at = c.end;
    }
    return out;
  });
  if (places.length === 0) return [];
  const fields = places.map((p) => ({ ...p, name: 'text', secret: true }));
  return [{ kind: 'note', by: 'owner', fields, places, title: '' }];
}
