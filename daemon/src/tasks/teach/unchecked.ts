import { checksOf } from '../rules/held.ts';
import type { TaskJson, TaskRule, TaskSource } from '../schema/types.ts';
import { saysNo } from './bans.ts';
import { stricterThan } from './change.ts';
import { type Unclear, openLimits, unclearIn, wantsAsking, withLimitOf } from './checks.ts';
import type { Doubted } from './proposal.ts';
import { listed } from './receipt.ts';
import { voiced } from './voice.ts';

/** A rule with a limit that code does not check. */
export interface Unchecked {
  /** The rule as it is quoted on a card. */
  rule: string;
  /** That it is not checked, and why, as one line. */
  what: string;
  /** Where the limit can be read two ways: what each of them is. */
  readings?: Unclear['readings'];
  /** A ban that is not for always: the owner is asked first. */
  isAsked?: true;
}
const quoted = (words: string, max: number): string => {
  const said = voiced(words)
    .replace(/\s+/gu, ' ')
    .replace(/[\s.!]+$/u, '');
  return said.length <= max ? said : `${said.slice(0, max - 1)}…`;
};

/** Before what the owner is asked for a ban that is not for always. Null: it is for always, or asking is what they said. */
function askedFirst(r: TaskRule, sources: readonly TaskSource[]): string | null {
  if (!saysNo(r.words) || wantsAsking(r.words)) return null;
  const checks = checksOf(r, sources);
  const acts = checks.flatMap((c) => (c.kind === 'ask_before' ? c.act : []));
  const goes = checks.some((c) => c.kind === 'ask_site') ? ['go there'] : [];
  const all = [...acts, ...goes];
  return all.length === 0 ? null : `before I ${listed(all).replace(/ and (?=[^,]*$)/u, ' or ')}`;
}

/** The rules that came with a change and that hold a limit which no code checks, or a ban that makes the bot ask. */
export const uncheckedIn = (was: TaskJson | null, is: TaskJson): Unchecked[] =>
  is.rules
    .filter((r) => was?.rules.some((x) => x.words === r.words) !== true)
    .flatMap((r): Unchecked[] => {
      const { limits, isOfPlace } = openLimits(r, is.sources);
      const rule = quoted(r.words, 120);
      const asked = askedFirst(r, is.sources);
      if (asked !== null) {
        const what = `"${rule}" does not hold always and everywhere, so I ask you each time ${asked}.`;
        const beside = `In "${rule}" the limit of ${listed(limits)} is not checked automatically.`;
        return [{ rule, what, isAsked: true }, ...(limits.length === 0 ? [] : [{ rule, what: beside }])];
      }
      if (limits.length === 0) return [];
      const readings = unclearIn(r.words, is.sources)?.readings;
      if (readings !== undefined)
        return [
          { rule, readings, what: `"${rule}" can be read two ways, so it is not checked automatically.` },
        ];
      const [one, holds] = limits.length === 1 ? ['limit', 'is'] : ['limits', 'are'];
      const what =
        r.check !== undefined
          ? `In "${rule}" the ${one} of ${listed(limits)} ${holds} not checked automatically.`
          : limits.length > 1
            ? `"${rule}" has more than one limit, so it is not checked automatically.`
            : isOfPlace
              ? `"${rule}" holds for one place, so it is not checked automatically.`
              : `"${rule}" is not checked automatically: I go by your words.`;
      return [{ rule, what }];
    });

const MOST_NAMED = 3;
const line = (what: string, say?: string): Doubted => ({
  ...{ what, isLine: true },
  ...(say === undefined ? {} : { say }),
});
/** The older rules that are stricter than what was said now, each with the words that change it in one step. */
export const stricterIn = (was: TaskJson, is: TaskJson): Doubted[] =>
  stricterThan(was, is).map(({ old, now }) => {
    const next = withLimitOf(old, now, is.sources);
    const what = `"${quoted(old.words, 90)}" is stricter and still stands.`;
    return next === null ? line(what) : line(`${what} Change it to "${quoted(next, 90)}"?`, next);
  });
/** All of them in so many lines, however many they are: none goes without being said. */
export function linesOf(unchecked: readonly Unchecked[], room: number): Doubted[] {
  if (unchecked.length === 0) return [];
  const [twoWays, ...more] = unchecked.filter((x) => x.readings !== undefined);
  const [least, most] = twoWays?.readings ?? [];
  const others = unchecked.filter((x) => x !== twoWays);
  if (
    twoWays !== undefined &&
    least !== undefined &&
    most !== undefined &&
    more.length === 0 &&
    room >= (others.length === 0 ? 2 : 3)
  ) {
    const first = `${least.say.charAt(0).toUpperCase()}${least.say.slice(1)}`;
    return [
      line(`${twoWays.what} ${first}?`, least.say),
      line(`Or ${most.say}?`, most.say),
      ...linesOf(others, room - 2),
    ];
  }
  if (unchecked.length <= room) return unchecked.map((x) => line(x.what));
  const together = (what: string, all: readonly Unchecked[]): Doubted[] => {
    if (all.length === 0) return [];
    const named = all.slice(0, MOST_NAMED).map((x) => `"${quoted(x.rule, 60)}"`);
    const rest = all.length - named.length;
    return [line(`${what}: ${listed(rest > 0 ? [...named, `${rest} more`] : named)}.`)];
  };
  return [
    ...together(
      'These limits are not checked automatically',
      unchecked.filter((x) => x.isAsked !== true),
    ),
    ...together(
      'I ask you each time before I do what these rules are about',
      unchecked.filter((x) => x.isAsked === true),
    ),
  ];
}
