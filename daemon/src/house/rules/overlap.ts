import type { HousePart } from '@xinu/proto';
import type { Target } from '../acts.ts';
import { stateOf } from '../model.ts';
import { listed, together, wouldDo } from '../words.ts';
import { allTargets, partIn } from './reach.ts';
import { whenWordsOf } from './sentence.ts';
import type { HouseRule, HouseWhen, RuleHouse } from './types.ts';
import { isSo } from './when.ts';

/** A rule that is on, as the owner knows it. `starts`: in the words of L19, where that starts it. */
export interface OtherRule {
  id: string;
  name: string;
  rule: HouseRule;
  starts?: string;
  /** It is of a talk that is not for who reads this, so neither its name nor what starts it is told. */
  isHidden?: true;
}
export interface Overlap {
  id: string;
  parts: string[];
  /** "This also sets Hall light, which Evening sets at sunset." */
  words: string;
}

const valuesOf = (rule: HouseRule, h: RuleHouse): Target[] => {
  const except = rule.except ?? [];
  return [...allTargets(rule.do, except, h), ...allTargets(rule.then?.do ?? [], except, h)];
};
/** "when Hall sensor sees motion", "at sunset", "10 minutes before sunset". */
export const startWords = (when: HouseWhen, h: RuleHouse): string => {
  const words = whenWordsOf(when, h);
  return !('sun' in when) ? `when ${words}` : when.offset === 0 ? `at ${words}` : words;
};
const startOf = ({ rule, starts }: OtherRule, h: RuleHouse): string =>
  rule.when === null ? (starts ?? 'at its times') : startWords(rule.when, h);

/** Every other rule that sets something that this one sets (R-482, point 1). */
export function overlaps(rule: HouseRule, others: readonly OtherRule[], h: RuleHouse): Overlap[] {
  const own = new Set(valuesOf(rule, h).map((t) => `${t.part}|${t.ability}`));
  return others.flatMap((other) => {
    const both = valuesOf(other.rule, h).filter((t) => own.has(`${t.part}|${t.ability}`));
    const parts = [...new Set(both.map((t) => t.part))];
    if (parts.length === 0) return [];
    const rows = parts.flatMap((id) => partIn(h, id) ?? []);
    const who =
      other.isHidden === true ? 'another rule sets, too' : `${other.name} sets ${startOf(other, h)}`;
    return [{ id: other.id, parts, words: `This also sets ${together(rows)}, which ${who}.` }];
  });
}

/** What one run would change now: "It would turn off 5 things." */
export function touchWords(rule: HouseRule, h: RuleHouse): string {
  const all = allTargets(rule.do, rule.except ?? [], h).flatMap((t): { t: Target; p: HousePart }[] => {
    const p = partIn(h, t.part);
    const isIt =
      p !== undefined && isSo({ ability: t.ability, is: t.value }, stateOf(p.state, t.ability)?.value);
    return p === undefined || isIt ? [] : [{ t, p }];
  });
  if (all.length === 0) return 'Now it would change nothing: all of it is so already.';
  const alike = Map.groupBy(all, ({ t }) => JSON.stringify([t.ability, t.value]));
  const deeds = [...alike.values()].flatMap((group) => {
    const [first] = group;
    if (first === undefined) return [];
    const words = wouldDo(together(group.map((x) => x.p)), first.t.ability, first.t.value);
    return [`${words[0]?.toLowerCase() ?? ''}${words.slice(1)}`];
  });
  return `It would ${listed(deeds)}.`;
}
