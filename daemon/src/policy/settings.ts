import type { Mode } from '@xinu/proto';
import { type Reader, findRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { SPACES, isSpace } from '../bots/names.ts';
import { primaryKeys } from './bot-items.ts';
import { FIRST_BOT, MODES, SECOND_LOOK, isBrake, isLocalOnlyKey } from './host-view.ts';
import { serverToolsRule } from './registries.ts';
import { botItemCounts, findItem, signedItem } from './signed-items.ts';
import type { Setting } from './types.ts';

export { FIRST_BOT, MODES, SECOND_LOOK, isBrake, isLocalOnlyKey };

const SETTINGS: readonly string[] = ['allow', 'always_ask', 'block'];
export const isSetting = (v: unknown): v is Setting => typeof v === 'string' && SETTINGS.includes(v);

/** From the most to the least. */
const STRICT: readonly Setting[] = ['block', 'always_ask', 'allow'];
const stricter = (a: Setting, b: Setting): Setting => STRICT.find((s) => s === a || s === b) ?? 'block';

/**
 * What the owner set for this operation. The tool of a server has a setting of its own besides, and the stricter of the
 * two holds: a tool that was signed for nobody is for nobody, whatever a wider key says.
 */
export function settingOf(
  r: Reader,
  o: { bot: string; space: string; tool: string; operation: string },
): Setting {
  const set = keyedSetting(r, o);
  if (mcpServer(o.tool) === null) return set;
  const own = serverToolsRule()?.settingOf(r, o.tool) ?? 'allow';
  return stricter(set, own);
}

/**
 * The most exact key wins, and unset is `allow`. One that does not count, for want of the owner's signature, can only take
 * away: it holds where it is stricter than what counts without it.
 */
function keyedSetting(
  r: Reader,
  o: { bot: string; space: string; tool: string; operation: string },
): Setting {
  const name = `${o.tool}.${o.operation}`;
  let most: Setting = 'allow';
  for (const key of [`${o.bot}/${o.space}`, `${o.bot}/*`, `*/${o.space}`, '*/*']) {
    const item = findItem(r, 'thing_setting', `${key}/${name}`);
    if (item === null) continue;
    // Nobody knows what an unreadable setting was meant to say.
    most = stricter(most, isSetting(item.value) ? item.value : 'block');
    if (item.trust === 'in_force') return most;
  }
  return most;
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
/** A list that the owner signed for a bot. Null when nothing was ever said; one that does not count names nothing. */
function listOf(r: Reader, bot: string, right: 'spaces' | 'tools.allow'): string[] | null {
  const item = findItem(r, 'bot_permission', `${bot}.${right}`);
  if (item === null) return null;
  return botItemCounts(item.key, item.trust) ? strings(item.value) : [];
}
/** What a bot has of which the owner has said nothing. Tools: null is any. */
export const toolsUnset = (bot: string): string[] | null => (bot === FIRST_BOT ? null : []);
export const spacesUnset = (bot: string): string[] => (bot === FIRST_BOT ? [...SPACES] : []);
/**
 * The tools whose effects outside this bot may propose. Null: any, which only the first bot has until the owner gives it a
 * list. Of each, the owner is asked. Any other bot without a list may propose none.
 */
export const toolsOf = (r: Reader, bot: string): string[] | null =>
  listOf(r, bot, 'tools.allow') ?? toolsUnset(bot);

/** A fixed empty list on an automation rules out even the usual owner tools. A handoff has its own root. */
export function automationForbidsTools(r: Reader, run: Run): boolean {
  for (let at: Run | null = run; at !== null; at = at.parentId === undefined ? null : findRun(r, at.parentId))
    if (at.source === 'automation' && at.linkTools?.length === 0) return true;
  return false;
}

export const spacesOf = (r: Reader, bot: string): string[] =>
  (listOf(r, bot, 'spaces') ?? spacesUnset(bot)).filter(isSpace);
/** The one bot that is there for everything: the last that the owner made so, else the first. */
export function primaryOf(r: Reader): string {
  const suffix = '.primary';
  const signed = primaryKeys(r).find((key) => signedItem(r, 'bot_permission', key) === true);
  return signed?.slice(0, -suffix.length) ?? FIRST_BOT;
}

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
/**
 * Whether the text of this space stays on this Mac (R-266). Switching it on needs no signature, so it holds as it
 * stands. Off is what widens: it counts only as the owner signed it.
 */
export function isLocalOnly(r: Reader, space: string): boolean {
  const item = findItem(r, 'thing_setting', `${LOCAL_ONLY}${space}`);
  return item !== null && !(item.value === false && item.trust === 'in_force');
}
