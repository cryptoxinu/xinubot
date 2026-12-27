import type { Reader } from '../../engine/rows.ts';
import { modeOf, names, toolsOf } from '../../policy/settings.ts';
import type { Tool } from '../../tools/types.ts';
import { findCollection, maySee } from '../../trackers/rows.ts';
import { IDEAS } from './ideas.ts';

export function usableTools(
  r: Reader,
  bot: string,
  space: string,
  tools: readonly Tool[],
  wanted: readonly string[],
): string[] {
  const own = toolsOf(r, bot);
  return wanted.filter((name) => {
    const [tool = '', op = ''] = name.split('.');
    if (tools.find((t) => t.name === tool)?.operations[op] === undefined) return false;
    if (own !== null && !names(own, tool, op)) return false;
    if (tool !== 'mail' && tool !== 'calendar') return true;
    return (
      r
        .prepare("SELECT 1 FROM accounts WHERE kind = ? AND space = ? AND state = 'ok' AND paused = 0")
        .get([tool, space]) !== undefined
    );
  });
}

/** The tracker and the available mailboxes can change while the sheet waits for a signature. */
export function canRunReceipts(r: Reader, bot: string, space: string, tools: readonly Tool[]): boolean {
  if (modeOf(r, bot) === 'read_only') return false;
  const c = findCollection(r, space, 'receipts');
  // The first write creates the tracker with this bot among its writers.
  if (c !== null && (!maySee(r, c, bot) || !c.schema.writers.includes(bot))) return false;
  const needs = IDEAS.find((i) => i.id === 'receipts')?.needs;
  return needs !== undefined && usableTools(r, bot, space, tools, needs).length === needs.length;
}
