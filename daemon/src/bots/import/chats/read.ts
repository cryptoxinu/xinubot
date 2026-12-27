import { othersFirst } from '../../../clock.ts';
import { dayIn } from '../../../memory/dates.ts';
import type { Store } from '../../../store/index.ts';
import { type About, skip } from '../asking.ts';
import type { Sorted } from '../classify.ts';
import type { Clean, Sealing } from '../sealing.ts';
import { LIMITS } from '../sorting.ts';
import { type ChatSum, type ReportItem, whyEnded } from '../types.ts';
import type { KeptMessage } from './index.ts';
import { type OldChat, type OldMessage, chatsIn } from './recognise.ts';
import type { ChatStore } from './store.ts';

/** So much text goes into one transaction, and lets the others have their turn. */
const [MOST_TEXT, MOST_MESSAGES] = [300_000, 400];
/** Up to so many files each stand in the report by themselves. */
const MOST_LINES = 200;
/** So many files are named in one line that stands for more of them. */
const MOST_NAMES = 200;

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
  /** How many conversations each file had that the first import has counted. Null: this one counts them. */
  counted: ReadonlyMap<string, number> | null;
  space: string;
  zone: string;
  /** What the bots of the old assistant were called. */
  names: ReadonlySet<string>;
}
type Named = OldChat & { key: string; last: number | null };

/** The conversations of an earlier assistant (R-518): counted by the first import, and kept by the one after the tap. */
export class OldChats {
  readonly #p: OldChatsParts;
  readonly sum: ChatSum = { count: 0, kept: 0, messages: 0, dropped: 0, leftOut: 0 };
  /** The files in which there is something to keep, each with how many conversations it holds. */
  readonly counted = new Map<string, number>();
  readonly #items: ReportItem[] = [];
  #batch: { message: KeptMessage; clean: Clean }[] = [];
  #size = 0;
  /** The lines of files of which only some is here. */
  readonly #inPart = new Set<ReportItem>();
  readonly #met = new Set<string>();
  /** They are being kept, and not only counted. */
  #keeps = false;
  /** The conversations of the file that is being kept now. */
  #open: readonly Named[] = [];
  /** The reader of a form is at work. What it breaks on, it breaks on every time. */
  #isShaping = false;
  #isPartial = false;
  /** Something was written since the last look at whether the import goes on. */
  #isDue = false;

  constructor(p: OldChatsParts) {
    this.#p = p;
  }

  /** Says how many there are, from when, that are not kept yet. Nothing of them is stored. */
  async look(files: readonly Sorted[]): Promise<void> {
    await this.#each(files, (f, chats) => {
      const { store, chats: kept } = this.#p;
      const lacks = store().readTx((r) => chats.map((c) => kept.lacks(r, c.key, c.said.length)));
      const isNew = chats.filter((_, n) => (lacks[n] ?? []).length > 0);
      this.#count(isNew);
      if (isNew.length > 0) {
        this.counted.set(f.entry.path, chats.length);
        return Promise.resolve(this.#found(f, isNew));
      }
      return Promise.resolve(
        lacks.every((x) => x === null)
          ? skip(aboutOf(f), 'forgotten')
          : { ...this.#found(f, chats), outcome: 'unchanged' },
      );
    });
  }

  /** Not all that was counted came over, so it is worth another tap. */
  get isPartial(): boolean {
    return this.#isPartial;
  }

  /** `files`: all that are there by now, also those that nobody can open. */
  async keep(files: readonly Sorted[]): Promise<void> {
    this.#keeps = true;
    // First, so that each of them is named however this import ends.
    const there = new Map(files.map((f) => [f.entry.path, f]));
    for (const path of this.#p.counted?.keys() ?? []) {
      const f = there.get(path);
      if (f !== undefined && f.entry.fault === undefined) continue;
      this.#isPartial = true;
      this.#items.push(
        f === undefined
          ? skip({ source: path, kind: 'conversation', notes: [] }, 'unreadable', 'it is not there any more')
          : skip(aboutOf(f), f.entry.fault ?? 'unreadable'),
      );
    }
    const open = files.filter((f) => f.entry.fault === undefined);
    await this.#each(open, async (f, chats) => {
      this.#count(chats);
      this.#open = chats;
      const became = new Set<'kept' | 'there' | 'forgotten' | 'secret'>();
      for (const chat of chats) became.add(await this.#keepOne(chat));
      // The whole file is written before anybody looks whether there is room for the next one.
      await this.#flush();
      const about = this.#found(f, chats);
      if (became.has('kept') && this.#isGone(chats)) return skip(aboutOf(f), 'forgotten');
      if (became.has('kept')) return about;
      if (became.has('there')) return { ...about, outcome: 'unchanged' };
      return skip(aboutOf(f), became.has('secret') ? 'secret_only' : 'forgotten');
    });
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
    if (this.#items.length <= MOST_LINES) return this.#items;
    const isAlone = (i: ReportItem): boolean => this.#inPart.has(i);
    const groups = Map.groupBy(
      this.#items.filter((i) => !isAlone(i)),
      (i) => JSON.stringify([folderOf(i.source), i.outcome, i.reason ?? '']),
    );
    return [...this.#items.filter(isAlone), ...[...groups.values()].map(asOne)];
  }

  async #each(
    files: readonly Sorted[],
    take: (f: Sorted, chats: Named[]) => Promise<ReportItem>,
  ): Promise<void> {
    let bytes = 0;
    const all = newestFirst(files);
    const { store, chats } = this.#p;
    const isAgain = this.#keeps && store().readTx((r) => chats.kept(r)).chats > 0;
    for (const [n, f] of all.entries())
      try {
        this.#open = [];
        this.#p.turn();
        bytes += f.entry.size;
        if (bytes > LIMITS.chats || this.#met.size >= LIMITS.chatCount) {
          this.sum.leftOut++;
          this.#items.push(
            skip(aboutOf(f), 'over_limit', 'the newest ones come first, and there was no more room'),
          );
          continue;
        }
        this.#items.push(await this.#safely(f, take));
        await othersFirst();
      } catch (e) {
        // Each file that it did not come to is named, and of the one that it was in how much is here.
        const some = isAgain ? ['what came of it before the program stopped is here'] : [];
        for (const [i, x] of all.slice(n).entries()) {
          const about = aboutOf(x);
          const part = i === 0 ? this.#partNow() : [];
          const notes = [...about.notes, ...(part.length > 0 ? part : some)];
          const item = skip({ ...about, notes }, 'not_reached', whyEnded(e));
          if (part.length > 0) this.#inPart.add(item);
          this.#items.push(item);
        }
        throw e;
      }
  }
  /** How much there is of a file that has ended in the middle. */
  #partNow(): string[] {
    const { store, chats } = this.#p;
    const each = store().readTx((r) => this.#open.map((c) => Math.min(chats.here(r, c.key), c.said.length)));
    const here = each.reduce((n, x) => n + x, 0);
    const all = this.#open.reduce((n, c) => n + c.said.length, 0);
    return here === 0 ? [] : [`${here} of its ${all} messages are here`];
  }

  /**
   * A file that cannot be taken apart is told as that, and the others go on. One that was counted and could only not be
   * kept makes the import partial, so that it can come with the next tap.
   */
  async #safely(f: Sorted, take: (f: Sorted, chats: Named[]) => Promise<ReportItem>): Promise<ReportItem> {
    try {
      return await this.#file(f, take);
    } catch (e) {
      const isBroken = this.#isShaping || !this.#keeps;
      this.#isShaping = false;
      // What the vault holds for messages that nobody writes any more goes again.
      const left = this.#batch.map((b) => b.clean);
      [this.#batch, this.#size] = [[], 0];
      await this.#p.sealing.undo(left);
      if (!this.#p.isFault(e)) throw e;
      if (isBroken) {
        this.#lost(f);
        return skip(aboutOf(f), 'invalid', 'it could not be taken apart');
      }
      this.#isPartial = true;
      const about = aboutOf(f);
      const part = this.#partNow();
      const item = skip(
        { ...about, notes: [...about.notes, ...part] },
        'unreadable',
        'it could not be kept this time',
      );
      if (part.length > 0) this.#inPart.add(item);
      return item;
    }
  }

  /** Nothing can be read in a file any more. When something was counted in it, that did not come over. */
  #lost({ entry }: Sorted, reason?: string): void {
    const { counted } = this.#p;
    // An import from before the files were written down: one that cannot be opened may have held some.
    const wasCounted = counted === null ? reason === 'unreadable' : counted.has(entry.path);
    if (this.#keeps && wasCounted) this.#isPartial = true;
  }

  async #file(f: Sorted, take: (f: Sorted, chats: Named[]) => Promise<ReportItem>): Promise<ReportItem> {
    const text = await this.#p.read(f);
    const { entry } = f;
    if (typeof text !== 'string') {
      this.#lost(f, text.reason);
      return text;
    }
    this.#isShaping = true;
    const all = await chatsIn(entry.path, text, this.#p.names);
    this.#isShaping = false;
    if (all === null) {
      this.#lost(f);
      return skip(aboutOf(f), 'unsupported_format', 'no conversation that can be read here');
    }
    this.sum.dropped += all.reduce((n, c) => n + c.dropped, 0);
    const room = LIMITS.chatCount - this.#met.size;
    const chats = this.#named(
      f,
      all.filter((c) => c.said.length > 0),
    );
    if (chats.length === 0) {
      this.#lost(f);
      return skip(aboutOf(f), 'empty', 'nobody says anything in it');
    }
    this.sum.leftOut += Math.max(0, chats.length - room);
    const some = chats.sort((a, b) => (b.last ?? 0) - (a.last ?? 0)).slice(0, room);
    const item = await take(f, some);
    const before = this.#keeps ? (this.#p.counted?.get(entry.path) ?? 0) : 0;
    if (before <= some.length) return item;
    this.#isPartial = true;
    return { ...item, notes: [...item.notes, `there were ${before} in it when they were counted`] };
  }

  /**
   * Each with its key. A conversation that goes on later is the same one: it is known by where it stood, by its name there
   * and by how it began, and never by how long it is.
   */
  #named(f: Sorted, all: readonly OldChat[]): Named[] {
    const { path, at: written } = f.entry;
    const day = /\d{4}-\d{2}-\d{2}/.exec(path)?.[0];
    const ofFile = day === undefined ? null : middayOf(day, this.#p.zone);
    return this.#p.store().readTx((r) =>
      all.map((c) => {
        const said = c.said.map((m) => (m.at === null && ofFile !== null ? { ...m, at: ofFile } : m));
        const [first] = said as [OldMessage];
        const begins = JSON.stringify([c.id ?? null, first.at, first.who, first.text]);
        let key = '';
        for (let n = 0; key === '' || this.#met.has(key); n++)
          key = this.#p.chats.keyOf(r, path, n === 0 ? begins : `${begins}${n}`);
        this.#met.add(key);
        const last = said.reduce<number | null>((l, m) => (m.at === null ? l : Math.max(l ?? 0, m.at)), null);
        return { ...c, said, key, last: last ?? written ?? null };
      }),
    );
  }

  #count(chats: readonly Named[]): void {
    const { sum } = this;
    sum.count += chats.length;
    for (const { said } of chats)
      for (const { at } of said)
        if (at !== null) {
          sum.from = Math.min(sum.from ?? at, at);
          sum.to = Math.max(sum.to ?? at, at);
        }
  }
  #found(f: Sorted, chats: readonly Named[]): ReportItem {
    const note = chats.length === 1 ? 'one conversation' : `${chats.length} conversations`;
    return { ...aboutOf(f), outcome: 'proposed', as: 'conversation', notes: [note] };
  }

  async #keepOne({ said, key }: Named): Promise<'kept' | 'there' | 'forgotten' | 'secret'> {
    const { store, chats, sealing, space } = this.#p;
    const lacks = (): [number, number][] | null => store().readTx((r) => chats.lacks(r, key, said.length));
    const left = lacks();
    if (left === null) return 'forgotten';
    if (left.length === 0) return 'there';
    const path = `spaces/${space}/notes/old-conversation.md`;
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
      }
    }
    return kept > 0 ? 'kept' : 'secret';
  }

  async #flush(): Promise<void> {
    const batch = this.#batch;
    [this.#batch, this.#size] = [[], 0];
    if (batch.length === 0) return;
    const { store, chats, sealing } = this.#p;
    let gone: Clean[];
    try {
      gone = store().tx((t) => {
        const isGone = chats.look(
          t,
          batch.map((b) => b.message),
        );
        const kept = batch.filter((b) => !isGone(b.message));
        sealing.write(
          t,
          kept.map((b) => b.clean),
        );
        chats.add(
          t,
          kept.map((b) => b.message),
        );
        return batch.filter((b) => !kept.includes(b)).map((b) => b.clean);
      });
    } catch (e) {
      await sealing.undo(batch.map((b) => b.clean));
      throw e;
    }
    // Of what was removed meanwhile the vault keeps nothing either.
    await sealing.undo(gone);
    await othersFirst();
  }

  /** What stands in the table by now, also from before a stop. */
  whole(): ChatSum {
    const { chats, messages } = this.#p.store().readTx((r) => this.#p.chats.kept(r));
    return { ...this.sum, kept: chats, messages };
  }
}

const folderOf = (source: string): string => source.slice(0, source.lastIndexOf('/') + 1);
/** One line for several files of a folder. It names as many as there is room for, and says how many more there are. */
function asOne(all: ReportItem[]): ReportItem {
  const [first] = all as [ReportItem];
  if (all.length === 1) return first;
  const names = all.slice(0, MOST_NAMES).map((i) => i.source.slice(folderOf(i.source).length));
  const more = all.length - names.length;
  return {
    ...{ ...first, source: folderOf(first.source), part: `${all.length} files`, files: all.length },
    notes: [...names, ...(more === 0 ? [] : [`and ${more} more`])],
  };
}
const aboutOf = (f: Sorted): About => ({ source: f.entry.path, kind: f.kind, notes: [...f.entry.notes] });
/** By the day in their names, else by when they were written. */
function newestFirst(files: readonly Sorted[]): Sorted[] {
  const dayOf = ({ entry }: Sorted): string =>
    /\d{4}-\d{2}-\d{2}/.exec(entry.path)?.[0] ?? (entry.at === undefined ? '' : dayIn(entry.at, 'UTC'));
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
