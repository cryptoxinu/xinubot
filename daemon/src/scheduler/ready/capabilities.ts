import type { Reader } from '../../engine/rows.ts';
import { modeOf, names, toolsOf } from '../../policy/settings.ts';
import type { Tool } from '../../tools/types.ts';
import { findCollection, maySee } from '../../trackers/rows.ts';
import type { Automation } from '../automation.ts';
import { IDEAS, type Idea, isStarter } from './ideas.ts';

/** Tools that are named like the kind of account without which they can do nothing. */
const ACCOUNT_TOOLS: ReadonlySet<string> = new Set(['mail', 'calendar', 'slack']);
const accountsAtWork = (r: Reader, kind: string, space: string): number =>
  Number(
    r
      .prepare(
        "SELECT count(*) AS n FROM accounts WHERE kind = ? AND space = ? AND state = 'ok' AND paused = 0",
      )
      .get([kind, space])?.['n'],
  );

export function usableTools(
  r: Reader,
  bot: string,
  space: string,
  tools: readonly Tool[],
  wanted: readonly string[],
  allowed?: readonly string[],
): string[] {
  const own = toolsOf(r, bot);
  return wanted.filter((name) => {
    const [tool = '', op = ''] = name.split('.');
    if (tools.find((t) => t.name === tool)?.operations[op] === undefined) return false;
    if (own !== null && !names(own, tool, op)) return false;
    if (allowed !== undefined && !names(allowed, tool, op)) return false;
    return !ACCOUNT_TOOLS.has(tool) || accountsAtWork(r, tool, space) > 0;
  });
}

/** Optional tools on the sheet may go away without stopping the work. */
export function canRunIdea(
  r: Reader,
  bot: string,
  space: string,
  tools: readonly Tool[],
  { id, needs = [] }: Idea,
  allowed?: readonly string[],
): boolean {
  if (needs.length > 0 && usableTools(r, bot, space, tools, needs, allowed).length !== needs.length)
    return false;
  // Its check names no account, so that a new sign-in needs no new signature. Of several it could not tell which is meant.
  if (id === 'slack-digest') return accountsAtWork(r, 'slack', space) === 1;
  if (id !== 'receipts') return true;
  if (modeOf(r, bot) === 'read_only') return false;
  const c = findCollection(r, space, 'receipts');
  // The first write creates the tracker with this bot among its writers.
  return c === null || (maySee(r, c, bot) && c.schema.writers.includes(bot));
}

export type TemplateRefusal = 'receipt_access' | 'template_access';

/** A cron names no account, and neither account availability nor tracker writers enter its digest. */
export function templateProblem(
  r: Reader,
  bot: string,
  a: Automation,
  tools: () => readonly Tool[],
): TemplateRefusal | null {
  if (a.provenance !== 'template') return null;
  const idea = IDEAS.find(({ id, many }) =>
    many === true
      ? a.slug.startsWith(`${id}-`)
      : a.slug === id || (isStarter(id) && a.slug === `ready-${id}`),
  );
  if (idea?.needs === undefined || canRunIdea(r, bot, a.delivery.space, tools(), idea, a.tools)) return null;
  return idea.id === 'receipts' ? 'receipt_access' : 'template_access';
}
