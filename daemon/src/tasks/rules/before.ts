import type { Act, RuleCheck, TaskJson, TaskRule } from '../schema/types.ts';
import { type Doing, type Proposed, doingOf } from './acts.ts';
import { checksOf } from './held.ts';
import { stepInFront } from './order.ts';
import { type Place, isAt, placesOf } from './places.ts';
import { type Reached, doneMaybe, progressOf } from './progress.ts';

/** A rule of a task of this run. */
export interface HeldRule {
  /** The id of the task. */
  task: string;
  rule: TaskRule;
}
export interface HeldTask {
  json: TaskJson;
  /** Without it nobody knows how far the steps are, and their order holds up nothing. */
  reached?: Reached;
  /**
   * The run goes on after the one that did this task: "book the second one". What the owner says there may be about
   * something else, so a rule forbids nothing more. It asks, before an act and once for each place that it names.
   */
  isLater?: true;
}
/** `origins`: the places that want a yes once in a run. `each`: this very call wants one, whatever was said before. */
export interface AskingRule extends HeldRule {
  origins: string[];
  each: boolean;
  /** Why it wants one, where code cannot tell whether the call is this act. */
  unsure?: Act;
}
export type Verdict =
  | { is: 'ok' }
  | ({ is: 'refused' } & HeldRule)
  /** The owner wants the steps in their order, and this one is not over. */
  | { is: 'too_early'; task: string; step: { n: number; text: string } }
  /** This act may be done already, and nobody knows. */
  | { is: 'maybe_done'; task: string; step: { n: number; text: string } }
  /** Each of these rules wants a yes of the owner for this very call. */
  | { is: 'asks'; rules: AskingRule[] };

type Says = 'forbids' | 'asks' | 'asks_once' | 'nothing';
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
      return isHere(c.origin) && !isAsked(c.origin) ? 'asks_once' : 'nothing';
    case 'only_sites':
      // A service that is connected is no site to look at, a search opens none, and a page may need the frames it has.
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

/** The act that a rule speaks of and that this call may be, where none is certain. */
function unsureOf(checks: readonly RuleCheck[], doing: Doing): Act | undefined {
  const acts = checks.flatMap((c) => (c.kind === 'never_act' || c.kind === 'ask_before' ? c.act : []));
  return acts.some((act) => doing.is.includes(act))
    ? undefined
    : acts.find((act) => doing.maybe.includes(act));
}

/** What a check still says once the run of its task is over. */
const softened = (c: RuleCheck): RuleCheck | null =>
  c.kind === 'never_act'
    ? { kind: 'ask_before', act: c.act }
    : c.kind === 'never_site'
      ? { kind: 'ask_site', origin: c.origin }
      : c.kind === 'only_sites'
        ? null
        : c;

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
  const asks: AskingRule[] = [];
  for (const { json, isLater } of tasks) {
    const places = placesOf(p, json.sources);
    for (const rule of json.rules) {
      const held = { task: json.id, rule };
      const checks = checksOf(rule, json.sources).flatMap((c) =>
        isLater === true ? (softened(c) ?? []) : c,
      );
      const all = checks.map((c) => ({ c, says: said(c, p, doing, places, (at) => isAsked(held, at)) }));
      if (isLater !== true && all.some((x) => x.says === 'forbids')) return { is: 'refused', ...held };
      const origins = all.flatMap(({ c, says }) =>
        says === 'asks_once' && c.kind === 'ask_site' ? [c.origin] : [],
      );
      const each = all.some((x) => x.says === 'asks' || x.says === 'forbids');
      const unsure = each ? unsureOf(checks, doing) : undefined;
      if (each || origins.length > 0)
        asks.push({ ...held, origins, each, ...(unsure === undefined ? {} : { unsure }) });
    }
  }
  for (const { json, reached } of tasks) {
    if (reached === undefined) continue;
    const first = stepInFront(json, progressOf(json, reached), p);
    if (first !== null) return { is: 'too_early', task: json.id, step: { n: first.n, text: first.text } };
    const again = doneMaybe(json, reached, p);
    if (again !== null) return { is: 'maybe_done', task: json.id, step: { n: again.n, text: again.text } };
  }
  return asks.length === 0 ? { is: 'ok' } : { is: 'asks', rules: asks };
}
