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
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import { sentencesOf } from '../memory/pass/own-words.ts';
import { sitesIn } from '../policy/named-sites.ts';
import type { Clock, Redactor } from '../ports.ts';
import { PLACEHOLDERS, placeholder } from '../redact/patterns.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import { checkPaper } from './asks.ts';
import { type TextRange, put, standIn } from './chip.ts';
import { type Earlier, earlier } from './earlier.ts';
import { readingOf } from './file-text.ts';
import { isCorrection } from './followup.ts';
import { type Gathered, type Place, brandOf, gather, valueOf } from './gather.ts';
import { type Outline, type SealedItem, type Take, knownFor, shownAs } from './items.ts';
import { KINDS, isSecretField, type Kind } from './kinds.ts';
import type { Typed } from './left-out.ts';
import { type Found, leftIn, recognise, signInCodes } from './recognise.ts';
import { sealsFor } from './rekey.ts';
import { fileNameInShort } from './short.ts';
import { atMost, isAddress, isStrong } from './text.ts';
import { type Told, announcedIn, told } from './theirs.ts';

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
  /** Typed under the lock: this part of the first block is a value, whatever it looks like. */
  hidden?: { start: number; end: number };
}
export interface TakeInput {
  blocks: readonly MessageBlock[];
  space: string;
  thread: string;
  op: string;
}
export interface IntakeOptions {
  helper: () => Helper | null;
  store: () => Store;
  redactor: () => Redactor;
  clock: Clock;
  log: () => Logger;
  /** What a value is of when the words before it speak of a task: the item that it replaces, or its name and site. */
  itemOfTask?: (
    r: Reader,
    at: { thread: string; kind: Kind; before: string },
  ) => Pick<Gathered, 'title' | 'corrects' | 'site'> | null;
  /** What the bots and the tasks are called: "Atlas: my password is ..." is said to that bot. */
  names?: (r: Reader, thread: string) => readonly string[];
  /** Another recogniser, for a test that makes it blind. */
  recognise?: typeof recognise;
}

const MAX_FIELD_BYTES = 65_536;
/** One call to the helper: so many things, and so much text, that it stays well below the longest line. */
const MOST_ITEMS = 50;
const MOST_CHARS = 1024 * 1024;
const MOST_PLACES = 1000;
const LONGEST_TITLE = 200;
const SLOW_MS = 200;
/** How far back the thread is looked through for the site it is about. */
const MESSAGES_BACK = 20;
const CODE = placeholder('one_time_code');

FAULT: defineFaultPoints('intake', ['intake.before_seal', 'intake.after_seal']);

/** "No sorry, 9043": the next version of exactly the item that the message before it gave, and never one more. */
function corrected(
  groups: Gathered[],
  { texts, own }: { texts: readonly string[]; own: readonly string[] },
  last: Earlier | undefined,
): Gathered[] {
  // What somebody else puts right does not put right what the owner gives beside it.
  const said = groups[0]?.isTheirs === true ? texts : own;
  if (last?.item === undefined || !said.some(isCorrection)) return groups;
  const [first, ...more] = withoutWrong(groups, texts);
  if (first === undefined) return groups;
  if (first.kind !== last.kind || !mayBeNamed(first.title, last.title)) return groups;
  return [{ ...first, corrects: last.item }, ...more];
}

/**
 * "I meant 9043" says no name, and neither does a value alone after "my new password for point.me is": it is of the thing
 * that the message before it named.
 */
function named(g: Gathered, before: Earlier | undefined): Gathered {
  if (before === undefined || g.kind !== before.kind) return g;
  const title = g.title === '' || before.gave ? before.title : g.title;
  const { site } = before;
  return { ...g, title, ...(site === undefined || g.site !== undefined ? {} : { site }) };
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

  constructor(o: IntakeOptions) {
    this.#o = o;
  }

  /** What was done since the start, for health (rule 24). */
  get counts(): Readonly<Record<'sealed' | 'failed' | 'missed' | 'codes' | 'putBack' | 'forgotten', number>> {
    return this.#count;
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
    const found = texts.map((text, i) => {
      const finds = before !== undefined && i === first ? read(text, before) : (alone[i] ?? []);
      const own = finds.filter((f) => !redactor().isKept(text, f, input.thread));
      const all = net ? this.#withNet(input.thread, text, own, codes[i] ?? []) : own;
      return i === 0 && how.hidden !== undefined ? withHidden(all, how.hidden) : all;
    });
    // What was typed under the lock is kept, also when it looks like the code of a sign-in.
    if (how.hidden !== undefined) codes[0] = (codes[0] ?? []).filter((c) => !meets(c, how.hidden));
    if (net && file === undefined) this.#count.missed += 1;
    let groups = gather(texts, found);
    if (file === undefined) {
      const { own, whose } = this.#told(input.thread, blocks);
      const isAwaited = before !== undefined && !before.gave;
      groups = groups.map((g) => {
        const its = whose(g.places, { labels: [g.title], isAwaited });
        const is = named(g, before);
        if (its === null) return is;
        // What it is shown as is what its own words say; what it is offered for is what the message before it named.
        return { ...g, title: is.title, isTheirs: true, whose: its, titleSaid: g.title };
      });
      groups = this.#ofTasks(input.thread, { texts, own }, corrected(groups, { texts, own }, last));
    }
    if (groups.length === 0 && how.whole === true) groups = whole(texts, codes);
    const removed = codes.flatMap((list, block) => list.map((c) => ({ ...c, block })));
    const gone = removed.filter((c) => !groups.some((g) => g.places.some((p) => overlaps(p, c))));
    this.#count.codes += gone.length;
    if (groups.length === 0 && gone.length === 0)
      return { blocks, items: [], codes: 0, renamed, net, stamp: '' };
    const { sealed, stamp } = await this.#seal(input, blocks, texts, groups, file);
    const written = this.#rewrite(blocks, texts, groups, sealed, gone, file);
    return { ...written, codes: gone.length, renamed, net, stamp };
  }

  /** One thing from a form. It stood in no message, so nothing is rewritten and only the seal is made. */
  async takeTyped(input: Omit<TakeInput, 'blocks'>, typed: Typed): Promise<Taken> {
    const texts = typed.fields.map((f) => f.value);
    const fields = typed.fields.map((f, block) => ({
      ...{ name: f.name, secret: isSecretField(typed.kind, f.name) },
      ...{ block, start: 0, end: f.value.length },
    }));
    const places = fields.map(({ block, start, end }) => ({ block, start, end }));
    const group: Gathered = { kind: typed.kind, by: 'owner', fields, places, title: typed.title };
    // The site is read as it would be in a message, from words that hold no value.
    const words = [...texts.map(() => ''), typed.site ?? ''];
    const blocks = words.map((text): MessageBlock => ({ type: 'text', text, inputKind: 'typed' }));
    const { sealed, stamp } = await this.#seal({ ...input, blocks }, blocks, texts, [group]);
    const at = { blockIndex: 0, range: { start: 0, end: 0, kind: 'vault' as const } };
    return {
      blocks: [],
      items: sealed.map((s) => ({ ...s, at })),
      codes: 0,
      renamed: false,
      net: false,
      stamp,
    };
  }

  #told(thread: string, blocks: readonly MessageBlock[]): Told {
    const { store, clock, names } = this.#o;
    return store().readTx((r) => told(blocks, announcedIn(r, thread, clock.now()), names?.(r, thread) ?? []));
  }

  /**
   * "Change Award fares: the password is ...": it is of the site of that task, and "Change Award fares" is no name for it.
   * Only what the owner typed or spoke can say so. The same words in a mail that they paste are of whoever wrote it: they
   * only name the item that the value is offered for (R-529).
   */
  #ofTasks(
    thread: string,
    { texts, own }: { texts: readonly string[]; own: readonly string[] },
    groups: Gathered[],
  ): Gathered[] {
    const { itemOfTask, store, log } = this.#o;
    if (itemOfTask === undefined || groups.length === 0) return groups;
    const from = (block: number): number =>
      Math.min(...groups.flatMap((g) => g.places.filter((p) => p.block === block).map((p) => p.start)));
    try {
      return store().readTx((r) =>
        groups.map((g) => {
          const [first] = g.places;
          if (first === undefined || g.corrects !== undefined) return g;
          // Only what stands before every value leaves this module.
          const before = (g.isTheirs === true ? texts : own)
            .slice(0, first.block + 1)
            .map((text, block) => text.slice(0, from(block)))
            .join('\n');
          const its = (words: string): ReturnType<typeof itemOfTask> =>
            itemOfTask(r, { thread, kind: g.kind, before: words });
          if (g.isTheirs !== true) return { ...g, ...its(before) };
          const corrects = its(before)?.corrects ?? its(lastSentence(before))?.corrects;
          return corrects === undefined ? g : { ...g, corrects };
        }),
      );
    } catch (e) {
      // The value goes into the vault all the same, under the name that its own words give.
      log().error('vault.item_of_task', e);
      return groups;
    }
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
      const asSaid = { here: sitesHere(asTyped(blocks), groups), before: undefined };
      const outlines = groups.map((g): Outline => {
        const o = outlineOf(g, texts, sites);
        if (g.isTheirs !== true) return o;
        const theirSite = outlineOf(g, texts, asSaid).site;
        const titleSaid = g.titleSaid || (theirSite === undefined ? '' : siteName(theirSite));
        return { ...o, titleSaid, ...(theirSite === undefined ? {} : { theirSite }) };
      });
      if (file !== undefined) return { outlines, known: [], stamp: null };
      return knownFor(r, input.space, outlines);
    });
    const parts = groups.map((g, i): VaultSealItem =>
      sealItem(g, texts, { item: newId('itm'), title: outlines[i]?.title ?? '', known: known[i] ?? [] }),
    );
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
      await checkPaper(this.#o.store(), helper, clock);
      for (const items of inCalls(parts)) {
        const ownerPub = this.#o.store().readTx(sealsFor);
        const answer = await helper.call('vault.seal', {
          ...{ op: input.op, space: input.space, items },
          ...(ownerPub === undefined ? {} : { ownerPub }),
        });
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
  undo(taken: Taken | undefined): Promise<void> {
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
      if (e instanceof XinuError && e.code === 'needs_device') throw new XinuError('needs_device', take.late);
      this.#o.log().error('vault.put_back_failed', e);
      throw new XinuError(
        'vault_unavailable',
        'The vault on your Mac does not answer. Check that the Mac is on, then tap again.',
      );
    });
    this.#count.putBack += 1;
    return answer.said;
  }

  countForgotten(): void {
    this.#count.forgotten += 1;
  }
  /** Of a value that was never written. The helper holds nothing of it for longer than 10 minutes. */
  async #forget(item: string): Promise<void> {
    try {
      await this.#o.helper()?.call('vault.forget', { item });
    } catch (e) {
      this.#o.log().error('vault.forget_failed', e, { item });
    }
  }
}

const unavailable = (): XinuError =>
  new XinuError(
    'vault_unavailable',
    'The vault on your Mac does not answer, so this waits on your device. Check that the Mac is on.',
  );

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
  const site =
    g.kind === 'login' || g.kind === 'membership' ? (g.site ?? siteFor(g.title, sites)) : undefined;
  return {
    ...{ kind: g.kind, hint, plain: plainFields },
    title: g.title !== '' ? g.title : site !== undefined ? siteName(site) : (brand ?? ''),
    ...(g.corrects === undefined ? {} : { corrects: g.corrects }),
    ...(g.isTheirs === true ? { isTheirs: true } : {}),
    ...(g.whose === undefined ? {} : { whose: g.whose }),
    ...(site === undefined ? {} : { site, isSiteSaid: site === g.site || sites.here.includes(site) }),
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
/** What a text ends with, without the sign of a quoted line: a mail names a task in the middle of its words. */
const lastSentence = (text: string): string =>
  (sentencesOf(text.replace(/^[ \t]*>+[ \t]?/gmu, '')).at(-1)?.text ?? '') + ' ';
/** The same words as if nobody had copied them: a mail that names a site names it, whoever wrote it. */
const asTyped = (blocks: readonly MessageBlock[]): MessageBlock[] =>
  blocks.map((b) => (b.type === 'text' ? { type: 'text', text: b.text, inputKind: 'typed' } : b));
const isSameName = (title: string, host: string): boolean =>
  host
    .split('.')
    .slice(0, -1)
    .includes(title.toLowerCase().replace(/[^a-z\d]+/g, ''));

function sealItem(
  g: Gathered,
  texts: readonly string[],
  { item, title, known }: { item: string; title: string; known: VaultKnown[] },
): VaultSealItem {
  const said = g.places.map((p) => texts[p.block]?.slice(p.start, p.end) ?? '');
  if (said.length > MOST_PLACES)
    throw new XinuError('invalid_argument', 'The same value stands here too often to save. Send it once.');
  // Bound into the seal, so that a device can tell what it opens from what it is called here (VK-15).
  const name = atMost(title === '' ? KINDS[g.kind].title : title, LONGEST_TITLE);
  return { item, kind: g.kind, title: name, fields: valuesOf(g, texts), said, known };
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
    .prepare(
      `SELECT blocks FROM messages m WHERE thread_id = ? AND source = 'owner'
         AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = m.device_id AND d.is_owners = 0)
       ORDER BY id DESC LIMIT ?`,
    )
    .all([thread, MESSAGES_BACK])) {
    const sites = (JSON.parse(String(m['blocks'])) as MessageBlock[]).flatMap((b) => [...sitesIn(b)]);
    const last = sites.at(-1);
    if (last !== undefined) return last;
  }
  return undefined;
}
