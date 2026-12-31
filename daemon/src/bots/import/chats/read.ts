import { othersFirst } from '../../../clock.ts';
import type { Reader } from '../../../engine/rows.ts';
import { dayIn } from '../../../memory/dates.ts';
import type { Store } from '../../../store/index.ts';
import { type About, skip } from '../asking.ts';
import type { Sorted } from '../classify.ts';
import { chatMarks } from '../same-assistant.ts';
import type { Clean, Sealing } from '../sealing.ts';
import { LIMITS } from '../sorting.ts';
import {
  MOST_FILE_NAMES,
  UNRESOLVED,
  type ChatSum,
  type NamedChat,
  type ReportItem,
  type SkipReason,
  type Talks,
  whyEnded,
} from '../types.ts';
import { beginsOf, legacyLengths, retainedLengths, talkOf } from './begins.ts';
import { type Branch, Claims, matchBranches, withPrefix } from './claims.ts';
import {
  type Counted,
  NOTHING_SEEN,
  type SeenChat,
  type SeenFile,
  matched,
  named,
  notAsHere,
  several,
  shownOf,
} from './counted.ts';
import { isAnyGone } from './gone.ts';
import type { KeptMessage } from './index.ts';
import { Reach } from './reach.ts';
import { type OldChat, type OldMessage, chatsIn } from './recognise.ts';
import { IdentityLimit, SparseKeys, openingOf } from './sparse.ts';
import type { ChatStore } from './store.ts';

/** So much text goes into one transaction, and lets the others have their turn. */
const [MOST_TEXT, MOST_MESSAGES] = [300_000, 400];
/** Up to so many files each stand in the report by themselves. */
const MOST_LINES = 200;
/** The most of the name of a conversation in a report. */
const MOST_NAME = 60;
/** So many names are looked through in one go. */
const NAMES_AT_ONCE = 200;

export interface OldChatsParts {
  store: () => Store;
  sealing: Sealing;
  chats: ChatStore;
  /** The text of a file, or why it has none. */
  read: (f: Sorted) => Promise<string | ReportItem>;
  /** Before each file. It throws when the import ends here. */
  turn: () => void;
  /** Whether an error is a fault in one file alone, which the log keeps. Any other ends the import. */
  isFault: (e: unknown) => boolean;
  /** What the first import has seen of each file. Null: this one is the first. */
  counted: Counted | null;
  space: string;
  zone: string;
  /** What the bots of the old assistant were called. */
  names: ReadonlySet<string>;
}
/** What has become of one conversation, or of those of one file. */
type Became = 'kept' | 'there' | 'forgotten' | 'secret_only' | 'changed';
/** `name`: what the file calls it, as a report may say it. */
type Named = OldChat & Pick<SeenChat, 'key' | 'name' | 'begins'> & { last: number | null };
const UNCHECKED = 'I could not check all earlier deletions within the search limit, so I left this file out';

/** What becomes of the conversations of one file, the newest first. */
type Take = (f: Sorted, chats: Named[], beyond: number, omitted: number) => Promise<ReportItem>;

/** The conversations of an earlier assistant (R-518): counted by the first import, and kept by the one after the tap. */
export class OldChats {
  readonly #p: OldChatsParts;
  readonly sum: ChatSum = { count: 0, kept: 0, messages: 0, dropped: 0, leftOut: 0 };
  /** What there is in each file, for the import after the tap. */
  readonly counted = new Map<string, SeenFile>();
  /** By what the conversations of this assistant are known again in its next export, the newest first. */
  readonly #marks = new Set<string>();
  #lastSaid: number | null = null;
  readonly #items: ReportItem[] = [];
  #batch: { message: KeptMessage; clean: Clean }[] = [];
  #size = 0;
  /** The lines of files of which only some is here. */
  readonly #inPart = new Set<ReportItem>();
  readonly #met = new Set<string>();
  /** Which file stands for a key that two of them could have. */
  readonly #claims = new Claims();
  /** Scan the surviving legacy imports once for the whole folder. */
  #retained?: number[];
  #sparse?: SparseKeys;
  /** Files that say something else than what is here under the key of one of these. */
  readonly #apart = new Map<Sorted, string[]>();
  /** The conversations that each file holds, for its line of the report. */
  readonly #talks = new Map<string, Talks>();
  /** Those that are in the sum. One that stands in two files is one conversation. */
  readonly #summed = new Set<string>();
  /** How far each conversation of the file that is written now was read. */
  readonly #reads = new Map<string, Reach>();
  /** Something else was written under the key of these while they were read. */
  readonly #clashed = new Set<string>();
  /** What was written by this import, as far as it is more than an empty place. */
  readonly #written = new Set<string>();
  /** They are being kept, and not only counted. */
  #keeps = false;
  /** The reader of a form is at work. What it breaks on, it breaks on every time. */
  #isShaping = false;
  /** So many conversations were changed since they were counted, or came later. */
  #since = 0;
  /** Something that was counted is not here, and may come with another tap. */
  #isPartial = false;
  /** Something needs a fresh count before it can be kept. */
  #isOther = false;
  /** Something was written since the last look at whether the import goes on. */
  #isDue = false;

  constructor(p: OldChatsParts) {
    this.#p = p;
  }

  /** Says how many there are, from when, that are not kept yet. Nothing of them is stored. */
  async look(files: readonly Sorted[]): Promise<void> {
    let bytes = 0;
    const open = (f: Sorted, room: number): Promise<ReportItem> =>
      this.#safely(f, room, (...all) => Promise.resolve(this.#look(...all)));
    await this.#each(newestFirst(files), (f) => {
      bytes += f.entry.size;
      const room = bytes > LIMITS.chats ? 0 : LIMITS.chatCount - this.#met.size;
      this.counted.set(f.entry.path, NOTHING_SEEN);
      // Those without room are still counted, up to a point.
      const isLarge = bytes > LIMITS.chats && f.entry.size > LIMITS.chatFileCounted;
      if (bytes > LIMITS.chatsCounted || isLarge) return Promise.resolve(this.#beyond(f, 1));
      return open(f, room);
    });
    // What is here under a key came from another file of this folder, as it turned out: so this one is one of its own.
    for (const [f, keys] of this.#apart) {
      if (!keys.some((key) => this.#claims.has(key))) continue;
      this.#p.turn();
      const { path } = f.entry;
      const { dropped, leftOut } = this.sum;
      const { beyond } = this.counted.get(path) ?? NOTHING_SEEN;
      const item = await open(f, LIMITS.chatCount - this.#met.size);
      this.#items.splice(
        this.#items.findIndex((i) => i.source === path),
        1,
        item,
      );
      // It was read twice, and counts once.
      Object.assign(this.sum, { dropped, leftOut: leftOut - beyond + (this.counted.get(path)?.beyond ?? 0) });
      await othersFirst();
    }
  }
  #look(f: Sorted, chats: Named[], beyond: number, omitted: number): ReportItem {
    if (chats.length === 0) return this.#beyond(f, beyond, omitted);
    this.sum.leftOut += beyond + omitted;
    const { store, chats: kept } = this.#p;
    const { lacks, seen, other } = store().readTx((r) => ({
      lacks: chats.map((c) => kept.lacks(r, c.key, c.said.length)),
      seen: chats.map((c) => ({
        ...{ key: c.key, count: c.said.length, digest: kept.digestOf(r, c.said), name: c.name },
        ...(c.begins === undefined ? {} : { begins: c.begins }),
      })),
      other: new Set(chats.filter((c) => this.#isOtherHere(r, c)).map((c) => c.key)),
    }));
    // Also of those that are here already: the owner may have one removed that stands in this archive too.
    this.counted.set(f.entry.path, {
      chats: seen,
      beyond: beyond + omitted,
      ...(omitted ? { omitted } : {}),
    });
    if (other.size > 0) this.#apart.set(f, [...other]);
    const isNew = chats.filter((c, n) => (lacks[n] ?? []).length > 0 && !other.has(c.key));
    this.#count(isNew);
    // This report goes into a chat as a file, so it names none of them.
    const notes = other.size === 0 ? [] : [notAsHere(other.size)];
    if (isNew.length > 0) {
      const found = this.#found(f, isNew, beyond);
      return { ...found, notes: [...found.notes, ...notes] };
    }
    if (other.size > 0) return skip(aboutOf(f), 'changed', notes[0]);
    return lacks.every((x) => x === null)
      ? skip(aboutOf(f), 'forgotten')
      : { ...this.#found(f, chats, beyond), outcome: 'unchanged' };
  }
  /** Something else is here under its key than what the file has at the same places. */
  #isOtherHere(r: Reader, { key, said }: Named): boolean {
    const { chats } = this.#p;
    return chats.lacks(r, key, said.length) !== null && chats.isOther(r, key, said);
  }
  /** Nothing in this file could be offered. Keep the reason for the tap. */
  #beyond(f: Sorted, count: number, omitted = 0): ReportItem {
    const beyond = count + omitted;
    this.sum.leftOut += beyond;
    this.counted.set(f.entry.path, { chats: [], beyond, ...(omitted ? { omitted } : {}) });
    return omitted ? skip(aboutOf(f), 'not_converted') : this.#overLimit(f, count);
  }
  #overLimit(f: Sorted, count: number, unchecked = false): ReportItem {
    const note = unchecked ? UNCHECKED : 'the newest ones come first, and there was no more room';
    const about = aboutOf(f);
    const item = skip({ ...about, notes: [...about.notes, several(count)] }, 'over_limit', note);
    if (unchecked) this.#inPart.add(item);
    return item;
  }
  #withOmissions(item: ReportItem, omitted: number): ReportItem {
    if (!omitted) return item;
    if (this.#keeps) this.#isOther = true;
    const note = `I left out ${several(omitted)} because I could not tell which earlier deletions apply`;
    const explained = { ...item, notes: [...item.notes, note] };
    this.#inPart.add(explained);
    return explained;
  }

  get marks(): string[] {
    return [...this.#marks];
  }
  /** When something was said for the last time in any of them. */
  get lastSaid(): number | null {
    return this.#lastSaid;
  }
  /** Not all is here that was there, so nobody says that it is. */
  get isPartial(): boolean {
    return this.#isPartial || this.#isOther;
  }

  /** `files`: all that are there by now, also those that nobody can open. */
  async keep(files: readonly Sorted[]): Promise<void> {
    this.#keeps = true;
    const counted: Counted = this.#p.counted ?? new Map<string, SeenFile>();
    // First, so that each of them is named however this import ends.
    const there = new Map(files.map((f) => [f.entry.path, f]));
    for (const [path, seen] of counted) {
      const f = there.get(path);
      if (f !== undefined && f.entry.fault === undefined) continue;
      if (this.#lacking(seen) > 0) this.#isPartial = true;
      else if (!seen.omitted && !seen.unchecked) continue;
      const item =
        f === undefined
          ? skip(aboutPath(path), 'unreadable', 'it is not there any more')
          : skip(aboutOf(f), f.entry.fault ?? 'unreadable');
      this.#items.push(this.#unreadFile(item, seen));
    }
    const open = newestFirst(files.filter((f) => f.entry.fault === undefined));
    // What was counted has the room first, whatever has come since.
    const isCounted = (f: Sorted): boolean => counted.has(f.entry.path);
    let bytes = 0;
    await this.#each([...open.filter(isCounted), ...open.filter((f) => !isCounted(f))], (f) => {
      const seen = counted.get(f.entry.path);
      if (seen !== undefined && seen.chats.length === 0 && seen.beyond > 0) {
        this.sum.leftOut += seen.beyond;
        if (seen.omitted) {
          const item = skip(aboutOf(f), 'not_converted');
          return Promise.resolve(this.#withOmissions(item, seen.omitted));
        }
        if (seen.unchecked) this.#isOther = true;
        return Promise.resolve(this.#overLimit(f, seen.beyond, seen.unchecked));
      }
      bytes += f.entry.size;
      if (bytes > LIMITS.chats)
        return Promise.resolve(this.#withOmissions(this.#noRoom(f, seen), seen?.omitted ?? 0));
      return this.#safely(f, Number.POSITIVE_INFINITY, (_, chats, _beyond, omitted) =>
        this.#keepFile(f, chats, seen ?? NOTHING_SEEN, omitted),
      );
    });
  }
  /** It was counted, and what is there now takes more room than there is. Or it came later, and nobody opens it. */
  #noRoom(f: Sorted, seen: SeenFile | undefined): ReportItem {
    if (seen === undefined) {
      this.#isOther = true;
      this.#since++;
      return skip(aboutOf(f), 'changed', 'it has come since they were counted');
    }
    const count = this.#lacking(seen);
    this.sum.leftOut += count + seen.beyond;
    if (count === 0) return this.#rest(aboutOf(f), '');
    this.#isPartial = true;
    return this.#overLimit(f, count);
  }

  async #keepFile(f: Sorted, all: Named[], seen: SeenFile, omitted: number): Promise<ReportItem> {
    const capacity = seen.beyond - (seen.omitted ?? 0);
    this.sum.leftOut += capacity + omitted;
    const { store, chats } = this.#p;
    const now = store().readTx((r) =>
      matched(seen, all, {
        digestOf: (said) => chats.digestOf(r, said),
        lacks: (c) => (chats.lacks(r, c.key, c.count, c.begins) ?? []).length > 0,
        isOther: (c) => this.#isOtherHere(r, c),
      }),
    );
    this.#since += now.since;
    if (now.leftOut > 0) this.#isOther = true;
    if (now.missing > 0) this.#isPartial = true;
    this.#count(now.keep);
    const about = this.#found(f, now.keep, capacity);
    const became = await this.#keepAll(now.keep);
    const clashed = now.keep.filter((c) => this.#clashed.has(c.key));
    if (clashed.length > 0) this.#isOther = true;
    const said = [
      ...now.notes,
      ...(clashed.length === 0 ? [] : [`${notAsHere(clashed.length)}${named(clashed)}`]),
    ];
    // Missing conversations need their own aliases: they no longer stand in the file that was just read.
    const names = store().readTx((r) =>
      [...now.named, ...shownOf(clashed)].map((c): NamedChat => [talkOf(r, c, this.#p.space), c.name]),
    );
    const withNames = (item: ReportItem): ReportItem =>
      names.length === 0 ? item : { ...item, chats: names };
    const notes = [...about.notes, ...said];
    if (became === 'kept') return withNames({ ...about, notes });
    if (now.leftOut + now.missing + clashed.length > 0) {
      const { notes: own } = aboutOf(f);
      return withNames(skip({ ...aboutOf(f), notes: [...own, ...said] }, 'changed'));
    }
    return became === 'there'
      ? withNames({ ...about, notes, outcome: 'unchanged' })
      : skip(aboutOf(f), became);
  }
  async #keepAll(all: readonly Named[]): Promise<Became> {
    const became = new Map<string, Became>();
    for (const chat of all) became.set(chat.key, await this.#keepOne(chat));
    // The whole file is written before anybody looks whether there is room for the next one.
    await this.#flush();
    this.#reads.clear();
    for (const { key } of all) if (this.#clashed.has(key)) became.set(key, 'changed');
    const each = new Set(became.values());
    if (each.has('kept')) {
      if (this.#isGone(all)) return 'forgotten';
      // Another import of the same folder may have been faster.
      return all.some((c) => this.#written.has(c.key)) ? 'kept' : 'there';
    }
    const less = (['there', 'changed', 'secret_only'] as const).find((x) => each.has(x));
    return less ?? 'forgotten';
  }

  /** The owner has had all of them removed while they were written. */
  #isGone(all: readonly Named[]): boolean {
    const { store, chats } = this.#p;
    return store().readTx((r) => all.every((c) => chats.lacks(r, c.key, c.said.length) === null));
  }

  /**
   * One line for each file. Where there are very many, one stands for those of a folder that had the same end, with their
   * names as far as there is room. One that was read in part always stands by itself.
   */
  get items(): ReportItem[] {
    const said = (some: readonly ReportItem[]): ReportItem[] => some.map((i) => this.#withTalks(i));
    if (this.#items.length <= MOST_LINES) return said(this.#items);
    const isAlone = (i: ReportItem): boolean => this.#inPart.has(i);
    const groups = Map.groupBy(
      this.#items.filter((i) => !isAlone(i)),
      (i) => JSON.stringify([folderOf(i.source), i.outcome, i.reason ?? '']),
    );
    return [...said(this.#items.filter(isAlone)), ...[...groups.values()].map((all) => asOne(said(all)))];
  }
  /** With what the file holds, so that a purge of all of it takes the name of the file as well. */
  #withTalks(item: ReportItem): ReportItem {
    const read = this.#talks.get(item.source);
    if (read !== undefined) return { ...item, talks: read };
    // It was not opened this time, and only what was counted in it is known.
    const { chats, beyond, omitted, unchecked } = this.#p.counted?.get(item.source) ?? NOTHING_SEEN;
    if (omitted || unchecked) return { ...item, talks: this.#talksOf(chats, true) };
    if (chats.length === 0) return item;
    return { ...item, talks: beyond > 0 ? 'many' : this.#talksOf(chats) };
  }
  #talksOf(all: readonly Pick<SeenChat, 'key' | 'begins'>[], unresolved = false): Talks {
    // Even an ordinary count can end without a tap when its prefix is already here.
    // Keep that prefix for deletion, leaving the rest of the file unresolved.
    const truncated = all.length > LIMITS.chatCount;
    if (truncated && !unresolved && this.#keeps) return 'many';
    const known = truncated ? all.slice(0, LIMITS.chatCount) : all;
    const talks = this.#p.store().readTx((r) => known.map((c) => talkOf(r, c, this.#p.space)));
    if ((unresolved || truncated) && talks.length > 0) talks.push(UNRESOLVED);
    return talks;
  }

  async #each(files: readonly Sorted[], take: (f: Sorted) => Promise<ReportItem>): Promise<void> {
    for (const [n, f] of files.entries())
      try {
        this.#p.turn();
        this.#items.push(await take(f));
        await othersFirst();
      } catch (e) {
        // Each file that it did not come to is named, and of the one that it was in how much is here.
        this.#items.push(...files.slice(n).map((x) => this.#rest(aboutOf(x), whyEnded(e))));
        this.#isPartial = true;
        throw e;
      }
  }

  /** Of how many of these something is still to be kept. */
  #lacking(seen: SeenFile): number {
    const { store, chats } = this.#p;
    return store().readTx(
      (r) => seen.chats.filter((c) => (chats.lacks(r, c.key, c.count, c.begins) ?? []).length > 0).length,
    );
  }
  /**
   * What is here of a file that this import has not come to the end of. The messages themselves say it, as they were
   * written, so it is true after any stop of the program too, and nobody has to open the file for it.
   */
  #rest(about: About, why: string): ReportItem {
    const seen = this.#p.counted?.get(about.source);
    if (seen === undefined || seen.chats.length === 0) return skip(about, 'not_reached', why);
    const { store, chats } = this.#p;
    const lacks = store().readTx((r) => seen.chats.map((c) => chats.lacks(r, c.key, c.count, c.begins)));
    if (lacks.every((x) => x === null)) return skip(about, 'forgotten');
    if (lacks.every((x) => (x ?? []).length === 0))
      return {
        ...{ ...about, outcome: 'unchanged', as: 'conversation' },
        notes: [...about.notes, several(seen.chats.length)],
      };
    return this.#inPartOf(about, seen, 'not_reached', why);
  }
  #inPartOf(about: About, seen: SeenFile, reason: SkipReason, why: string): ReportItem {
    const { store, chats } = this.#p;
    const here = store().readTx((r) =>
      seen.chats.reduce((n, c) => n + Math.min(chats.here(r, c.key), c.count), 0),
    );
    const all = seen.chats.reduce((n, c) => n + c.count, 0);
    const part = here === 0 ? [] : [`${here} of its ${all} messages are here`];
    const item = skip({ ...about, notes: [...about.notes, ...part] }, reason, why);
    if (part.length > 0) this.#inPart.add(item);
    return item;
  }
  /** Of a folder that nobody opens: each file that was counted, with how much of it is here. */
  unread(why: string): void {
    this.#isPartial = true;
    for (const [path, seen] of this.#p.counted ?? []) {
      if (seen.chats.length === 0 && !seen.omitted && !seen.unchecked) continue;
      this.sum.count += seen.chats.length;
      this.#items.push(this.#unreadFile(this.#rest(aboutPath(path), why), seen));
    }
  }

  /**
   * A file that cannot be taken apart is told as that, and the others go on. One that was counted and could only not be
   * kept makes the import partial, so that it can come with the next tap.
   */
  async #safely(f: Sorted, room: number, take: Take): Promise<ReportItem> {
    try {
      return await this.#file(f, room, take);
    } catch (e) {
      if (e instanceof IdentityLimit) {
        if (this.#keeps) {
          const seen = this.#p.counted?.get(f.entry.path);
          if (seen && this.#lacking(seen) > 0) this.#isPartial = true;
          else this.#isOther = true;
        }
        this.#talks.set(f.entry.path, []);
        this.sum.leftOut += e.count;
        this.counted.set(f.entry.path, { chats: [], beyond: e.count, unchecked: true });
        return this.#overLimit(f, e.count, true);
      }
      const isBroken = this.#isShaping || !this.#keeps;
      this.#isShaping = false;
      // What the vault holds for messages that nobody writes any more goes again.
      const left = this.#batch.map((b) => b.clean);
      [this.#batch, this.#size] = [[], 0];
      await this.#p.sealing.undo(left);
      if (!this.#p.isFault(e)) throw e;
      if (isBroken) {
        return this.#lost(f, skip(aboutOf(f), 'invalid', 'it could not be taken apart'));
      }
      this.#isPartial = true;
      const seen = this.#p.counted?.get(f.entry.path) ?? NOTHING_SEEN;
      return this.#inPartOf(aboutOf(f), seen, 'unreadable', 'it could not be kept this time');
    }
  }

  /** Nothing can be read in a file any more. When something was counted in it that is not here, that did not come over. */
  #lost({ entry }: Sorted, item: ReportItem): ReportItem {
    const seen = this.#p.counted?.get(entry.path);
    if (!this.#keeps || seen === undefined) return item;
    if (this.#lacking(seen) > 0) this.#isPartial = true;
    return this.#unreadFile(item, seen);
  }

  /** A file that can no longer be read still accounts for what was left out at the first look. */
  #unreadFile(item: ReportItem, seen: SeenFile): ReportItem {
    this.sum.leftOut += seen.beyond;
    if (!seen.unchecked) return this.#withOmissions(item, seen.omitted ?? 0);
    this.#isOther = true;
    const explained = { ...item, notes: [...item.notes, several(seen.beyond), UNCHECKED] };
    this.#inPart.add(explained);
    return explained;
  }

  async #file(f: Sorted, room: number, take: Take): Promise<ReportItem> {
    const text = await this.#p.read(f);
    const { entry } = f;
    if (typeof text !== 'string') return this.#lost(f, text);
    this.#isShaping = true;
    const all = await chatsIn(entry.path, text, this.#p.names);
    this.#isShaping = false;
    if (all === null) {
      return this.#lost(f, skip(aboutOf(f), 'unsupported_format', 'no conversation that can be read here'));
    }
    this.sum.dropped += all.reduce((n, c) => n + c.dropped, 0);
    const talks = all.filter((c) => c.said.length > 0);
    if (talks.length === 0) {
      return this.#lost(f, skip(aboutOf(f), 'empty', 'nobody says anything in it'));
    }
    if (room <= 0) return await take(f, [], talks.length, 0);
    this.#sparse ??= this.#p.store().readTx((r) => new SparseKeys(r, this.#p.space));
    if (!(await this.#sparse.check(talks, entry.path, dayOfName(entry.path), this.#p.space, this.#p.turn))) {
      throw new IdentityLimit(talks.length);
    }
    const { chats, omitted } = await this.#named(f, talks);
    chats.sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
    const left = Math.max(omitted, this.#p.counted?.get(entry.path)?.omitted ?? 0);
    // A verified conversation identifies the upload, even when the tap cannot cover the whole file.
    this.#talks.set(entry.path, this.#talksOf(chats, left > 0));
    const item = await take(f, chats.slice(0, room), Math.max(0, chats.length - room), left);
    return this.#withOmissions(item, left);
  }

  /**
   * Each with its key. A conversation that goes on later is the same one: it is known by the id that the file gives it and
   * by how it began, and never by how long it is or by which file it stands in. How it began is the moment as the file
   * writes it, or without one the day in the name of the file. One without an id, or without any time, is known by where
   * it stood instead. The noon that is made of such a day is only shown: it moves with the clock that the owner lives by.
   */
  async #named(f: Sorted, all: readonly OldChat[]): Promise<{ chats: Named[]; omitted: number }> {
    const { path, at: written } = f.entry;
    const day = dayOfName(path);
    const ofFile = day === undefined ? null : middayOf(day, this.#p.zone);
    const { store, chats, space } = this.#p;
    const names: string[] = [];
    for (const [n, { id = '' }] of all.entries()) {
      names.push(id === '' ? '' : this.#p.sealing.nameOf(id, MOST_NAME));
      if (n % NAMES_AT_ONCE === NAMES_AT_ONCE - 1) await othersFirst();
    }
    for (const { at } of all.flatMap((c) => c.said))
      if (at !== null) this.#lastSaid = Math.max(this.#lastSaid ?? 0, at);
    return store().readTx((r) => {
      for (const mark of chatMarks(r, space, all)) this.#marks.add(mark);
      const ordinals = new Map<string, number>();
      const families = new Map<string, string>();
      const atOrdinal = (place: string, opening: string, n: number): string => {
        const key = chats.keyOf(r, place, n === 0 ? opening : opening + n);
        families.set(key, n === 0 ? key : chats.keyOf(r, place, opening));
        return key;
      };
      // Two in one file that begin alike are two.
      const keyOf = (place: string, begins: string): string => {
        const name = JSON.stringify([place, begins]);
        const n = ordinals.get(name) ?? 0;
        ordinals.set(name, n + 1);
        return atOrdinal(place, begins, n);
      };
      this.#retained ??= retainedLengths(r, space);
      const lengths = legacyLengths(r, space, this.#retained);
      const recovered = new Map<string, string[]>();
      const hasDeletions = isAnyGone(r);
      const counted = this.#p.counted?.get(path)?.chats ?? [];
      const order = new Map(counted.map((c, i) => [c.key, i]));
      const keyed: Branch[] = all.map((c, index) => {
        const [first] = c.said as [OldMessage];
        const on = first.on ?? day;
        const begins = openingOf(c, day);
        const byPath = keyOf(path, begins);
        let idOpening = c.id === undefined || on === undefined ? null : begins;
        let byId = idOpening === null ? null : keyOf('', idOpening);
        const sources = [byPath];
        if (byId !== null) sources.push(byId);
        // An earlier export used the id without the file's day. Honour that key only when it exists.
        if (c.id !== undefined && first.on === undefined) {
          const undated = openingOf(c);
          const old = keyOf('', undated);
          sources.push(old);
          if (order.has(old) || (chats.isKnown(r, old) && (byId === null || !chats.isKnown(r, byId)))) {
            byId = old;
            idOpening = undated;
          }
        }
        const marks = beginsOf(r, space, c, names[index] ?? '', lengths, day);
        let missing = recovered.get(begins);
        if (!missing) {
          missing = [];
          if (hasDeletions && this.#sparse) {
            const heads = sources.map((key) => families.get(key)!);
            for (const [key, family] of this.#sparse.keys(r, heads, all.length)) {
              families.set(key, family);
              missing.push(key);
            }
          }
          recovered.set(begins, missing);
        }
        return { byPath, byId, opening: begins, idOpening, said: c.said, begins: marks, missing };
      });
      // A reused id can change its ordinal in the next export. Both keys need the same purge checks.
      const protectedPrefixes = matchBranches(r, keyed, counted, ({ opening, idOpening }, n) => ({
        byPath: atOrdinal(path, opening, n),
        byId: idOpening === null ? null : atOrdinal('', idOpening, n),
      }));
      const openings = new Map<string, readonly string[]>();
      for (const { byId, byPath, begins, omit } of keyed) {
        if (omit) continue;
        openings.set(byPath, begins);
        if (byId !== null) openings.set(byId, begins);
      }
      chats.open(openings, families);
      let omitted = 0;
      const named = all.flatMap<Named>((c, n) => {
        if (keyed[n]?.omit) {
          omitted++;
          return [];
        }
        const { byPath, byId, begins } = keyed[n] as (typeof keyed)[number];
        const key = byId === null ? byPath : this.#keyFor(r, order, { byId, byPath, said: c.said });
        this.#met.add(key);
        const said = c.said.map((m) => (m.at === null && ofFile !== null ? { ...m, at: ofFile } : m));
        const last = said.reduce<number | null>((l, m) => (m.at === null ? l : Math.max(l ?? 0, m.at)), null);
        return {
          ...{ ...c, said, key, name: names[n] ?? '', last: last ?? written ?? null },
          begins,
        };
      });
      // Two copies spanning a blank can share a key. Count the longest once, so the
      // shorter one cannot replace its digest in the list used by the tap.
      const longest = new Map<string, Named>();
      for (const c of named) {
        if (c.said.length > (longest.get(c.key)?.said.length ?? 0)) longest.set(c.key, c);
      }
      for (const { key, begins } of longest.values()) {
        if (begins) openings.set(key, withPrefix(begins, protectedPrefixes.get(key)));
      }
      return { chats: [...longest.values()], omitted };
    });
  }
  /**
   * The key of one that has an id and a time. Some old assistants call each conversation the same, or let one go two ways.
   * Then one key is not enough: another file that says something else gets the one with its path in it, as each had until
   * CHANGES 1405. What was counted under one of them, or is here under it, stays with it.
   */
  #keyFor(
    r: Reader,
    order: ReadonlyMap<string, number>,
    { byId, byPath, said }: { byId: string; byPath: string; said: readonly OldMessage[] },
  ): string {
    const { chats } = this.#p;
    const pathIndex = order.get(byPath) ?? Infinity;
    const idIndex = order.get(byId) ?? Infinity;
    if (pathIndex < idIndex) return byPath;
    if (idIndex < Infinity) return byId;
    const isThere = chats.isKnown(r, byPath);
    if (chats.isKnown(r, byId)) {
      // The owner had it removed, and nobody can say any more what it was.
      if (chats.lacks(r, byId, said.length) === null) return isThere ? byPath : byId;
      if (chats.isOther(r, byId, said)) return isThere || this.#claims.differs(byId, said) ? byPath : byId;
    } else if (isThere) return byPath;
    return this.#claims.takes(byId, said) ? byId : byPath;
  }

  #count(chats: readonly Named[]): void {
    const { sum } = this;
    for (const { key, said } of chats) {
      if (!this.#summed.has(key)) sum.count++;
      this.#summed.add(key);
      for (const { at } of said)
        if (at !== null) {
          sum.from = Math.min(sum.from ?? at, at);
          sum.to = Math.max(sum.to ?? at, at);
        }
    }
  }
  #found(f: Sorted, chats: readonly Named[], beyond: number): ReportItem {
    const notes = [several(chats.length), ...(beyond === 0 ? [] : [`${beyond} older had no room`])];
    return { ...aboutOf(f), outcome: 'proposed', as: 'conversation', notes };
  }

  async #keepOne({ said, key }: Named): Promise<Became> {
    const { store, chats, sealing, space } = this.#p;
    const lacks = (): [number, number][] | null => store().readTx((r) => chats.lacks(r, key, said.length));
    const left = lacks();
    if (left === null) return 'forgotten';
    if (left.length === 0) return 'there';
    const path = `spaces/${space}/notes/old-conversation.md`;
    const read = new Reach(said);
    this.#reads.set(key, read);
    let kept = 0;
    for (const [first, end] of left) {
      let position = first;
      for await (const clean of sealing.messages(path, said.slice(0, end), first)) {
        const m = said[position] as OldMessage;
        const isSecret = clean.onlySecret === true;
        if (!isSecret) kept++;
        // The place of a message that was nothing but a secret stays empty.
        this.#batch.push({
          message: { chat: key, position, who: m.who, at: m.at, text: isSecret ? '' : clean.text },
          clean,
        });
        position++;
        read.to(position);
        this.#size += m.text.length;
        if (this.#isDue) {
          // A file can hold hundreds of thousands of them, and a stop or a full disk does not wait for its end.
          this.#isDue = false;
          this.#p.turn();
        }
        if (this.#size < MOST_TEXT && this.#batch.length < MOST_MESSAGES) continue;
        await this.#flush();
        this.#isDue = true;
        if (lacks() === null) return 'forgotten';
        if (this.#clashed.has(key)) return 'changed';
      }
    }
    return kept > 0 ? 'kept' : 'secret_only';
  }

  async #flush(): Promise<void> {
    const batch = this.#batch;
    [this.#batch, this.#size] = [[], 0];
    if (batch.length === 0) return;
    const { store, chats, sealing } = this.#p;
    let kept: typeof batch;
    try {
      kept = store().tx((t) => {
        const { isOpen, other } = chats.look(
          t,
          batch.map((b) => b.message),
          this.#reads,
        );
        for (const chat of other) this.#clashed.add(chat);
        const open = batch.filter((b) => isOpen(b.message));
        sealing.write(
          t,
          open.map((b) => b.clean),
        );
        chats.add(
          t,
          open.map((b) => b.message),
          this.#reads,
        );
        return open;
      });
    } catch (e) {
      await sealing.undo(batch.map((b) => b.clean));
      throw e;
    }
    for (const { message } of kept) if (message.text !== '') this.#written.add(message.chat);
    // Of what was removed meanwhile the vault keeps nothing either.
    const isKept = new Set(kept);
    await sealing.undo(batch.filter((b) => !isKept.has(b)).map((b) => b.clean));
    await othersFirst();
  }

  /** What stands in the table by now, also from before a stop. */
  whole(): ChatSum {
    const { chats, messages } = this.#p.store().readTx((r) => this.#p.chats.kept(r));
    return {
      ...{ ...this.sum, kept: chats, messages },
      ...(this.#since === 0 ? {} : { since: this.#since }),
      ...(this.#isOther && !this.#isPartial ? { needsFolder: true as const } : {}),
    };
  }
}

/** The day that a file is of: of all in its path the last one, as a folder can have the day of the export. */
const dayOfName = (path: string): string | undefined => path.match(/\d{4}-\d{2}-\d{2}/g)?.at(-1);
const folderOf = (source: string): string => source.slice(0, source.lastIndexOf('/') + 1);
/** One line for so many files of a folder. It names these, and says how many more there are. */
function asOne(named: ReportItem[]): ReportItem {
  const count = named.length;
  const [first] = named as [ReportItem];
  if (count === 1) return first;
  // Its notes name files, and no conversations any more.
  const { chats, talks, ...same } = first;
  void [chats, talks];
  const names = named.slice(0, MOST_FILE_NAMES).map((i) => i.source.slice(folderOf(i.source).length));
  const more = count - names.length;
  return {
    ...{ ...same, source: folderOf(first.source), part: `${count} files`, files: count },
    notes: [...names, ...(more === 0 ? [] : [`and ${more} more`])],
    of: named.map((i) => i.talks ?? []),
  };
}
const aboutPath = (source: string): About => ({ source, kind: 'conversation', notes: [] });
const aboutOf = (f: Sorted): About => ({ source: f.entry.path, kind: f.kind, notes: [...f.entry.notes] });
/** By the day in their names, else by when they were written. */
export function newestFirst(files: readonly Sorted[]): Sorted[] {
  const dayOf = ({ entry }: Sorted): string =>
    dayOfName(entry.path) ?? (entry.at === undefined ? '' : dayIn(entry.at, 'UTC'));
  const days = new Map(files.map((f) => [f, dayOf(f)]));
  return [...files].sort((a, b) => {
    const [x, y] = [days.get(a) ?? '', days.get(b) ?? ''];
    return x === y ? (a.entry.path < b.entry.path ? 1 : -1) : x < y ? 1 : -1;
  });
}
function middayOf(day: string, zone: string): number | null {
  try {
    return Temporal.PlainDate.from(day).toZonedDateTime({ timeZone: zone, plainTime: '12:00' })
      .epochMilliseconds;
  } catch {
    return null;
  }
}
