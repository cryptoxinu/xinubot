import { createHash, hash } from 'node:crypto';
import { othersFirst } from '../../../clock.ts';
import type { Reader } from '../../../engine/rows.ts';
import { digests } from '../../../memory/tombstones.ts';
import { LIMITS } from '../sorting.ts';
import { shortOf } from './gone.ts';
import type { OldChat, OldMessage } from './recognise.ts';

export function openingOf(c: OldChat, day?: string): string {
  const [first] = c.said as [OldMessage];
  return JSON.stringify([c.id ?? null, first.on ?? day ?? null, first.who, first.text]);
}

const nameOf = (source: string, base: string): string => hash('sha256', JSON.stringify([source, base]));

/** A live purge leaves its key in import_items. An older backup can lack both that key and
 * every preceding one. A whole import that was still reading can lack just the last ones.
 * Only the explicit conversation refs or a missing/unfinished import can have such keys. */
function missingKeys(r: Reader): Set<string> {
  const rows = r.prepare(`
    WITH refs AS MATERIALIZED (
      SELECT t.id, j.value AS ref FROM tombstones t, json_each(t.match, '$.refs') j
      WHERE t.mode = 'purge' AND (j.value GLOB 'och:*' OR j.value GLOB 'imp_*')
    ), possible AS (
      SELECT id, substr(ref, 5, 24) AS chat FROM refs WHERE ref GLOB 'och:*'
      UNION SELECT refs.id, g.chat FROM refs JOIN imported_chats_gone g ON g.tombstone_id = refs.id
        WHERE ref GLOB 'imp_*' AND NOT EXISTS (SELECT 1 FROM imports i WHERE i.id = ref AND i.state = 'ready')
    )
    SELECT DISTINCT g.chat FROM possible p JOIN imported_chats_gone g
      ON g.tombstone_id = p.id AND g.chat = p.chat AND g.from_position = 0 AND g.to_position IS NULL
    WHERE NOT EXISTS (SELECT 1 FROM import_items i WHERE i.key >= g.chat AND i.key < g.chat || 'g')`);
  return new Set(rows.all().map((row) => String(row['chat'])));
}

/** The old writer numbered before sorting by time and taking chatCount. Even the shortest
 * {"turns":[{"role":"a","text":"x"}]} takes over 32 bytes beside the text. A JSONL file
 * can also have one group of loose messages for that id. */
const MIN_BYTES = 32;
const YIELD_AFTER = 2_000;

/** Recover only missing ledger keys. Keep matches by opening for the rest of the folder,
 * including a second file with the same id. Never run a database query per possible ordinal. */
export class SparseKeys {
  readonly #missing: Set<string>;
  readonly #found = new Map<string, string[]>();
  readonly #checked = new Set<string>();
  readonly #keyed: (text: string) => string;
  #room: number = LIMITS.chatsCounted;

  constructor(r: Reader) {
    this.#missing = missingKeys(r);
    this.#keyed = digests(r);
  }

  /** False means the archive exceeded the shared work limit. An unexamined opening is
   * never evidence that an answer may be kept. */
  async check(
    all: readonly OldChat[],
    path: string,
    day: string | undefined,
    space: string,
    turn: () => void,
  ): Promise<boolean> {
    if (!this.#missing.size) return true;
    const pending = new Map<string, { base: string; source: string; bytes: number }>();
    for (const c of all) {
      const opening = openingOf(c, day);
      const bytes = MIN_BYTES + Buffer.byteLength(c.said[0]?.text ?? '');
      const add = (source: string, base: string): void => {
        const name = nameOf(source, base);
        if (!this.#checked.has(name)) pending.set(name, { base, source, bytes });
      };
      add(path, opening);
      if (c.id !== undefined) {
        add('', opening);
        if (day !== undefined && c.said[0]?.on === undefined) add('', openingOf(c));
      }
    }
    // Use the wire form of Keys.of with the common prefix hashed once, outside the read
    // transaction. Visit all openings at each ordinal before going on to the next.
    const work = [...pending].map(([name, { base, source, bytes }]) => ({
      name,
      prefix: createHash('sha256').update(base),
      source,
      last: Math.floor(LIMITS.chatFile / bytes),
    }));
    let tried = 0;
    for (let n = 0; work.length > 0; n++) {
      for (let i = work.length - 1; i >= 0; i--) {
        const item = work[i];
        if (!item) continue;
        if (++tried % YIELD_AFTER === 0) {
          await othersFirst();
          turn();
        }
        const inner = item.prefix
          .copy()
          .update(n ? String(n) : '')
          .digest('hex');
        const wire = JSON.stringify([item.source, inner, 'chat:' + space]);
        this.#room -= Buffer.byteLength(wire);
        if (this.#room < 0) return false;
        const key = this.#keyed(hash('sha256', wire));
        if (this.#missing.delete(shortOf(key))) {
          const hits = this.#found.get(item.name) ?? [];
          hits.push(key);
          this.#found.set(item.name, hits);
          if (!this.#missing.size) return true;
        }
        if (n === item.last) {
          this.#checked.add(item.name);
          const last = work.pop();
          if (last !== undefined && i < work.length) work[i] = last;
        }
      }
    }
    return true;
  }

  keys(path: string, chat: OldChat, day?: string): string[] {
    if (this.#found.size === 0) return [];
    const opening = openingOf(chat, day);
    const keys = (source: string, base: string) => this.#found.get(nameOf(source, base)) ?? [];
    const own = keys(path, opening);
    if (chat.id === undefined) return own;
    const earlier = day !== undefined && chat.said[0]?.on === undefined ? keys('', openingOf(chat)) : [];
    return [...own, ...keys('', opening), ...earlier];
  }
}
