import type { Reader } from '../../../engine/rows.ts';
import { ownerZone } from '../../../engine/zone.ts';
import type { IdPrefix } from '../../../ids.ts';
import type { Indexer } from '../../../memory/indexer.ts';
import type { Tx } from '../../../store/index.ts';
import type { Keys } from '../keys.ts';
import { isReading } from '../registry.ts';
import { Ended } from '../types.ts';
import { type KeptMessage, sourcesOf } from './index.ts';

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

  /**
   * The place after the last message that is kept, or that the owner has had purged. Null: the whole conversation is gone
   * by the owner's own wish, and does not come back.
   */
  nextOf(r: Reader, chat: string): number | null {
    if (this.#p.keys.before(r, chat).was === 'new') return 0;
    const last = r.prepare('SELECT max(position) AS last FROM imported_chats WHERE chat = ?').get([chat])?.[
      'last'
    ];
    return typeof last === 'number' ? last + 1 : null;
  }

  /** Messages that follow each other in their conversations. They are found from this transaction on. */
  add(t: Tx, messages: readonly KeptMessage[]): void {
    const { newId, now, indexer, importId, space, keys } = this.#p;
    // What the owner has just had purged does not go on coming in.
    if (!isReading(t, importId)) throw new Ended();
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
