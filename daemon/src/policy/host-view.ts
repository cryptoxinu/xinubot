import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { OpenedStore, Row } from '../store/index.ts';
import { ASK_FIRST, SEND_KEY, isAccessKey } from './access-items.ts';

/** `<bot>/<space>/<tool>.<operation>`, where bot and space may be `*`. */
export const SETTING_KEY = /^(\*|[\w-]{1,64})\/(\*|[\w-]{1,64})\/([\w:.-]{1,256}\.[\w-]{1,128})$/;
export const isLocalOnlyKey = (key: string): boolean => /^local_only\.[\w-]{1,64}$/.test(key);
/** Whether a second model looks at what goes to others by itself (`second-look.ts`). */
export const SECOND_LOOK = 'second_look';
/** A switch that only takes away: on holds from the device alone, and off is signed. */
export const isBrake = (key: string): boolean => isLocalOnlyKey(key) || key === SECOND_LOOK;
export const NAMED_LIMIT = /^(?:bot_day:[\w-]{1,64}|automation:[\w-]{1,64}\/[\w-]{1,64})$/;
export const MAX_UNDO_SECONDS = 30;
export const DEFAULT_UNDO_SECONDS = 10;
/** How many messages of a day the rules alone let go without showing them, for all bots and accounts (R-164). */
export const REPLIES_PER_DAY = 'send.replies_per_day';
export const MAX_REPLIES = 200;
export const DEFAULT_REPLIES = 20;
/** From the least to the most. */
export const MODES = ['read_only', 'ask', 'run_everything'] as const;
/** Limits that let more happen than without them: no money goes out before `day` and `month` are set. */
export const isWidening = (key: string): boolean =>
  key === 'day' || key === 'month' || /^run(?::|$)/.test(key);
/** The bot that every installation begins with. It has both spaces and may ask for any tool before anything is signed. */
export const FIRST_BOT = 'primary';
export const isListOfFirst = (key: string): boolean =>
  key === `${FIRST_BOT}.tools.allow` || key === `${FIRST_BOT}.spaces`;

/** The newest that Xinu Host has seen the owner sign for one kind and key. */
export interface HostRule {
  epoch: number;
  revision: number;
  /** The digest of the signed body. */
  digest: string;
  removed: boolean;
  /** Xinu Host itself has said so. */
  told: boolean;
  /** Taken away without a signature, alone or with its bot: neither this body nor an older one counts again. */
  closed: 'rule' | 'bot' | null;
  /** Of one that was not told: what counted before it. */
  before: Json | undefined;
}
const ruleOf = (x: Row): HostRule => ({
  ...{ epoch: Number(x['epoch']), revision: Number(x['revision']) },
  ...{ digest: String(x['digest']), removed: x['removed'] === 1 },
  told: x['told'] === 1,
  closed: x['closed'] === 'rule' || x['closed'] === 'bot' ? x['closed'] : null,
  before: typeof x['before'] === 'string' ? (JSON.parse(x['before']) as Json) : undefined,
});

export function hostRule(r: Reader, kind: string, key: string): HostRule | null {
  const row = r.prepare('SELECT * FROM host_rules WHERE kind = ? AND key = ?').get([kind, key]);
  return row === undefined ? null : ruleOf(row);
}

/**
 * Who answers for the newest of each rule in this process. `host`: Xinu Host has. `nobody`: this one runs without, which
 * only a try-out and a test say (`withoutHost`). Null: it has not answered yet, and until then nothing that lets more
 * happen counts.
 */
export function heardFrom(r: Reader): 'host' | 'nobody' | null {
  const by = r.prepare('SELECT by FROM host_heard').get()?.['by'];
  return by === 'host' || by === 'nobody' ? by : null;
}

/**
 * For a daemon without a Xinu Host: each signed rule counts by its signature alone. Never for the real one, where an old
 * database would then bring back what the owner has taken away.
 */
export function withoutHost(store: OpenedStore): OpenedStore {
  store.tx((t) => t.prepare("INSERT INTO host_heard (id, by) VALUES (1, 'nobody')").run());
  return store;
}

/** Whether Xinu Host has not answered the last time, or not at all yet. */
export function isSilent(r: Reader): boolean {
  const row = r.prepare('SELECT by, silent FROM host_heard').get();
  return row === undefined || (row['by'] === 'host' && row['silent'] === 1);
}

/** Whether something was signed or taken away in this process of which Xinu Host has not heard. */
export const isUntold = (r: Reader): boolean =>
  heardFrom(r) !== 'nobody' &&
  [
    'SELECT 1 AS n FROM host_rules WHERE told = 0 LIMIT 1',
    `SELECT 1 AS n FROM folders WHERE revoked_at IS NOT NULL
       AND id NOT IN (SELECT key FROM host_closed WHERE kind = 'folder') LIMIT 1`,
    "SELECT 1 AS n FROM denials WHERE id NOT IN (SELECT key FROM host_closed WHERE kind = 'denial') LIMIT 1",
  ].some((sql) => r.prepare(sql).get() !== undefined);

/** Whether Xinu Host knows that the owner has closed this folder. */
export const isFolderClosed = (r: Reader, folderId: string): boolean =>
  r.prepare("SELECT 1 AS n FROM host_closed WHERE kind = 'folder' AND key = ?").get([folderId]) !== undefined;

/** The folders that are open at this path to this space. */
export const foldersAt = (r: Reader, path: string, space: string): { id: string; access: string }[] =>
  r
    .prepare(
      `SELECT id, access FROM folders
       WHERE path = ? AND space = ? AND revoked_at IS NULL AND opened_by = 'daemon' ORDER BY id`,
    )
    .all([path, space])
    .map((row) => ({ id: String(row['id']), access: String(row['access']) }));

/**
 * What stands in the place of a rule that the owner signed and that is not in the database as it was signed: the value
 * that lets the least happen. Undefined where a rule that is not there gives nothing anyway.
 */
export function closedValue(kind: string, key: string): Json | undefined {
  switch (kind) {
    case 'thing_setting':
      if (SETTING_KEY.test(key)) return 'block';
      if (isBrake(key)) return true;
      if (key === 'undo_seconds') return MAX_UNDO_SECONDS;
      if (key === REPLIES_PER_DAY) return 0;
      if (isAccessKey(key)) return ASK_FIRST;
      if (SEND_KEY.test(key)) return 'show';
      // No setting of a skill, which counts as switched off.
      return key.startsWith('skill:') ? false : undefined;
    case 'bot_permission':
      if (key.endsWith('.mode')) return 'read_only';
      return isListOfFirst(key) ? [] : undefined;
    case 'limit':
      return key === 'run' || key === 'unattended_day' || NAMED_LIMIT.test(key)
        ? { ceilingMicro: 0 }
        : undefined;
    default:
      return undefined;
  }
}

/**
 * The rules that Xinu Host knows to be in force, that are not in the database, and that somebody must miss there. A word
 * that still waits says the same of a rule that was closed.
 */
export function missingRules(
  r: Reader,
  of?: { kind: string; key?: string },
): { kind: string; key: string }[] {
  return (
    r
      .prepare(
        `SELECT h.kind, h.key, h.closed FROM (
         SELECT kind, key, closed FROM host_rules WHERE removed = 0
         UNION SELECT w.kind, w.key, 'rule' FROM policy_items w
           WHERE w.state = 'pending' AND w.signature IS NULL
             AND NOT EXISTS (SELECT 1 FROM host_rules k WHERE k.kind = w.kind AND k.key = w.key)) h
       WHERE h.kind = ifnull(?, h.kind) AND h.key = ifnull(?, h.key) AND NOT EXISTS (
         SELECT 1 FROM policy_items i WHERE i.kind = h.kind AND i.key = h.key AND i.state = 'in_force')
       ORDER BY h.kind, h.key`,
      )
      .all([of?.kind ?? null, of?.key ?? null])
      // Of a bot that is gone nobody misses anything, also when another has its name now. The first one has the most
      // when nothing is said of it, so what the owner said last of that one is missed always.
      .filter((x) => x['closed'] !== 'bot' || String(x['key']).startsWith(`${FIRST_BOT}.`))
      .map((x) => ({ kind: String(x['kind']), key: String(x['key']) }))
      .filter(({ kind, key }) => closedValue(kind, key) !== undefined)
  );
}
