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
  /** Whether the import that has counted the conversations could not read this file either. */
  wasUnread: (path: string) => boolean;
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
  readonly #items: ReportItem[] = [];
  #batch: { message: KeptMessage; clean: Clean }[] = [];
  #size = 0;
  readonly #met = new Set<string>();
  /** They are being kept, and not only counted. */
  #keeps = false;
  /** The conversations of the file that is being kept now. */
  #open: readonly Named[] = [];
  /** The reader of a form is at work. What it breaks on, it breaks on every time. */
  #isShaping = false;
  #isPartial = false;

  constructor(p: OldChatsParts) {
    this.#p = p;
  }

  /** Says how many there are, from when, that are not kept yet. Nothing of them is stored. */
  async look(files: readonly Sorted[]): Promise<void> {
    await this.#each(files, (f, chats) => {
      const { store, chats: kept } = this.#p;
      const next = store().readTx((r) => chats.map((c) => kept.nextOf(r, c.key)));
      const isNew = chats.filter((c, n) => (next[n] ?? c.said.length) < c.said.length);
      this.#count(isNew);
      if (isNew.length > 0) return Promise.resolve(this.#found(f, isNew));
      return Promise.resolve(
        next.every((n) => n === null)
          ? skip(aboutOf(f), 'forgotten')
          : { ...this.#found(f, chats), outcome: 'unchanged' },
      );
    });
  }

  /** A file that was counted did not come over as a whole, so it is worth another tap. */
  get isPartial(): boolean {
    return this.#isPartial;
  }

  async keep(files: readonly Sorted[]): Promise<void> {
    this.#keeps = true;
    await this.#each(files, async (f, chats) => {
      this.#count(chats);
      this.#open = chats;
      const became = new Set<'kept' | 'there' | 'forgotten' | 'secret'>();
      for (const chat of chats) became.add(await this.#keepOne(chat));
      // Finish the file before checking room for the next one. A stop must not lose its pending vault writes.
      await this.#flush();
      const about = this.#found(f, chats);
      if (became.has('kept')) return about;
      if (became.has('there')) return { ...about, outcome: 'unchanged' };
      return skip(aboutOf(f), became.has('secret') ? 'secret_only' : 'forgotten');
    });
  }

  /** One line for each file, and where there are very many one for those of a folder with the same end. */
  get items(): ReportItem[] {
    if (this.#items.length <= MOST_LINES) return this.#items;
    const groups = Map.groupBy(this.#items, (i) =>
      JSON.stringify([i.source.slice(0, i.source.lastIndexOf('/') + 1), i.outcome, i.reason ?? '']),
    );
    return [...groups.values()].map((all) => {
      const [first] = all as [ReportItem];
      const folder = first.source.slice(0, first.source.lastIndexOf('/') + 1);
      return all.length === 1 ? first : { ...first, source: folder, part: `${all.length} files`, notes: [] };
    });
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
          const notes = [...about.notes, ...(i === 0 && this.#open.length > 0 ? this.#partNow() : some)];
          this.#items.push(skip({ ...about, notes }, 'not_reached', whyEnded(e)));
        }
        throw e;
      }
  }
  /** How much there is of a file that has ended in the middle. */
  #partNow(): string[] {
    const { store, chats } = this.#p;
    const next = store().readTx((r) => this.#open.map((c) => chats.nextOf(r, c.key) ?? 0));
    const here = this.#open.reduce((n, c, i) => n + Math.min(next[i] ?? 0, c.said.length), 0);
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
      if (isBroken) return skip(aboutOf(f), 'invalid', 'it could not be taken apart');
      this.#isPartial = true;
      const about = aboutOf(f);
      const notes = [...about.notes, ...this.#partNow()];
      return skip({ ...about, notes }, 'unreadable', 'it could not be kept this time');
    }
  }

  async #file(f: Sorted, take: (f: Sorted, chats: Named[]) => Promise<ReportItem>): Promise<ReportItem> {
    const text = await this.#p.read(f);
    const { entry } = f;
    if (typeof text !== 'string') {
      if (this.#keeps && text.reason === 'unreadable' && !this.#p.wasUnread(entry.path))
        this.#isPartial = true;
      return text;
    }
    this.#isShaping = true;
    const all = await chatsIn(entry.path, text, this.#p.names);
    this.#isShaping = false;
    if (all === null) return skip(aboutOf(f), 'unsupported_format', 'no conversation that can be read here');
    this.sum.dropped += all.reduce((n, c) => n + c.dropped, 0);
    const room = LIMITS.chatCount - this.#met.size;
    const chats = this.#named(
      f,
      all.filter((c) => c.said.length > 0),
    );
    if (chats.length === 0) return skip(aboutOf(f), 'empty', 'nobody says anything in it');
    this.sum.leftOut += Math.max(0, chats.length - room);
    return await take(f, chats.sort((a, b) => (b.last ?? 0) - (a.last ?? 0)).slice(0, room));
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
    const next = store().readTx((r) => chats.nextOf(r, key));
    if (next === null) return 'forgotten';
    if (next >= said.length) return 'there';
    const path = `spaces/${space}/notes/old-conversation.md`;
    let kept = 0;
    let position = next;
    for await (const clean of sealing.messages(path, said, next)) {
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
      if (this.#size >= MOST_TEXT || this.#batch.length >= MOST_MESSAGES) await this.#flush();
    }
    return kept > 0 ? 'kept' : 'secret';
  }

  async #flush(): Promise<void> {
    const batch = this.#batch;
    [this.#batch, this.#size] = [[], 0];
    if (batch.length === 0) return;
    const { store, chats, sealing } = this.#p;
    const clean = batch.map((b) => b.clean);
    try {
      store().tx((t) => {
        sealing.write(t, clean);
        chats.add(
          t,
          batch.map((b) => b.message),
        );
      });
    } catch (e) {
      await sealing.undo(clean);
      throw e;
    }
    await othersFirst();
  }

  /** What stands in the table by now, also from before a stop. */
  whole(): ChatSum {
    const { chats, messages } = this.#p.store().readTx((r) => this.#p.chats.kept(r));
    return { ...this.sum, kept: chats, messages };
  }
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
