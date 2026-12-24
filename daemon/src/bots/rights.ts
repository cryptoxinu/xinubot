import type { Json, Mode } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { primaryKeys } from '../policy/bot-items.ts';
import { FIRST_BOT, toolsOf } from '../policy/settings.ts';
import { botItemCounts, findItem } from '../policy/signed-items.ts';
import { SPACES, isSlug, isSpace } from './names.ts';

export const MODES = ['read_only', 'ask', 'run_everything'] as const;

/** What the owner has signed that a bot may do. */
export interface Rights {
  spaces: string[];
  primary: boolean;
  mode: Mode;
  /** The tools whose effects outside it may propose. Null: any, which only the first bot has, and of each it asks. */
  allow: string[] | null;
  /** Tools that its prompt always holds. */
  pinned: string[];
  /** Bots whose notes it may read. */
  peers: string[];
}
/** The fields of `BOT.yaml` that are a copy of the policy, by the name that the items have there. */
export const RIGHTS = {
  spaces: 'spaces',
  primary: 'primary',
  mode: 'mode',
  allow: 'tools.allow',
  pinned: 'tools.pinned',
  peers: 'peers_readable',
} as const satisfies Record<keyof Rights, string>;

export const rightKey = (bot: string, right: keyof Rights): string => `${bot}.${RIGHTS[right]}`;
export function rightAt(key: string): { bot: string; right: keyof Rights } | null {
  const dot = key.indexOf('.');
  const bot = key.slice(0, dot);
  const right = (Object.keys(RIGHTS) as (keyof Rights)[]).find((k) => RIGHTS[k] === key.slice(dot + 1));
  return right === undefined || !isSlug(bot) ? null : { bot, right };
}

/** The value of an item that counts; undefined for none. */
function counting(r: Reader, bot: string, right: keyof Rights): unknown {
  const item = findItem(r, 'bot_permission', rightKey(bot, right));
  if (item === null) return undefined;
  return botItemCounts(item.key, item.trust) ? item.value : null;
}
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/** Read at each use, with its signature: a row that somebody wrote into the database gives nothing (SEC-293). */
export function rightsOf(r: Reader, bot: string): Rights {
  const spaces = counting(r, bot, 'spaces');
  return {
    spaces: spaces === undefined && bot === FIRST_BOT ? [...SPACES] : strings(spaces).filter(isSpace),
    primary: primaryOf(r) === bot,
    mode: modeOf(r, bot),
    allow: toolsOf(r, bot),
    pinned: strings(counting(r, bot, 'pinned')),
    peers: strings(counting(r, bot, 'peers')),
  };
}

/** `ask` until the owner signs another. A mode that only takes away needs no signature to hold. */
export function modeOf(r: Reader, bot: string): Mode {
  const item = findItem(r, 'bot_permission', rightKey(bot, 'mode'));
  const mode = MODES.find((m) => m === item?.value) ?? 'ask';
  return mode === 'run_everything' && item?.trust !== 'in_force' ? 'ask' : mode;
}

/** The one bot that is there for everything: the last that the owner made so, else the first. */
export function primaryOf(r: Reader): string {
  const signed = primaryKeys(r)
    .map((key) => rightAt(key)?.bot)
    .find((b) => b !== undefined && counting(r, b, 'primary') === true);
  return signed ?? FIRST_BOT;
}

/** The items of a change that turns the first into the second. */
export function itemsBetween(
  bot: string,
  now: Rights,
  wanted: Rights,
): { kind: string; key: string; value: Json }[] {
  return (Object.keys(RIGHTS) as (keyof Rights)[])
    .filter((right) => JSON.stringify(now[right]) !== JSON.stringify(wanted[right]))
    .map((right) => ({ kind: 'bot_permission', key: rightKey(bot, right), value: wanted[right] }));
}
