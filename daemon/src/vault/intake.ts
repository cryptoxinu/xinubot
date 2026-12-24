import type {
  MessageBlock,
  VaultField,
  VaultHint,
  VaultKnown,
  VaultPutBackResult,
  VaultSealItem,
  VaultSealed,
} from '@xinu/proto';
import { defineFaultPoints, faultAt } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import { sitesIn } from '../policy/named-sites.ts';
import type { Clock, Redactor } from '../ports.ts';
import { put } from '../redact/edits.ts';
import { PLACEHOLDERS, placeholder } from '../redact/patterns.ts';
import type { Swap } from '../redact/withheld.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import { type TextRange, standIn } from './chip.ts';
import { type Earlier, earlier, saidBefore } from './earlier.ts';
import { readingOf } from './file-text.ts';
import { isCorrection } from './followup.ts';
import { type Gathered, type Place, brandOf, gather, valueOf } from './gather.ts';
import { type Outline, type SealedItem, type Take, knownFor, shownAs, tooLate } from './items.ts';
import { KINDS } from './kinds.ts';
import type { VaultReader } from './reader/child.ts';
import { quoted } from './reader/marks.ts';
import { type Added, type Look, type LookInput, SecondLook } from './reader/look.ts';
import { type Found, leftIn, recognise, signInCodes, withReader } from './recognise.ts';
import { fileNameInShort } from './short.ts';
import { atMost, isAddress, isStrong } from './text.ts';

/*
 * The one module of the daemon that holds a value on its way in (rule 21). It keeps none: a value lives as long as the
 * call that seals it, and what comes out of here names it only by its item.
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
  /** What the vault held of these kinds when the values were sealed. Null: it was not asked. */
  stamp: string | null;
  /** What the reader said, for another try with the same words. */
  look?: Look;
  /**
   * The reader is not done. Until it is, the item `held` stands where a value may be. `settle` waits for the end and
   * seals what it brought; call it once the message is stored, and again when the vault changed at the same moment.
   */
  late?: { held: string | null; settle: () => Promise<Settled | null> };
}
/** What becomes of a message once the reader has read it after all. */
export interface Settled {
  /** The message with every value in its item, and the words that were held back for nothing. */
  taken: Pick<Taken, 'blocks' | 'items' | 'stamp'>;
  /** Words that a model has not seen stand in it again. */
  isMore: boolean;
  /** What went on in plain words until now, and the item that has it from here on. */
  open: Swap[];
}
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

const MAX_FIELD_BYTES = 65_536;
/** One call to the helper: so many things, and so much text, that it stays well below the longest line. */
const MOST_ITEMS = 50;
const MOST_CHARS = 1024 * 1024;
const MOST_PLACES = 1000;
const SLOW_MS = 200;
/** How far back the thread is looked through for the site it is about. */
const MESSAGES_BACK = 20;
const CODE = placeholder('one_time_code');
/** The name of what waits for the reader, or was never read. */
const HELD_BACK = 'Held back';

FAULT: defineFaultPoints('intake', ['intake.before_seal', 'intake.after_seal']);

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

/** "Alarm code" can be the "Shed alarm code" of a minute ago, and is not the "Garage code". */
function mayBeNamed(a: string, b: string): boolean {
  const [short, long] = [a, b].map((x) => x.toLowerCase().split(/\s+/)).sort((x, y) => x.length - y.length);
  return a === '' || b === '' || (short ?? []).every((w) => long?.includes(w) === true);
}

export class Intake {
  readonly #o: IntakeOptions;
  readonly #count = { sealed: 0, failed: 0, missed: 0, codes: 0, putBack: 0, forgotten: 0 };
  /** Of the reader (rule 33): messages it read in time, late and never, parts it added and messages held back. */
  readonly #read = { read: 0, late: 0, unread: 0, added: 0, held: 0 };
  readonly #second: SecondLook;

  constructor(o: IntakeOptions) {
    this.#o = o;
    this.#second = new SecondLook({ clock: o.clock, log: o.log, reader: () => o.reader?.() ?? null });
  }

  /** What was done since the start, for health (rule 24). */
  get counts(): Readonly<Record<'sealed' | 'failed' | 'missed' | 'codes' | 'putBack' | 'forgotten', number>> {
    return this.#count;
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
    const last =
      file === undefined && (!gives || texts.some(isCorrection))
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
      file !== undefined || isWhole
        ? null
        : (how.look ?? (await this.#look(input, { texts, found: byCode, codes }, before)));
    const more = look?.how === 'read' ? look.more : [];
    const found = texts.map((text, i) => {
      const own = withReader(
        byCode[i] ?? [],
        (more[i] ?? []).filter((f) => isOpen(text, f)),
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
    if (groups.length === 0 && how.whole === true) groups = whole(texts, codes);
    const back =
      look === null || look.how === 'read' ? undefined : this.#heldBack(input, texts, look, groups);
    if (back !== undefined) groups = [...groups, back];
    const removed = codes.flatMap((list, block) => list.map((c) => ({ ...c, block })));
    const gone = removed.filter((c) => !groups.some((g) => g.places.some((p) => overlaps(p, c))));
    this.#count.codes += gone.length;
    const again = look === null ? {} : { look };
    if (groups.length === 0 && gone.length === 0 && look?.how !== 'late')
      return { blocks, items: [], codes: 0, renamed, net, stamp: '', ...again };
    const { sealed, stamp } = await this.#seal(input, blocks, texts, groups, file);
    const written = this.#rewrite(blocks, texts, groups, sealed, gone, file);
    const taken = { ...written, codes: gone.length, renamed, net, stamp, ...again };
    if (look?.how !== 'late') return taken;
    const held = back === undefined ? null : (sealed.at(-1)?.item ?? null);
    const settle = (): Promise<Settled | null> =>
      this.#settle({ input, blocks, texts, groups, sealed, gone, back }, look.answer);
    return { ...taken, late: { held, settle } };
  }

  async #look(
    input: TakeInput,
    m: Pick<LookInput, 'texts' | 'found' | 'codes'>,
    open: Earlier | undefined,
  ): Promise<Look | null> {
    const said =
      input.asked ?? this.#o.store().readTx((r) => saidBefore(r, input.thread, this.#o.clock.now()));
    const look = await this.#second.look({
      ...m,
      ...(open === undefined ? {} : { open }),
      ...(said === undefined ? {} : { said }),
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
    const fields = places.map((p) => ({ ...p, name: 'text', secret: true }));
    return { kind: 'note', by: 'reader', fields, places, title: HELD_BACK };
  }

  /** Makes of the late answer what it had been in time. Null: there is none, and what is held back stays in the vault. */
  async #settle(
    m: {
      input: TakeInput;
      blocks: readonly MessageBlock[];
      texts: readonly string[];
      groups: readonly Gathered[];
      sealed: readonly Omit<SealedItem, 'at'>[];
      gone: readonly Place[];
      back: Gathered | undefined;
    },
    answer: Promise<Added>,
  ): Promise<Settled | null> {
    const added = await answer;
    if (added === null) return null;
    const { input, texts, back } = m;
    const isBack = (g: Gathered): boolean => g === back;
    const first = m.groups.filter((g) => !isBack(g));
    const before = m.sealed.filter((_, i) => !isBack(m.groups[i] as Gathered));
    const taken = [...first.flatMap((g) => g.places), ...m.gone];
    const more = added.map((list, block) =>
      list
        .filter((f) => !taken.some((p) => overlaps(p, { ...f, block })))
        .filter((f) => !this.#o.redactor().isKept(texts[block] ?? '', f, input.thread)),
    );
    this.#read.added += more.flat().length;
    const own = gather(texts, more).filter((g) => !g.places.some((p) => taken.some((x) => overlaps(p, x))));
    const { sealed, stamp } = await this.#seal(input, m.blocks, texts, own);
    const written = this.#rewrite(m.blocks, texts, [...first, ...own], [...before, ...sealed], m.gone);
    const was = back?.places ?? [];
    const now = own.flatMap((g) => g.places);
    const covers = (list: readonly Place[], p: Place): boolean =>
      list.some((x) => x.block === p.block && x.start <= p.start && p.end <= x.end);
    return {
      taken: { blocks: written.blocks, items: written.items.slice(before.length), stamp },
      isMore: was.some((p) => !covers(now, p)),
      open: openIn(texts, own, written, sealed, (f) => !covers(was, f)),
    };
  }

  /**
   * What the model that answers names in a stored message, word for word (R-312, step 5). Null: the words do not stand
   * there, or the owner said that they are no secret.
   */
  async caught(input: TakeInput, quote: string): Promise<Settled | null> {
    const { blocks, thread } = input;
    const texts = blocks.map((b) => (b.type === 'text' ? b.text : ''));
    const found = blocks.map((b, i) => {
      const text = texts[i] ?? '';
      const stands = b.type === 'text' ? (b.ranges ?? []).filter((r) => r.kind === 'vault') : [];
      return quoted(text, quote, stands).filter((f) => !this.#o.redactor().isKept(text, f, thread));
    });
    const groups = gather(texts, found);
    if (groups.length === 0) return null;
    const { sealed, stamp } = await this.#seal(input, blocks, texts, groups);
    const written = this.#rewrite(blocks, texts, groups, sealed, []);
    const open = openIn(texts, groups, written, sealed, () => true);
    return { taken: { ...written, stamp }, isMore: false, open };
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

  /** Hands the values to the helper and forgets them. Without its answer nothing goes on (rule 10). */
  async #seal(
    input: TakeInput,
    blocks: readonly MessageBlock[],
    texts: readonly string[],
    groups: readonly Gathered[],
    file?: FileHow,
  ): Promise<{ sealed: Omit<SealedItem, 'at'>[]; stamp: string | null }> {
    if (groups.length === 0) return { sealed: [], stamp: '' };
    const newId = idMaker(this.#o.clock);
    const { outlines, known, stamp } = this.#o.store().readTx((r) => {
      const sites = { here: sitesHere(blocks, groups), before: lastSite(r, input.thread) };
      const outlines = groups.map((g) => outlineOf(g, texts, sites));
      if (file !== undefined) return { outlines, known: [], stamp: null };
      return { outlines, ...knownFor(r, input.space, outlines) };
    });
    const parts = groups.map((g, i): VaultSealItem => sealItem(g, texts, newId('itm'), known[i] ?? []));
    FAULT: await faultAt('intake.before_seal');
    const answers = await this.#ask(input, parts);
    FAULT: await faultAt('intake.after_seal');
    const sealed = answers.map((a, i): Omit<SealedItem, 'at'> => {
      const [g, o] = [groups[i], outlines[i]];
      if (g === undefined || o === undefined) throw unavailable();
      return {
        ...o,
        ...{ item: a.item, version: a.version, how: a.how, by: g.by, said: a.said },
        hint: { ...o.hint, ...(a.ending === undefined ? {} : { ending: a.ending }) },
        fields: parts[i]?.fields.map(({ name, secret }) => ({ name, secret })) ?? [],
        ...(g.person === undefined ? {} : { person: g.person }),
        ...(a.envelope === undefined ? {} : { envelope: a.envelope }),
        ...(a.hostWrap === undefined ? {} : { hostWrap: a.hostWrap }),
      };
    });
    return { sealed, stamp };
  }

  async #ask(input: TakeInput, parts: readonly VaultSealItem[]): Promise<VaultSealed[]> {
    const { clock, log } = this.#o;
    const helper = this.#o.helper();
    const from = clock.elapsed();
    const sealed: VaultSealed[] = [];
    try {
      if (helper === null) throw unavailable();
      for (const items of inCalls(parts)) {
        const answer = await helper.call('vault.seal', { op: input.op, space: input.space, items });
        sealed.push(...answer.items);
        if (answer.items.length !== items.length) throw unavailable();
      }
      if (new Set(sealed.map((s) => s.item)).size !== sealed.length) throw unavailable();
    } catch (e) {
      this.#count.failed += 1;
      log().error('vault.seal_failed', e);
      await this.#drop(sealed);
      if (e instanceof XinuError && e.code === 'invalid_argument') throw e;
      throw unavailable();
    }
    this.#count.sealed += sealed.length;
    const ms = Math.round(clock.elapsed() - from);
    if (ms > SLOW_MS) log().info('vault.seal_slow', { ms });
    return sealed;
  }

  /** The message as it is stored: each value and what joins it is one stand-in. */
  #rewrite(
    blocks: readonly MessageBlock[],
    texts: readonly string[],
    groups: readonly Gathered[],
    sealed: readonly Omit<SealedItem, 'at'>[],
    gone: readonly Place[],
    file?: FileHow,
  ): { blocks: MessageBlock[]; items: SealedItem[] } {
    const names = this.#o.store().readTx((r) =>
      sealed.map((s) => {
        const { title, hint } = shownAs(r, s as SealedItem);
        return standIn(s.kind, title, hint);
      }),
    );
    if (file !== undefined) names.splice(0, names.length, ...onlyOnce(names, file.stands));
    const at = new Map<string, SealedItem['at']>();
    const out = blocks.map((b, block): MessageBlock => {
      if (b.type !== 'text') return b;
      const puts = [
        ...groups.flatMap((g, i) =>
          g.places
            .filter((p) => p.block === block)
            .map(({ start, end }) => ({ start, end, text: names[i] ?? '', item: sealed[i]?.item })),
        ),
        ...gone
          .filter((p) => p.block === block)
          .map(({ start, end }) => ({ start, end, text: CODE, item: undefined })),
      ].sort((a, b) => a.start - b.start);
      if (puts.length === 0) return b;
      const done = put(texts[block] ?? '', puts, b.ranges ?? []);
      const ranges = done.places.flatMap((p, i): TextRange[] => {
        const item = puts[i]?.item;
        if (item === undefined) return [];
        const range: TextRange = { ...p, kind: 'vault', item };
        if (!at.has(item)) at.set(item, { blockIndex: block, range });
        return [range];
      });
      const all = [...done.ranges, ...ranges].sort((x, y) => x.start - y.start);
      return { ...b, text: done.text, ...(all.length === 0 ? {} : { ranges: all }) };
    });
    const items = sealed.map((s): SealedItem => {
      const first = at.get(s.item);
      if (first === undefined) throw unavailable();
      return { ...s, at: first };
    });
    return { blocks: out, items };
  }

  /** The transaction did not commit: what the helper holds for "Put back" goes. */
  undo(taken: Pick<Taken, 'items'> | undefined): Promise<void> {
    return this.#drop(taken?.items ?? []);
  }

  /** Only of new items: an item that was there keeps what an earlier message may still put back. */
  async #drop(items: readonly { item: string; how: string }[]): Promise<void> {
    for (const { item, how } of items) if (how === 'new') await this.#forget(item);
  }

  /** The owner's own words, once more, for the message they came from. */
  async putBack(op: string, take: Take): Promise<string[]> {
    const helper = this.#o.helper();
    const { envelope, said } = take;
    const ask = async (): Promise<VaultPutBackResult> => {
      if (helper === null) throw unavailable();
      return helper.call('vault.put_back', { op, envelope, said });
    };
    const answer = await ask().catch((e: unknown) => {
      if (e instanceof XinuError && e.code === 'needs_device') throw tooLate(take.isInFile);
      this.#o.log().error('vault.put_back_failed', e);
      throw new XinuError(
        'vault_unavailable',
        'The vault on your Mac does not answer. Check that the Mac is on, then tap again.',
      );
    });
    this.#count.putBack += 1;
    return answer.said;
  }

  /** The item is gone. The helper holds nothing of it for longer than 10 minutes, so a failure is only logged. */
  async forget(item: string): Promise<void> {
    this.#count.forgotten += 1;
    await this.#forget(item);
  }
  async #forget(item: string): Promise<void> {
    try {
      await this.#o.helper()?.call('vault.forget', { item });
    } catch (e) {
      this.#o.log().error('vault.forget_failed', e, { item });
    }
  }
}

/** The words of these things, each with what takes its place. */
const openIn = (
  texts: readonly string[],
  groups: readonly Gathered[],
  { blocks }: { blocks: readonly MessageBlock[] },
  sealed: readonly { item: string }[],
  isOpen: (f: Place) => boolean,
): Swap[] =>
  groups.flatMap((g, i) => {
    const item = sealed[i]?.item ?? '';
    const standIn = blocks
      .flatMap((b) =>
        b.type === 'text'
          ? (b.ranges ?? []).filter((r) => r.item === item).map((r) => b.text.slice(r.start, r.end))
          : [],
      )
      .at(0);
    return g.fields
      .filter((f) => f.secret && isOpen(f))
      .map((f) => ({
        words: texts[f.block]?.slice(f.start, f.end) ?? '',
        standIn: standIn ?? '[vault: removed]',
        item,
      }));
  });

const unavailable = (): XinuError =>
  new XinuError(
    'vault_unavailable',
    'The vault on your Mac does not answer, so this waits on your device. Check that the Mac is on.',
  );

const overlaps = (a: Place, b: Place): boolean => a.block === b.block && a.start < b.end && b.start < a.end;

/** As long as the name of a file in a message may be. */
const LONGEST_NAME = 255;
const isRenamed = (now: MessageBlock, before: MessageBlock | undefined): boolean =>
  now.type === 'attachment' && before?.type === 'attachment' && now.name !== before.name;

/** A file has no ranges, so each stand-in in it is a text of its own: `[vault: Code (2)]`. */
function onlyOnce(names: readonly string[], there: ReadonlySet<string>): string[] {
  const taken = new Set(there);
  return names.map((name) => {
    let own = name;
    for (let n = 2; taken.has(own); n++) own = `${name.slice(0, -1)} (${n})]`;
    taken.add(own);
    return own;
  });
}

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

/** The fields of a thing with their values, the one that makes it what it is first. */
function valuesOf(g: Gathered, texts: readonly string[]): VaultField[] {
  const { secret, plain: open, ending } = KINDS[g.kind];
  const names = [...new Set(g.fields.map((f) => f.name))];
  names.sort((a, b) => [...secret, ...open].indexOf(a) - [...secret, ...open].indexOf(b));
  return names.map((name) => {
    const parts = g.fields.filter((f) => f.name === name);
    const value = parts
      .map((p) => valueOf(g.kind, name, texts[p.block]?.slice(p.start, p.end) ?? ''))
      .join('\n');
    if (Buffer.byteLength(value) > MAX_FIELD_BYTES)
      throw new XinuError(
        'invalid_argument',
        'One thing in the vault can have at most 64 KB. Send it in smaller parts.',
        {
          maxBytes: MAX_FIELD_BYTES,
        },
      );
    // A name that is made like a password may be one, so it is shown to nobody.
    const isSecret = secret.includes(name) || (name === 'user' && isStrong(value) && !isAddress(value));
    return { name, secret: isSecret, value, ...(name === ending ? { ending: true } : {}) };
  });
}

const SHORTEST_WITH_ENDING = 8;
/** A site as a name: `example.com` of `https://www.example.com`. */
const siteName = (origin: string): string => (URL.parse(origin)?.host ?? '').replace(/^www\./, '');

/** What a list and a model may know of the thing, worked out here because it needs the value. */
function outlineOf(
  g: Gathered,
  texts: readonly string[],
  sites: { here: readonly string[]; before: string | undefined },
): Outline {
  const fields = valuesOf(g, texts);
  const open = fields.filter((f) => !f.secret);
  const plainFields = Object.fromEntries(open.map((f) => [f.name, atMost(f.value, 320)]));
  const number = fields.find((f) => f.name === 'number')?.value ?? '';
  const brand = g.kind === 'card' ? brandOf(number) : undefined;
  const { user } = plainFields;
  const isEnding = fields.some((f) => f.ending === true) && number.length >= SHORTEST_WITH_ENDING;
  const hint: VaultHint = {
    ...(user === undefined ? {} : { user }),
    ...(brand === undefined ? {} : { brand }),
    ...(isEnding ? { ending: number.slice(-4) } : {}),
  };
  const site = g.kind === 'login' || g.kind === 'membership' ? siteFor(g.title, sites) : undefined;
  return {
    ...{ kind: g.kind, hint, plain: plainFields },
    title: g.title !== '' ? g.title : site !== undefined ? siteName(site) : (brand ?? ''),
    ...(g.corrects === undefined ? {} : { corrects: g.corrects }),
    ...(site === undefined ? {} : { site, isSiteSaid: sites.here.includes(site) }),
  };
}

/** The site of this message that the name says, or its only one; else the last one of the thread, if the name allows. */
function siteFor(
  title: string,
  { here, before }: { here: readonly string[]; before: string | undefined },
): string | undefined {
  const isNamed = (site: string): boolean => isSameName(title, siteName(site));
  const found = here.find(isNamed) ?? (here.length === 1 ? here[0] : undefined);
  if (found !== undefined || before === undefined) return found;
  return title === '' || isNamed(before) ? before : undefined;
}
/** The sites in the words of a message that stay. A value can have the form of one. */
function sitesHere(blocks: readonly MessageBlock[], groups: readonly Gathered[]): string[] {
  const sites = blocks.flatMap((b, block) => {
    if (b.type !== 'text') return [];
    const blank = groups
      .flatMap((g) => g.places)
      .filter((p) => p.block === block)
      .reduce((t, p) => t.slice(0, p.start) + ' '.repeat(p.end - p.start) + t.slice(p.end), b.text);
    return [...sitesIn({ ...b, text: blank })];
  });
  return [...new Set(sites)];
}
const isSameName = (title: string, host: string): boolean =>
  host
    .split('.')
    .slice(0, -1)
    .includes(title.toLowerCase().replace(/[^a-z\d]+/g, ''));

function sealItem(g: Gathered, texts: readonly string[], item: string, known: VaultKnown[]): VaultSealItem {
  const said = g.places.map((p) => texts[p.block]?.slice(p.start, p.end) ?? '');
  if (said.length > MOST_PLACES)
    throw new XinuError('invalid_argument', 'The same value stands here too often to save. Send it once.');
  return { item, kind: g.kind, fields: valuesOf(g, texts), said, known };
}

/** The things of a long paste, in calls that each fit into a line of the channel. */
function* inCalls(parts: readonly VaultSealItem[]): Generator<VaultSealItem[]> {
  const size = (p: VaultSealItem): number => JSON.stringify(p).length;
  let call: VaultSealItem[] = [];
  let chars = 0;
  for (const p of parts) {
    const n = size(p);
    if (call.length > 0 && (call.length === MOST_ITEMS || chars + n > MOST_CHARS)) {
      yield call;
      [call, chars] = [[], 0];
    }
    call.push(p);
    chars += n;
  }
  if (call.length > 0) yield call;
}

/** The site that the owner named last in this thread. */
function lastSite(r: Pick<SqlDriver, 'prepare'>, thread: string): string | undefined {
  for (const m of r
    .prepare("SELECT blocks FROM messages WHERE thread_id = ? AND source = 'owner' ORDER BY id DESC LIMIT ?")
    .all([thread, MESSAGES_BACK])) {
    const sites = (JSON.parse(String(m['blocks'])) as MessageBlock[]).flatMap((b) => [...sitesIn(b)]);
    const last = sites.at(-1);
    if (last !== undefined) return last;
  }
  return undefined;
}
