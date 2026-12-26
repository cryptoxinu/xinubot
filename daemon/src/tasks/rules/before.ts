import type { RuleCheck, TaskJson, TaskRule } from '../schema/types.ts';
import { type Doing, type Proposed, doingOf } from './acts.ts';
import { checksOf } from './held.ts';
import { type Progress, stepInFront } from './order.ts';
import { type Place, isAt, placesOf } from './places.ts';

/** A rule of a task of this run. */
export interface HeldRule {
  /** The id of the task. */
  task: string;
  rule: TaskRule;
}
export interface HeldTask {
  json: TaskJson;
  progress: Progress;
}
export type Verdict =
  | { is: 'ok' }
  | ({ is: 'refused' } & HeldRule)
  /** The owner wants the steps in their order, and this one is not over. */
  | { is: 'too_early'; task: string; step: { n: number; text: string }; rule?: TaskRule }
  /** Each of these rules wants a yes of the owner for this very call. */
  | { is: 'asks'; rules: HeldRule[] };

type Says = 'forbids' | 'asks' | 'nothing';
function said(
  c: RuleCheck,
  p: Proposed,
  doing: Doing,
  places: readonly Place[],
  isAsked: (origin: string) => boolean,
): Says {
  const isHere = (origin: string): boolean => places.some((x) => isAt(x, origin));
  switch (c.kind) {
    case 'never_act':
      if (c.act.some((act) => doing.is.includes(act))) return 'forbids';
      // It may be the act that the owner forbade, and code cannot tell.
      return c.act.some((act) => doing.maybe.includes(act)) ? 'asks' : 'nothing';
    case 'ask_before':
      return c.act.some((act) => doing.is.includes(act) || doing.maybe.includes(act)) ? 'asks' : 'nothing';
    case 'never_site':
      return isHere(c.origin) ? 'forbids' : 'nothing';
    case 'ask_site':
      return isHere(c.origin) && !isAsked(c.origin) ? 'asks' : 'nothing';
    case 'only_sites':
      // A service that is connected is no site to look at, and a search opens none.
      return places.some((x) => x.by === 'page' && !c.origins.some((o) => isAt(x, o)))
        ? 'forbids'
        : 'nothing';
    case 'account_at':
      return isHere(c.origin) && p.account !== null && p.account !== c.account ? 'forbids' : 'nothing';
    case 'in_order':
    case 'sources_all':
    case 'codes_all':
    case 'leave_out':
    case 'limit':
    case 'order':
    case 'must_show':
      return 'nothing';
  }
}

/**
 * What the rules of the tasks at work say to one call, whatever the policy says of it. `isAsked`: the owner has said yes
 * in this run to going to this place, where the rule wants to be asked.
 */
export function verdictOf(
  tasks: readonly HeldTask[],
  p: Proposed,
  isAsked: (rule: HeldRule, origin: string) => boolean,
): Verdict {
  const doing = doingOf(p);
  const asks: HeldRule[] = [];
  for (const { json } of tasks) {
    const places = placesOf(p, json.sources);
    for (const rule of json.rules) {
      const held = { task: json.id, rule };
      const all = checksOf(rule, json.sources).map((c) =>
        said(c, p, doing, places, (origin) => isAsked(held, origin)),
      );
      if (all.includes('forbids')) return { is: 'refused', ...held };
      if (all.includes('asks')) asks.push(held);
    }
  }
  for (const { json, progress } of tasks) {
    const step = stepInFront(json, progress, p);
    if (step === null) continue;
    const rule = json.rules.find((r) => r.check?.kind === 'in_order');
    const { n, text } = step;
    return { is: 'too_early', task: json.id, step: { n, text }, ...(rule === undefined ? {} : { rule }) };
  }
  return asks.length === 0 ? { is: 'ok' } : { is: 'asks', rules: asks };
}
