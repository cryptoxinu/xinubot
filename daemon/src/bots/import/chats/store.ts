import { createHash } from 'node:crypto';
import type { Reader } from '../../../engine/rows.ts';
import { ownerZone } from '../../../engine/zone.ts';
import type { IdPrefix } from '../../../ids.ts';
import type { Indexer } from '../../../memory/indexer.ts';
import { digests } from '../../../memory/tombstones.ts';
import type { Tx } from '../../../store/index.ts';
import type { Keys } from '../keys.ts';
import { goesOn } from '../registry.ts';
import { Ended } from '../types.ts';
import { goneOf, isIn, without } from './gone.ts';
import { type KeptMessage, sourcesOf } from './index.ts';
import type { OldMessage } from './recognise.ts';

export interface ChatStoreParts {
  newId: (p: IdPrefix) => string;
  now: () => number;
  indexer: () => Pick<Indexer, 'put'>;
  importId: string;
  space: string;
  keys: Keys;
}

/** The conversations that are kept, each under its key, and with it in the index of the search. */
export class ChatStore {
  readonly #p: ChatStoreParts;

  constructor(p: ChatStoreParts) {
    this.#p = p;
  }

  /** What a conversation is known by. `begins`: its name in the file, and its first message. */
  keyOf(r: Reader, path: string, begins: string): string {
    return this.#p.keys.of(r, path, begins, `chat:${this.#p.space}`);
  }
  /** By which these messages are known again, with a key of this installation. */
  digestOf(r: Reader, said: readonly OldMessage[]): string {
    const all = createHash('sha256');
    for (const { on, who, text } of said) all.update(JSON.stringify([on ?? null, who, text]));
    return digests(r)(all.digest('hex'));
  }

  /**
   * Which of its first `count` messages are still to be kept, each stretch as its first place and the one after its last:
   * those after the last one that is here, without what the owner has had removed. Null: all of it is gone by the owner's
   * own wish, and does not come back.
   */
  lacks(r: Reader, chat: string, count: number): [number, number][] | null {
    const last = r.prepare('SELECT max(position) AS last FROM imported_chats WHERE chat = ?').get([chat])?.[
      'last'
    ];
    const isHere = typeof last === 'number';
    const gone = goneOf(r, chat);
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
   * folder may have been faster with others.
   */
  look(t: Tx, messages: readonly KeptMessage[]): (m: KeptMessage) => boolean {
    if (!goesOn(t, this.#p.importId)) throw new Ended();
    const there = t.prepare(
      'SELECT position FROM imported_chats WHERE chat = ? AND position BETWEEN ? AND ?',
    );
    const known = new Map(
      [...Map.groupBy(messages, (m) => m.chat)].map(([chat, all]) => {
        // They follow each other.
        const [first, last] = [all[0]?.position ?? 0, all.at(-1)?.position ?? 0];
        const here = new Set(there.all([chat, first, last]).map((x) => Number(x['position'])));
        return [chat, { gone: goneOf(t, chat), here }];
      }),
    );
    return ({ chat, position }) => {
      const of = known.get(chat);
      return of === undefined || !(of.here.has(position) || isIn(of.gone, position));
    };
  }

  /** Messages that follow each other in their conversations. They are found from this transaction on. */
  add(t: Tx, messages: readonly KeptMessage[]): void {
    const { newId, now, indexer, importId, space, keys } = this.#p;
    const put = t.prepare(
      `INSERT INTO imported_chats (id, chat, space, import_id, position, speaker, said_at, text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const m of messages)
      put.run([newId('och'), m.chat, space, importId, m.position, m.who, m.at, t.clean(m.text, null), now()]);
    const chats = Map.groupBy(messages, (m) => m.chat);
    const zone = ownerZone(t);
    for (const chat of chats.keys()) if (keys.before(t, chat).was === 'new') keys.put(t, chat, null);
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
