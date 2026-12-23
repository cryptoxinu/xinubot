import { type Reader, policyItem } from '../engine/rows.ts';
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
    const value = policyItem(r, 'thing_setting', `${key}/${name}`);
    if (value === undefined) continue;
    // Nobody knows what an unreadable setting was meant to say.
    return isSetting(value) ? value : 'block';
  }
  return 'allow';
}

/** The tools whose effects outside this bot may propose; null for a bot without such an item. */
export function toolsOf(r: Reader, bot: string): string[] | null {
  const value = policyItem(r, 'bot_permission', `${bot}.tools.allow`);
  if (value === undefined) return null;
  return Array.isArray(value) ? value.filter((x) => typeof x === 'string') : [];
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

/** Accepted risk 20: whether a key of the Mac that runs Xinu Host counts (rule 28). Unset is no. */
export const hostMayApprove = (r: Reader): boolean =>
  policyItem(r, 'thing_setting', 'mac_approval_on_host') === 'allow';
