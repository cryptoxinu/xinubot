import type { HousePart, JsonObject } from '@xinu/proto';
import type { JSONSchema } from '../../models/types.ts';
import { argsFault } from '../../tools/schema.ts';
import { hasChoice } from '../classes.ts';
import { isAct, isObject, isPassing, isTold } from '../model.ts';
import { isNeverOpened, notByProgram, refusal, sayWhat, showsOnly, tryFirst } from '../words.ts';
import { allTargets, can, groupIn, isGuarded, partIn, targetsOf } from './reach.ts';
import {
  ACTS,
  CONDS,
  type Cond,
  EVERYTHING,
  type HouseRule,
  type HouseWhen,
  RULE,
  type Read,
  type RuleAct,
  type RuleHouse,
  type Sensed,
  type Stands,
  THEN,
  WHENS,
  isYes,
  memberOf,
} from './types.ts';

/** What is wrong with a rule. `refused`: no other form of it would do, so the owner is told and the model is not asked again. */
export interface Fault {
  field: string;
  what: string;
  /** The form of the part that is wrong. */
  schema?: JSONSchema;
  refused?: true;
}

export const NO_PLACE =
  'The sun needs a place. Ask the owner once in which town the house is, and keep it with op place.';
export const NO_STEP =
  'a rule sets a speaker to a volume, not a step louder or quieter: say {volume: 0 to 100}, and ask the owner which when nobody knows';
/** R-478, point 4. */
export const ONLY_ON_ARRIVAL = 'A routine can unlock only when you arrive.';
export const OPENS_ON_ARRIVAL = 'A routine can do this only when you arrive.';

const fault = (field: string, what: string, schema?: JSONSchema): Fault => ({
  ...{ field, what },
  ...(schema === undefined ? {} : { schema }),
});
const noPart = (field: string): Fault => fault(field, 'no such part in the house; read it for its ids');

/** The members of a union have one name each that no other has, so what is wrong is told of the one that was meant. */
function member(of: Readonly<Record<string, JSONSchema>>, v: unknown, field: string): Fault | null {
  const name = memberOf(of, v);
  const schema = name === null ? undefined : of[name];
  if (schema === undefined)
    return fault(field, `${field} has one of ${Object.keys(of).join(', ')}`, { anyOf: Object.values(of) });
  const wrong = argsFault(schema, v);
  return wrong === null ? null : fault(field, wrong, schema);
}

/** Whether what came is a rule at all. After this its types hold. */
function shapeFaults(v: unknown): Fault[] {
  const wrong = argsFault(RULE, v);
  if (wrong !== null) return [fault('rule', wrong, RULE)];
  const rule = v as { when: unknown; onlyIf?: unknown[]; do: unknown[]; then?: unknown };
  const found: (Fault | null)[] = [
    rule.when === null ? null : member(WHENS, rule.when, 'when'),
    ...(rule.onlyIf ?? []).map((c, i) => member(CONDS, c, `onlyIf.${i}`)),
    ...rule.do.map((a, i) => member(ACTS, a, `do.${i}`)),
  ];
  if (rule.then !== undefined) {
    const own = argsFault(THEN, rule.then);
    const then = rule.then as { after?: number; at?: string; do: unknown[] };
    if (own !== null) found.push(fault('then', own, THEN));
    else if ((then.after === undefined) === (then.at === undefined))
      found.push(fault('then', 'a later step has either after or at', THEN));
    else found.push(...then.do.map((a, i) => member(ACTS, a, `then.do.${i}`)));
  }
  return found.filter((f) => f !== null);
}

const readsOf = (p: HousePart): string[] =>
  p.state.flatMap((s) =>
    s.ability === 'sensor' || s.ability === 'energy' ? Object.keys((s.value ?? {}) as JsonObject) : [],
  );
const tells = (p: HousePart, what: Read): boolean => {
  if (!p.abilities.includes(what === 'watts' ? 'energy' : 'sensor')) return false;
  // One that has not said a word yet may still say this.
  return (
    !p.state.some((s) => s.ability === (what === 'watts' ? 'energy' : 'sensor')) || readsOf(p).includes(what)
  );
};

function sensed(s: Sensed, field: string, h: RuleHouse, schema: JSONSchema | undefined): Fault[] {
  const p = partIn(h, s.sensor);
  if (p === undefined) return [noPart(`${field}.sensor`)];
  if (!tells(p, s.what)) return [fault(`${field}.what`, `${p.name} does not tell ${s.what}`)];
  if (isYes(s.what)) {
    const isPlain = s.op === undefined && (s.value === undefined || typeof s.value === 'boolean');
    return isPlain ? [] : [fault(field, `${s.what} is true or false, with no op`, schema)];
  }
  const isLine = s.op !== undefined && typeof s.value === 'number';
  return isLine ? [] : [fault(field, `${s.what} needs op and a whole number as value`, schema)];
}
function stands(s: Stands, field: string, h: RuleHouse): Fault[] {
  const p = partIn(h, s.state);
  if (p === undefined) return [noPart(`${field}.state`)];
  const isKnown = p.abilities.includes(s.ability) && !['sensor', 'energy', 'camera'].includes(s.ability);
  if (!isKnown) return [fault(`${field}.ability`, `${p.name} has no state for ${s.ability}`)];
  const isIt =
    (s.ability === 'cover' && s.is === 'open') ||
    (s.is !== null && isTold(s.ability, s.is)) ||
    (isAct(s.ability, s.is, p.limits) && !isPassing(s.ability, s.is));
  return isIt ? [] : [fault(`${field}.is`, `${p.name} is never that for ${s.ability}`)];
}

function whenFaults(w: HouseWhen, h: RuleHouse): Fault[] {
  if ('sun' in w) return h.place === null ? [fault('when', NO_PLACE)] : [];
  if ('presence' in w) return [];
  if ('sensor' in w) return sensed(w, 'when', h, WHENS['sensor']);
  if ('state' in w) return stands(w, 'when', h);
  if ('scene' in w)
    return groupIn(h, w.scene)?.kind === 'scene' ? [] : [fault('when.scene', 'no such scene in the house')];
  const p = partIn(h, w.button);
  if (p === undefined) return [noPart('when.button')];
  return p.abilities.includes('sensor') ? [] : [fault('when.button', `${p.name} has no button`)];
}
function condFaults(c: Cond, field: string, h: RuleHouse): Fault[] {
  if ('between' in c)
    return c.between[0] === c.between[1]
      ? [fault(field, 'the two times are the same', CONDS['between'])]
      : [];
  if ('sun' in c) return h.place === null ? [fault(field, NO_PLACE)] : [];
  if ('home' in c) return [];
  return 'sensor' in c ? sensed(c, field, h, CONDS['sensor']) : stands(c, field, h);
}

function actFaults(a: RuleAct, field: string, rule: HouseRule, h: RuleHouse): Fault[] {
  const { except = [] } = rule;
  if (a.scene !== undefined) {
    const scene = groupIn(h, a.scene);
    if (scene?.kind !== 'scene') return [fault(`${field}.scene`, 'no such scene in the house')];
    const guarded = scene.members.flatMap((m) =>
      (m.set ?? []).flatMap((s) => {
        const p = partIn(h, m.part);
        return p !== undefined && isGuarded(p, s.ability, s.value) ? [refused(p, field, rule, s.value)] : [];
      }),
    );
    return guarded.slice(0, 1);
  }
  const { ability, value } = a;
  if (ability === undefined || value === undefined) return [fault(field, 'an act has ability and value')];
  // A rule asks again when nobody answers. A step whose answer got lost would then be two, and louder each time.
  if (ability === 'media' && isObject(value) && value['step'] !== undefined)
    return [fault(`${field}.value`, NO_STEP)];
  if (a.part !== undefined) {
    const p = partIn(h, a.part);
    if (p === undefined) return [noPart(`${field}.part`)];
    if (except.includes(a.part)) return [fault('except', `${p.name} is set and left out at once`)];
    if (p.limits.tellsOnly?.includes(ability) === true)
      return [{ ...fault(field, showsOnly(p.kind)), refused: true }];
    if (!p.abilities.includes(ability) || !isAct(ability, value, p.limits))
      return [fault(field, `a ${p.kind} takes no such value for ${ability}`)];
    if (p.limits.unsaid === true) return [{ ...fault(field, sayWhat(p.name)), refused: true }];
    if (isGuarded(p, ability, value)) return opens(p, field, rule);
    return p.untried === true ? [{ ...fault(field, tryFirst(p.name)), refused: true }] : [];
  }
  if (a.group !== EVERYTHING) {
    const group = groupIn(h, a.group ?? '');
    if (group?.kind !== 'group')
      return [fault(`${field}.group`, 'no such group in the house, and not "everything"')];
    const guarded = group.members
      .flatMap((m) => partIn(h, m.part) ?? [])
      .find((p) => !except.includes(p.id) && can(p, ability, value) && isGuarded(p, ability, value));
    if (guarded !== undefined) return [refused(guarded, field, rule, value)];
  }
  return targetsOf(a, except, h).length === 0 ? [fault(field, 'nothing in it can be set to that')] : [];
}
const isArrival = ({ when }: HouseRule): boolean =>
  when !== null && 'presence' in when && when.presence === 'i_arrive';
/** What opens as one of many: a scene or a group never holds it (rule 62). */
function refused(p: HousePart, field: string, rule: HouseRule, value: unknown): Fault {
  const isUnlock = p.kind === 'lock' && value !== 'locked';
  return { field, what: isUnlock && !isArrival(rule) ? ONLY_ON_ARRIVAL : refusal(p.kind), refused: true };
}
/**
 * One thing by its name is opened by a rule in one case (R-478, point 4): the owner arrives, and has signed that rule. Not
 * by its later step, when that arrival is long over.
 */
function opens(p: HousePart, field: string, rule: HouseRule): Fault[] {
  const no = (what: string): Fault[] => [{ field, what, refused: true }];
  if (p.built === true) return no(notByProgram(p.name));
  if (!hasChoice(p)) return no(refusal(p.kind));
  if (!isArrival(rule) || !field.startsWith('do.'))
    return no(p.kind === 'lock' ? ONLY_ON_ARRIVAL : OPENS_ON_ARRIVAL);
  return p.choice === 'never' ? no(isNeverOpened(p.name)) : [];
}

/** What is wrong with it, or nothing. Every part is there, every act fits its part, and none opens what it may not (R-479). */
export function checkRule(v: unknown, h: RuleHouse): Fault[] {
  const shape = shapeFaults(v);
  if (shape.length > 0) return shape;
  const rule = v as HouseRule;
  const { except = [], then } = rule;
  const found = [
    ...(rule.when === null ? [] : whenFaults(rule.when, h)),
    ...(rule.onlyIf ?? []).flatMap((c, i) => condFaults(c, `onlyIf.${i}`, h)),
    ...except.flatMap((id) => (partIn(h, id) === undefined ? [noPart('except')] : [])),
    ...rule.do.flatMap((a, i) => actFaults(a, `do.${i}`, rule, h)),
    ...(then?.do ?? []).flatMap((a, i) => actFaults(a, `then.do.${i}`, rule, h)),
    ...(then?.at !== undefined && h.place === null ? [fault('then.at', NO_PLACE)] : []),
  ];
  if (found.length === 0 && allTargets(rule.do, except, h).length === 0)
    found.push(fault('do', 'it would set nothing'));
  return found;
}

const said = <T extends HouseWhen | Cond>(m: T): T =>
  'sensor' in m && isYes(m.what) && m.value === undefined ? { ...m, value: true } : m;
/** One way to write each rule: what was left to be understood is said, so that the sentence says it too. */
export function plainRule(rule: HouseRule): HouseRule {
  return {
    ...rule,
    when: rule.when === null ? null : said(rule.when),
    ...(rule.onlyIf === undefined ? {} : { onlyIf: rule.onlyIf.map(said) }),
  };
}
