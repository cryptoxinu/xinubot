import type { Json, Mode } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { modeOf, primaryOf, spacesOf, toolsOf } from '../policy/settings.ts';
import { signedItem } from '../policy/signed-items.ts';
import { isSlug } from './names.ts';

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

const listOf = (r: Reader, bot: string, right: keyof Rights): string[] => {
  const v = signedItem(r, 'bot_permission', rightKey(bot, right));
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
};

/** Read at each use, with its signature: a row that somebody wrote into the database gives nothing (SEC-293). */
export function rightsOf(r: Reader, bot: string): Rights {
  return {
    spaces: spacesOf(r, bot),
    primary: primaryOf(r) === bot,
    mode: modeOf(r, bot),
    allow: toolsOf(r, bot),
    pinned: listOf(r, bot, 'pinned'),
    peers: listOf(r, bot, 'peers'),
  };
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
