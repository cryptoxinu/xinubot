import { openDatabase } from '../store/driver-node-sqlite.ts';
import type { SqlDriver } from '../store/index.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/**
 * What the owner took away since the copy was made, and what the copy still has (R-542): by ids alone, never by a value.
 * What the ledger writes down is not here, as the ledger does it again by itself.
 */
export type TakenAway = Partial<Record<TakenKind, string[]>>;
export type TakenKind =
  /** Devices and links of the home, or `ALL` when the whole house was removed. */
  | 'house'
  /** Messages and cards out of which a value went into the vault: the older ones have it in clear. */
  | 'vault';
export const TAKEN_KINDS: TakenKind[] = ['house', 'vault'];
export const ALL = '*';

/** Both, each id once. The whole house takes everything in it along. */
export function joined(a: TakenAway, b: TakenAway): TakenAway {
  const both: TakenAway = {};
  for (const kind of TAKEN_KINDS) {
    const all = new Set([...(a[kind] ?? []), ...(b[kind] ?? [])]);
    if (all.size > 0) both[kind] = all.has(ALL) ? [ALL] : [...all];
  }
  return both;
}

const ids = (r: Reader, sql: string, ...p: number[]): string[] =>
  r
    .prepare(sql)
    .all(p)
    .map((row) => String(row['id']));

/** How each kind is read: `newer` may be of a build that keeps it in another way, and then throws. */
const READ: Readonly<Record<TakenKind, (newer: Reader, older: Reader, since: number) => string[]>> = {
  house(newer, older) {
    const house = 'SELECT id FROM house';
    const links = 'SELECT id FROM house_links';
    // What is behind a bridge comes and goes by the word of the bridge. Off a device of its own the owner has taken us.
    const own = `SELECT d.id FROM house_devices d JOIN house_links l ON l.id = d.link_id WHERE l.kind <> 'bridge'`;
    if (ids(older, links).length > 0 && ids(newer, house).length === 0) return [ALL];
    const gone = (sql: string, there: string): string[] => {
      const left = new Set(ids(newer, there));
      return ids(older, sql).filter((id) => !left.has(id));
    };
    return [...gone(own, 'SELECT id FROM house_devices'), ...gone(links, links)];
  },
  vault(newer, older, since) {
    const now = new Set(
      ids(newer, 'SELECT DISTINCT source AS id FROM vault_takes WHERE created_at >= ?1', since),
    );
    return ids(older, 'SELECT id FROM messages UNION ALL SELECT id FROM cards').filter((id) => now.has(id));
  },
};

/** `unread`: a kind that nobody could read, which the owner is told. */
export function takenAway(
  newer: Reader,
  copy: string,
  since: number,
): { taken: TakenAway; unread: TakenKind[] } {
  const taken: TakenAway = {};
  const unread: TakenKind[] = [];
  let older: SqlDriver | null = null;
  try {
    older = openDatabase(copy, { waitMs: 1000, readOnly: true });
  } catch {
    // Without a copy that can be read there is no way back either.
  }
  try {
    for (const [kind, read] of Object.entries(READ) as [TakenKind, (typeof READ)[TakenKind]][]) {
      try {
        if (older === null) throw new Error('no copy');
        const found = read(newer, older, since);
        if (found.length > 0) taken[kind] = found;
      } catch {
        unread.push(kind);
      }
    }
  } finally {
    older?.close();
  }
  return { taken, unread };
}
