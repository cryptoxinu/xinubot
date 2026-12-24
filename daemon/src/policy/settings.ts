import type { Mode } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { findItem } from './signed-items.ts';
import type { Setting } from './types.ts';

const SETTINGS: readonly string[] = ['allow', 'always_ask', 'block'];
export const isSetting = (v: unknown): v is Setting => typeof v === 'string' && SETTINGS.includes(v);

/** What the owner set for this operation: the most exact key wins, and unset is `allow`. */
export function settingOf(
  r: Reader,
  o: { bot: string; space: string; tool: string; operation: string },
): Setting {
  const name = `${o.tool}.${o.operation}`;
  for (const key of [`${o.bot}/${o.space}`, `${o.bot}/*`, `*/${o.space}`, '*/*']) {
    const item = findItem(r, 'thing_setting', `${key}/${name}`);
    // Only `allow` can widen, over a less exact key, and without the owner's signature it is as if it were not there.
    if (item === null || (item.value === 'allow' && item.trust !== 'in_force')) continue;
    // Nobody knows what an unreadable setting was meant to say.
    return isSetting(item.value) ? item.value : 'block';
  }
  return 'allow';
}

/** The bot that every installation begins with. It has what follows here before the owner has signed anything. */
export const FIRST_BOT = 'primary';
/**
 * The tools whose effects outside this bot may propose. Null: any, which only the first bot has until the owner gives it a
 * list. Of each, the owner is asked. Any other bot without a list may propose none. A list that the owner did
 * not sign names nothing. One that they did goes on when the key has changed since: it is never wider than no list.
 */
export function toolsOf(r: Reader, bot: string): string[] | null {
  const item = findItem(r, 'bot_permission', `${bot}.tools.allow`);
  if (item === null) return bot === FIRST_BOT ? null : [];
  const { value, trust } = item;
  return trust !== false && Array.isArray(value) ? value.filter((x) => typeof x === 'string') : [];
}

/** From the least to the most. */
export const MODES = ['read_only', 'ask', 'run_everything'] as const;
/** `ask` until the owner signs another. A mode that only takes away needs no signature to hold. */
export function modeOf(r: Reader, bot: string): Mode {
  const item = findItem(r, 'bot_permission', `${bot}.mode`);
  const mode = MODES.find((m) => m === item?.value) ?? 'ask';
  return mode === 'run_everything' && item?.trust !== 'in_force' ? 'ask' : mode;
}

/** `<tool>`, `<tool>.<operation>`, or `mcp:<server>` for every tool of that server. */
export function names(tools: readonly string[], tool: string, operation: string): boolean {
  const server = mcpServer(tool);
  return tools.some((x) => x === tool || x === `${tool}.${operation}` || (server !== null && x === server));
}

/** `mcp:<server>` of `mcp:<server>:<tool>`; null for any other tool. */
export function mcpServer(tool: string): string | null {
  return tool.startsWith('mcp:') ? tool.split(':', 2).join(':') : null;
}

const LOCAL_ONLY = 'local_only.';
export const isLocalOnlyKey = (key: string): boolean => /^local_only\.[\w-]{1,64}$/.test(key);
/**
 * Whether the text of this space stays on this Mac (R-266). Switching it on needs no signature, so it holds as it
 * stands. Off is what widens: it counts only as the owner signed it.
 */
export function isLocalOnly(r: Reader, space: string): boolean {
  const item = findItem(r, 'thing_setting', `${LOCAL_ONLY}${space}`);
  return item !== null && !(item.value === false && item.trust === 'in_force');
}
