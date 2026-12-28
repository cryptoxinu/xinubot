import type { Reader } from '../../../engine/rows.ts';
import { ownerZone } from '../../../engine/zone.ts';
import type { IdPrefix } from '../../../ids.ts';
import type { Indexer } from '../../../memory/indexer.ts';
import type { Tx } from '../../../store/index.ts';
import { KINDS } from '../../../vault/kinds.ts';
import type { Keys } from '../keys.ts';
import { goesOn } from '../registry.ts';
import { Ended } from '../types.ts';
import { namesToAsk, stepsIn } from './begins.ts';
import { type Span, goneOf, isAnyGone, isIn, spansOf, without } from './gone.ts';
import { type KeptMessage, sourcesOf } from './index.ts';
import { Reach } from './reach.ts';
import type { OldMessage } from './recognise.ts';

export interface ChatStoreParts {
  newId: (p: IdPrefix) => string;
  now: () => number;
  indexer: () => Pick<Indexer, 'put'>;
  importId: string;
  space: string;
  keys: Keys;
}

/** What stands in a kept text for a value that was taken out of it: its stand-in, or without a vault the kind of it. */
const KINDS_OF_VALUES = [...new Set(Object.values(KINDS).map((k) => k.short))].join('|');
const TAKEN = new RegExp(String.raw`\[(?:removed|vault): [^\][\n]{0,400}\]|\b(?:${KINDS_OF_VALUES})\b`);
/** Whether this can be what is left of a text: what stands between the values stands in it too, in the same order. */
function isLeftOf(kept: string, text: string): boolean {
  if (kept === text) return true;
  if (!TAKEN.test(kept)) return false;
  let at = 0;
  for (const part of kept.split(TAKEN)) {
    const found = text.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return true;
}

/** How each of them begins, by either key. */
export type Beginnings = ReadonlyMap<string, readonly string[]>;

/** The conversations that are kept, each under its key, and with it in the index of the search. */
export class ChatStore {
  readonly #p: ChatStoreParts;
  /** How the conversations of the file at hand begin. */
  #begins: Beginnings = new Map();
  #families: ReadonlyMap<string, string> = new Map();

  constructor(p: ChatStoreParts) {
    this.#p = p;
  }

  /**
   * What a conversation is known by. `begins`: its name in the file, and its first message. `path`: empty for one that the
   * file gives an id and a time, as the same one can stand in another file the next time.
   */
  keyOf(r: Reader, path: string, begins: string): string {
    return this.#p.keys.of(r, path, begins, `chat:${this.#p.space}`);
  }
  /** Only this key can establish where a conversation was kept. An opening can bar writes under either key. */
  isKnown(r: Reader, chat: string): boolean {
    return this.#p.keys.before(r, chat).was !== 'new' || goneOf(r, chat).length > 0;
  }
  /** From here on these are the ones that are looked at, each by its key. */
  open(begins: Beginnings, families: ReadonlyMap<string, string>): void {
    this.#begins = begins;
    this.#families = families;
  }
  /** Only future writes consult these spans. Existing rows of another copy stay where they are. */
  #goneOf(r: Reader, chat: string, given?: readonly string[]): Span[] {
    const own = goneOf(r, chat);
    if (!isAnyGone(r)) return own;
    const begins = given ?? this.#begins.get(chat) ?? [];
    if (begins.length === 0) return own;
    const elsewhere = spansOf(r, namesToAsk(r, begins));
    return [...own, ...elsewhere].sort((a, b) => a.from - b.from);
  }
  /** By which these messages are known again, with a key of this installation. */
  digestOf(r: Reader, said: readonly OldMessage[]): string {
    return new Reach(said).to(said.length).digest(r);
  }

  /**
   * Whether something else is here than what stands at the same places of the file. Then the file is no later state of
   * what is here, and nothing of it may be put behind that.
   */
  isOther(r: Reader, chat: string, said: readonly OldMessage[]): boolean {
    const mark = this.#p.keys.markOf(r, chat);
    if (mark !== null && mark.count <= said.length)
      return this.digestOf(r, said.slice(0, mark.count)) !== mark.digest;
    // The file is shorter than what is here, or that is from before the digest was kept.
    const rows = r
      .prepare(
        "SELECT position, speaker, text FROM imported_chats WHERE chat = ? AND position < ? AND text <> ''",
      )
      .all([chat, said.length]);
    return rows.some((x) => {
      const m = said[Number(x['position'])];
      return m === undefined || m.who !== x['speaker'] || !isLeftOf(String(x['text']), m.text);
    });
  }
  /** The same for one that is being written, which was looked at with its last write. */
  #isOtherNow(t: Tx, chat: string, read: Reach): boolean {
    const mark = this.#p.keys.markOf(t, chat);
    if (mark !== null && mark.digest === read.agreed) return false;
    const isOther = this.isOther(t, chat, read.said);
    if (!isOther) read.agreed = mark?.digest ?? null;
    return isOther;
  }

  /**
   * Which of its first `count` messages are still to be kept, each stretch as its first place and the one after its last:
   * those after the last one that is here, without what the owner has had removed. Null: all of it is gone by the owner's
   * own wish, and does not come back. `begins`: how it begins, when it is not of the file at hand.
   */
  lacks(r: Reader, chat: string, count: number, begins?: readonly string[]): [number, number][] | null {
    const last = r.prepare('SELECT max(position) AS last FROM imported_chats WHERE chat = ?').get([chat])?.[
      'last'
    ];
    const isHere = typeof last === 'number';
    const gone = this.#goneOf(r, chat, begins);
    // It was here, and nobody has written down what of it has gone.
    if (!isHere && gone.length === 0 && this.#p.keys.before(r, chat).was !== 'new') return null;
    const left = without(gone, isHere ? last + 1 : 0, count);
    return left.length === 0 && !isHere ? null : left;
  }
  /** How many messages of it are here. */
  here(r: Reader, chat: string): number {
    return Number(
      r.prepare('SELECT count(*) AS n FROM imported_chats WHERE chat = ?').get([chat])?.['n'] ?? 0,
    );
  }

  /**
   * Before each write, in its own transaction: throws once the import was stopped or removed, and says which of these are
   * still to be written. The owner may have had some removed since they were read, and another import that reads the same
   * folder may have been faster with others. `other`: by now something else is here of these, so nothing of them is written.
   * `reads`: how far each of them was read.
   */
  look(
    t: Tx,
    messages: readonly KeptMessage[],
    reads: ReadonlyMap<string, Reach>,
  ): { isOpen: (m: KeptMessage) => boolean; other: string[] } {
    if (!goesOn(t, this.#p.importId)) throw new Ended();
    const there = t.prepare(
      'SELECT position FROM imported_chats WHERE chat = ? AND position BETWEEN ? AND ?',
    );
    const known = new Map(
      [...Map.groupBy(messages, (m) => m.chat)].map(([chat, all]) => {
        // They follow each other.
        const [first, last] = [all[0]?.position ?? 0, all.at(-1)?.position ?? 0];
        const here = new Set(there.all([chat, first, last]).map((x) => Number(x['position'])));
        return [chat, { gone: this.#goneOf(t, chat), here }];
      }),
    );
    const other = new Set(
      [...known.keys()].filter((chat) => {
        const read = reads.get(chat);
        return read !== undefined && this.#isOtherNow(t, chat, read);
      }),
    );
    return {
      isOpen({ chat, position }) {
        const of = known.get(chat);
        if (other.has(chat)) return false;
        return of === undefined || !(of.here.has(position) || isIn(of.gone, position));
      },
      other: [...other],
    };
  }

  /** Messages that follow each other in their conversations. They are found from this transaction on. */
  add(t: Tx, messages: readonly KeptMessage[], reads: ReadonlyMap<string, Reach>): void {
    const { newId, now, indexer, importId, space, keys } = this.#p;
    const put = t.prepare(
      `INSERT INTO imported_chats (id, chat, space, import_id, position, speaker, said_at, text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const m of messages)
      put.run([newId('och'), m.chat, space, importId, m.position, m.who, m.at, t.clean(m.text, null), now()]);
    const chats = Map.groupBy(messages, (m) => m.chat);
    const zone = ownerZone(t);
    for (const chat of chats.keys()) {
      if (keys.before(t, chat).was === 'new') keys.put(t, chat, null);
      const read = reads.get(chat);
      if (read === undefined || read.count <= (keys.markOf(t, chat)?.count ?? 0)) continue;
      read.agreed = read.digest(t);
      keys.mark(t, chat, read.count, read.agreed);
      const family = this.#families.get(chat);
      if (family !== undefined)
        t.prepare('UPDATE import_items SET said_family = ? WHERE key = ? AND said_family IS NULL').run([
          family,
          chat,
        ]);
      const begins = this.#begins.get(chat);
      if (begins !== undefined) keys.putBegins(t, chat, begins.slice(0, stepsIn(read.count)));
    }
    indexer().put(
      t,
      [...chats.values()].flatMap((all) =>
        sourcesOf(
          all.filter((m) => m.text !== ''),
          { space, zone },
        ),
      ),
    );
  }

  /** What this import has kept so far, also before a stop cut it off. */
  kept(r: Reader): { chats: number; messages: number } {
    const row = r
      .prepare(
        "SELECT count(DISTINCT chat) AS chats, count(*) AS messages FROM imported_chats WHERE import_id = ? AND text <> ''",
      )
      .get([this.#p.importId]);
    return { chats: Number(row?.['chats'] ?? 0), messages: Number(row?.['messages'] ?? 0) };
  }
}
