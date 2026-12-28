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

/** A retained key says nothing about the ordinals before it. Count limits applied
 * after sorting can leave gaps even in a completed import. Include every actual
 * deleted key. If the restore predates the import or the named message, even an
 * apparent alias might be a real key: the old ledger did not tag the two kinds. */
function ledgerKeys(r: Reader): Set<string> {
  const rows = r.prepare(`
    WITH refs AS MATERIALIZED (
      SELECT t.id, j.value AS ref FROM tombstones t, json_each(t.match, '$.refs') j
      WHERE t.mode = 'purge' AND (j.value GLOB 'och:*' OR j.value GLOB 'och_*' OR j.value GLOB 'imp_*')
    ), uncertain_import AS (
      SELECT DISTINCT id FROM refs WHERE ref GLOB 'imp_*'
        AND NOT EXISTS (SELECT 1 FROM imports i WHERE i.id = ref AND i.state = 'ready')
    ), uncertain_message AS (
      SELECT DISTINCT id FROM refs WHERE ref GLOB 'och_*'
        AND NOT EXISTS (SELECT 1 FROM imported_chats c WHERE c.id = ref)
    ), explicit AS (
      SELECT id, substr(ref, 5, 24) AS chat FROM refs WHERE ref GLOB 'och:*'
    )
    SELECT DISTINCT g.chat FROM imported_chats_gone g
    WHERE g.is_alias = 0 AND NOT EXISTS (
      SELECT 1 FROM import_items i WHERE i.key >= g.chat AND i.key < g.chat || 'g' AND i.said_family IS NOT NULL
    ) AND (g.tombstone_id IN (SELECT id FROM uncertain_import)
       OR (g.to_position IS NOT NULL AND g.tombstone_id IN (SELECT id FROM uncertain_message))
       OR (g.tombstone_id, g.chat) IN (SELECT id, chat FROM explicit)
       OR EXISTS (SELECT 1 FROM import_items i WHERE i.key >= g.chat AND i.key < g.chat || 'g'))`);
  return new Set(rows.all().map((row) => String(row['chat'])));
}

// A repeated opening requires a whole chat in recognise.ts. Charge the shortest
// envelope and one separator (comma or newline) per preceding chat. The final
// chat can instead be the one group of loose JSONL messages with this id.
const ENVELOPE = '{"turns":[{"role":"","text":""}]}\n'.length;
const ID_FIELD = ',"id":0'.length;

function lastOrdinal({ id, said }: OldChat): number {
  const first = said[0]!;
  // "me" is the shortest owner. Allow even an empty custom assistant name.
  const role = first.who === 'owner' ? 2 : 0;
  // A numeric id or timestamp may have been written in exponent notation.
  const identity = id === undefined ? 0 : ID_FIELD;
  const on = first.on;
  const when =
    on === undefined || /^\d{4}-\d{2}-\d{2}$/.test(on)
      ? 0
      : 6 + (Number.isFinite(Number(on)) ? 1 : Buffer.byteLength(on));
  const bytes = ENVELOPE + role + Buffer.byteLength(first.text) + identity + when;
  return Math.floor(LIMITS.chatFile / bytes);
}

const YIELD_AFTER = 2_000;

export class IdentityLimit extends Error {
  readonly count: number;

  constructor(count: number) {
    super('Conversation lookup limit reached');
    this.count = count;
  }
}

/** Recover sparse ledger keys. Keep matches by opening for the rest of the folder,
 * including a second file with the same id. Never run a database query per possible ordinal. */
export class SparseKeys {
  readonly #missing: Set<string>;
  readonly #found = new Map<string, string[]>();
  readonly #checked = new Set<string>();
  readonly #keyed: (text: string) => string;
  // Charge the fixed-size digest work, not a long path on every ordinal.
  #room = Math.floor(LIMITS.chatsCounted / 64);
  // One export can have many copies of the same opening in separate files.
  // Bound the number of database rows examined, independently of legacy probes.
  #rows = 4 * LIMITS.chatCount;

  constructor(r: Reader) {
    this.#missing = ledgerKeys(r);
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
    const pending = new Map<string, { base: string; sources: Map<string, string>; last: number }>();
    for (const c of all) {
      const opening = openingOf(c, day);
      const last = lastOrdinal(c);
      const add = (source: string, base: string): void => {
        const name = nameOf(source, base);
        if (this.#checked.has(name)) return;
        const work = pending.get(base) ?? { base, sources: new Map<string, string>(), last };
        work.sources.set(name, source);
        pending.set(base, work);
      };
      add(path, opening);
      if (c.id !== undefined) {
        add('', opening);
        if (day !== undefined && c.said[0]?.on === undefined) add('', openingOf(c));
      }
    }
    // Use the wire form of Keys.of with the common prefix hashed once, outside the read
    // transaction. Visit all openings at each ordinal before going on to the next.
    const suffix = '",' + JSON.stringify('chat:' + space) + ']';
    const work = [...pending.values()].map(({ base, sources, last }) => ({
      prefix: createHash('sha256').update(base),
      paths: [...sources].map(([name, source]) => {
        const start = '[' + JSON.stringify(source) + ',"';
        const prefix = start.length > 128 ? createHash('sha256').update(start) : null;
        return { name, start, prefix, family: '' };
      }),
      last,
    }));
    let tried = 0;
    for (let n = 0; work.length > 0; n++) {
      for (let i = work.length - 1; i >= 0; i--) {
        const item = work[i];
        if (!item) continue;
        const inner = item.prefix
          .copy()
          .update(n ? String(n) : '')
          .digest('hex');
        for (const source of item.paths) {
          const { name, start, prefix } = source;
          if (--this.#room < 0) return false;
          if (++tried % YIELD_AFTER === 0) {
            await othersFirst();
            turn();
          }
          const digest = prefix
            ? prefix
                .copy()
                .update(inner + suffix)
                .digest('hex')
            : hash('sha256', start + inner + suffix);
          const key = this.#keyed(digest);
          // The first probe is also the opening index entry. Keep it for a
          // restored position that receives its first rows on this tap.
          if (n === 0) source.family = key;
          if (this.#missing.delete(shortOf(key))) {
            const hits = this.#found.get(source.family) ?? [];
            hits.push(key);
            this.#found.set(source.family, hits);
            if (!this.#missing.size) return true;
          }
          if (n === item.last) this.#checked.add(name);
        }
        if (n === item.last) {
          const last = work.pop();
          if (last !== undefined && i < work.length) work[i] = last;
        }
      }
    }
    return true;
  }

  keys(r: Reader, families: string[], count: number): Map<string, string> {
    // Count limits can leave any number of holes. Include retained keys as
    // well as removed ones, so a verified sibling can outrank a blank.
    const indexed = r
      .prepare(
        'SELECT key, said_family FROM import_items WHERE said_family IN (SELECT value FROM json_each(?)) LIMIT ?',
      )
      .all([JSON.stringify(families), this.#rows + 1]);
    if (indexed.length > this.#rows) {
      this.#rows = 0;
      throw new IdentityLimit(count);
    }
    this.#rows -= indexed.length;
    const keys = new Map(indexed.map((row) => [String(row['key']), String(row['said_family'])]));
    for (const family of families) {
      for (const key of this.#found.get(family) ?? []) keys.set(key, family);
    }
    return keys;
  }
}
