import { headOf } from '../bots/home-log.ts';
import { awayAt } from '../bots/put-away.ts';
import type { SqlDriver } from '../store/index.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/**
 * What the owner took away since the copy was made, and what the copy still has (R-542): by ids alone, never by a value.
 * What the ledger writes down is not here, as the ledger does it again by itself.
 */
export type TakenAway = Partial<Record<TakenKind, string[]>>;
export type TakenKind =
  /** Parts on trial that were switched off: `<feature>` for all bots, `<feature>/<bot>` for one, `ALL` for every part. */
  | 'features'
  /** The short names of the bots that are put away. Those that were so before are here too, as that changes nothing. */
  | 'bots'
  /** Automations: `off <bot>/<slug>` for one that was switched off or is gone, or with a word of `RESTS` for one that is held. */
  | 'automations'
  /** Devices and links of the home, or `ALL` when the whole house was removed. */
  | 'house'
  /** Messages and cards out of which a value went into the vault: the older ones have it in clear. */
  | 'vault';
/** What works by itself, and is rows and files alone: it is done first, and nothing goes on before it is. */
export const FIRST_KINDS: TakenKind[] = ['features', 'bots', 'automations'];
/** A device can be out of reach for long, and a purge takes its time. */
export const LATER_KINDS: TakenKind[] = ['house', 'vault'];
export const TAKEN_KINDS: TakenKind[] = [...FIRST_KINDS, ...LATER_KINDS];
export const ALL = '*';

/** Both, each id once. `ALL` takes everything of its kind along. */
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

interface Sides {
  /** It may be of a build that keeps a kind in another way, which then throws. */
  newer: Reader;
  older: Reader;
  since: number;
  /** The `home/` that goes with `newer`. */
  home: string;
}
/** Whether this copy is of a build that knew of a second house. */
const hasHomes = (r: Reader): boolean =>
  r.prepare("SELECT 1 AS n FROM pragma_table_info('house_links') WHERE name = 'home'").get([]) !== undefined;
/** How each kind is read. */
const READ: Readonly<Record<TakenKind, (s: Sides) => string[]>> = {
  bots({ newer, home }) {
    const commit = headOf(newer);
    return commit === null ? [] : awayAt(home, commit);
  },
  house({ newer, older }) {
    const house = 'SELECT id FROM house';
    const links = 'SELECT id FROM house_links';
    // What is behind a bridge comes and goes by the word of the bridge. Off a device of its own the owner has taken us.
    const own = `SELECT d.id FROM house_devices d JOIN house_links l ON l.id = d.link_id WHERE l.kind <> 'bridge'`;
    // What stands in a house elsewhere says nothing of whether the one of the server was removed.
    const ownLinks = hasHomes(older) ? `${links} WHERE home IS NULL` : links;
    if (ids(older, ownLinks).length > 0 && ids(newer, house).length === 0) return [ALL];
    const gone = (sql: string, there: string): string[] => {
      const left = new Set(ids(newer, there));
      return ids(older, sql).filter((id) => !left.has(id));
    };
    return [...gone(own, 'SELECT id FROM house_devices'), ...gone(links, links)];
  },
  vault({ newer, older, since }) {
    const now = new Set(
      ids(newer, 'SELECT DISTINCT source AS id FROM vault_takes WHERE created_at >= ?1', since),
    );
    return ids(older, 'SELECT id FROM messages UNION ALL SELECT id FROM cards').filter((id) => now.has(id));
  },
  features({ newer, older }) {
    const [now, then] = [switchesIn(newer), switchesIn(older)];
    // What holds for a bot is what was said of it, and else what was said of all of them.
    const isOff = (all: Switches, feature: string, bot: string): boolean =>
      (all.get(`${feature}/${bot}`) ?? all.get(`${feature}/`)) === false;
    const said = [...new Set([...now.keys(), ...then.keys()])].map(
      (key) => key.split('/') as [string, string],
    );
    return said
      .filter(([feature, bot]) => isOff(now, feature, bot) && !isOff(then, feature, bot))
      .map(([feature, bot]) => (bot === '' ? feature : `${feature}/${bot}`))
      .sort();
  },
  automations({ newer, older }) {
    const [now, then] = [automationsIn(newer), automationsIn(older)];
    return [...then].flatMap(([id, was]) => {
      const is = now.get(id) ?? ['off'];
      return was.includes('off')
        ? []
        : is.filter((word) => !was.includes(word)).map((word) => `${word} ${id}`);
    });
  },
};

/** By `<feature>/<bot>`, without a bot for all of them. */
type Switches = ReadonlyMap<string, boolean>;
const switchesIn = (r: Reader): Switches =>
  new Map(
    r
      .prepare('SELECT feature, bot, is_on FROM feature_switches')
      .all()
      .map((row) => [`${String(row['feature'])}/${String(row['bot'])}`, row['is_on'] === 1]),
  );
/** Why an automation rests by the word of the owner. Every other hold is set again by the part that found the cause. */
const RESTS = ['owner', 'device'];
/** By `<bot>/<slug>`: `off`, or the holds of `RESTS` that stand. */
const automationsIn = (r: Reader): ReadonlyMap<string, string[]> =>
  new Map(
    r
      .prepare(
        `SELECT bot, slug, enabled,
           (SELECT json_group_array(json_extract(value, '$.cause')) FROM json_each(holds)) AS causes
         FROM automations ORDER BY bot, slug`,
      )
      .all()
      .map((row) => [
        `${String(row['bot'])}/${String(row['slug'])}`,
        row['enabled'] === 1
          ? (JSON.parse(String(row['causes'])) as string[]).filter((cause) => RESTS.includes(cause))
          : ['off'],
      ]),
  );

/** `older`: the copy, null when it cannot be read. `unread`: a kind that nobody could read, which the owner is told. */
export function takenAway({ older, ...rest }: Omit<Sides, 'older'> & { older: Reader | null }): {
  taken: TakenAway;
  unread: TakenKind[];
} {
  const taken: TakenAway = {};
  const unread: TakenKind[] = [];
  for (const kind of TAKEN_KINDS) {
    try {
      if (older === null) throw new Error('no copy');
      const found = READ[kind]({ older, ...rest });
      if (found.length > 0) taken[kind] = found;
    } catch {
      unread.push(kind);
      // This costs nothing that a tap does not bring back, so what nobody can read counts as switched off.
      if (kind === 'features') taken[kind] = [ALL];
    }
  }
  return { taken, unread };
}
