import type { HousePart } from '@xinu/proto';
import type { Target } from '../acts.ts';
import { classOf, classOfPart } from '../classes.ts';
import { type Ability, type Value, isAct } from '../model.ts';
import { EVERYTHING, type HouseRule, type RuleAct, type RuleHouse } from './types.ts';

/** What the rows say a rule may set now. A part that is gone, or that may not be set by a rule, is not among them. */

export const partIn = (h: Pick<RuleHouse, 'parts'>, id: string): HousePart | undefined =>
  h.parts.find((p) => p.id === id);
export const groupIn = (h: Pick<RuleHouse, 'groups'>, id: string) => h.groups.find((g) => g.id === id);

export const can = (p: HousePart, ability: Ability, value: Value): boolean =>
  p.abilities.includes(ability) &&
  p.limits.tellsOnly?.includes(ability) !== true &&
  isAct(ability, value, p.limits);
export const isGuarded = (p: HousePart, ability: Ability, value: Value): boolean =>
  classOf(p.kind, ability, value, p.limits) === 'guarded';

/** What this rule opens, or lets heat, by naming the thing itself. Nothing else can stand in a rule (R-478, point 4). */
export const openedBy = (rule: HouseRule, h: Pick<RuleHouse, 'parts'>): HousePart[] =>
  openings(rule, h).flatMap(({ part }) => partIn(h, part) ?? []);
/** The same, with what it is set to. */
export function openings({ do: first, then }: HouseRule, h: Pick<RuleHouse, 'parts'>): Target[] {
  return [...first, ...(then?.do ?? [])].flatMap(({ part, ability, value }) => {
    if (part === undefined || ability === undefined || value === undefined) return [];
    const p = partIn(h, part);
    return p !== undefined && isGuarded(p, ability, value) ? [{ part, ability, value }] : [];
  });
}

/** "Everything" never holds a thing whose plain use needs a signature, nor one that he wants left alone (R-475, point 3). */
function isAmongMany(p: HousePart, ability: Ability, value: Value, isEverything: boolean): boolean {
  if (p.leaveAlone || p.untried === true || !can(p, ability, value) || isGuarded(p, ability, value))
    return false;
  return !isEverything || ability === 'lock' || classOfPart(p.kind, p.limits) !== 'guarded';
}

export function targetsOf(act: RuleAct, except: readonly string[], h: RuleHouse): Target[] {
  const { part, group, scene, ability, value } = act;
  if (scene !== undefined)
    return (groupIn(h, scene)?.members ?? [])
      .filter((m) => !except.includes(m.part))
      .flatMap((m) =>
        (m.set ?? []).flatMap((s): Target[] => {
          const p = partIn(h, m.part);
          const isOne = p !== undefined && can(p, s.ability, s.value) && !isGuarded(p, s.ability, s.value);
          return isOne ? [{ part: m.part, ability: s.ability, value: s.value }] : [];
        }),
      );
  if (ability === undefined || value === undefined) return [];
  if (part !== undefined) {
    const p = partIn(h, part);
    return p !== undefined && can(p, ability, value) ? [{ part, ability, value }] : [];
  }
  const isEverything = group === EVERYTHING;
  // "Everything" is all of the house of the server: a rule of this home does not go through another one.
  const members = isEverything
    ? h.parts.filter((p) => p.home === undefined)
    : (groupIn(h, group ?? '')?.members ?? []).flatMap((m) => partIn(h, m.part) ?? []);
  return members
    .filter((p) => !except.includes(p.id) && isAmongMany(p, ability, value, isEverything))
    .map((p) => ({ part: p.id, ability, value }));
}
/** Of several acts on one value the last one counts. */
export function allTargets(acts: readonly RuleAct[], except: readonly string[], h: RuleHouse): Target[] {
  const all = acts.flatMap((a) => targetsOf(a, except, h));
  return [...new Map(all.map((t) => [`${t.part}|${t.ability}`, t])).values()];
}

/** Each part that a rule names, or that a group in it holds now. */
export function partsOf(rule: HouseRule, h: RuleHouse): string[] {
  const { when, onlyIf = [], except = [] } = rule;
  const watched = [when, ...onlyIf].flatMap((w) => {
    if (w === null) return [];
    return 'sensor' in w ? [w.sensor] : 'state' in w ? [w.state] : 'button' in w ? [w.button] : [];
  });
  const acts = [...rule.do, ...(rule.then?.do ?? [])];
  return [...new Set([...watched, ...allTargets(acts, except, h).map((t) => t.part)])];
}
