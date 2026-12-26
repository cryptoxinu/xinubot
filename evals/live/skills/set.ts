// Whether a real model finds the right skill for the sentences of a kept set, with the index and the hint that ship.
import { readFileSync } from 'node:fs';
import { systemClock } from '../../../daemon/src/clock.ts';
import type { ModelInfo } from '../../../daemon/src/models/types.ts';
import { builtinSkills } from '../../../daemon/src/skills/disk-source.ts';
import { type Findable, type Finding, findSkills } from '../../../daemon/src/skills/find.ts';
import { INDEX_TOKENS } from '../../../daemon/src/skills/index-text.ts';
import { nearness } from '../../../daemon/src/skills/similar.ts';
import type { Load } from '../../src/live.ts';
import { realEmbedder } from '../../memory/embedder.ts';
import type { LiveLab } from '../models/lab.ts';
import { type FindReport, type Said, askAll, notAsked, setting, table } from './find.ts';
import { type KeptSet, type Part, kindOf, partsOf, ready } from './meaning.ts';
import { textTokens, toolTokens } from '../../../daemon/src/prompt/estimate.ts';

/** With the thinking before it at a low effort. */
const ANSWER = 300;

export interface SetPlan {
  ownSkills: readonly Findable[];
  parts: readonly { name: string; said: readonly Said[] }[];
  /** Wishes for a skill that is off, which nothing can find. */
  left: number;
  room: number;
}
export async function planOfSet(set: KeptSet, room = INDEX_TOKENS): Promise<SetPlan> {
  const [, ...parts] = await partsOf(set);
  const own = new Set(set.skills.map((s) => s.name));
  const skills = parts[0]?.skills ?? [];
  const there = new Set(skills.map((s) => s.name));
  const said = (p: Part): Said[] =>
    p.said.flatMap(([say, find]) => (find === null || there.has(find) ? [{ say, find }] : []));
  const kept = parts.map((p) => ({ name: p.name, said: said(p) }));
  const all = (of: readonly { said: readonly unknown[] }[]): number =>
    of.reduce((n, p) => n + p.said.length, 0);
  return {
    ownSkills: skills.filter((s) => own.has(s.name)),
    ...{ parts: kept, left: all(parts) - all(kept), room },
  };
}

const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
function isSet(v: unknown): v is KeptSet {
  const { everyday, skills, shipped } = (v ?? {}) as Partial<Record<keyof KeptSet, unknown>>;
  const isSkill = (s: unknown): boolean => {
    const { name, line, when, notFor, means, near } = (s ?? {}) as Record<string, unknown>;
    return isTexts([name, line, when]) && [notFor, means, near].every(isTexts);
  };
  return (
    isTexts(everyday) &&
    Array.isArray(skills) &&
    skills.every(isSkill) &&
    typeof shipped === 'object' &&
    shipped !== null &&
    Object.values(shipped).every(isTexts)
  );
}
/** What is wrong with the file is said without its text, which the message of the parser would quote. */
export function readSet(file: string): KeptSet {
  const text = readFileSync(file, 'utf8');
  if (text.trim() === '') throw new Error('the set is empty; in `live.yml` it is the secret XINU_SKILLS_SET');
  let set: unknown;
  try {
    set = JSON.parse(text);
  } catch {
    throw new Error('the set is not JSON');
  }
  if (!isSet(set)) throw new Error('the set does not have the form {everyday, skills, shipped}');
  return set;
}
/** For all that works with the sentences: an error of it gives its kind, since its message could quote one. */
export const wordless = <T>(what: string, made: Promise<T>): Promise<T> =>
  made.catch((e: unknown) => {
    throw new Error(`${what}: ${kindOf(e)}`);
  });

/** As many sentences as the set has that the desk keeps, so that a run is planned without it. */
const KEPT = { everyday: 101, skills: 30, means: 3, near: 2, shipped: 7 };
export async function keptSetLoad(): Promise<Load> {
  const say = (n: number): string[] =>
    Array<string>(n).fill('please see to one of the things that wait here');
  const line = 'Looks through the offers of the week and says which of them are worth a visit, and why.';
  const skills = Array.from({ length: KEPT.skills }, (_, i) => ({
    ...{ name: `some-skill-${i}`, line, when: `number ${i} of the offers`, notFor: ['the weather'] },
    ...{ means: say(KEPT.means), near: say(KEPT.near) },
  }));
  const ours = (await builtinSkills().list()).map((s) => [s.name, say(KEPT.shipped)] as const);
  return loadOfSet(
    await planOfSet({ everyday: say(KEPT.everyday), skills, shipped: Object.fromEntries(ours) }),
  );
}

/** One request for each sentence. All begin with the same prefix, which the first leaves in the cache. */
export async function loadOfSet({ ownSkills, parts, room }: SetPlan): Promise<Load & { index: number }> {
  const { prefix, beside } = await setting(ownSkills, { room });
  const fixed = toolTokens(prefix.tools) + prefix.system.reduce((n, s) => n + textTokens(s.text), 0);
  const said = parts.flatMap((p) => p.said);
  return {
    ...{ requests: said.length, cachedRead: (said.length - 1) * fixed, cacheWrite: fixed },
    input: said.reduce((n, s) => n + textTokens(beside(s.say)) + textTokens(s.say), 0),
    ...{ output: said.length * ANSWER, index: prefix.tokens.skills },
  };
}

/** What stands beside each sentence when the model of meaning is awake. */
export async function hintsOf(
  { ownSkills, parts }: SetPlan,
  set: KeptSet,
  embedder: string,
): Promise<Map<string, Finding[]>> {
  const clean: (() => unknown)[] = [];
  const t = { after: (fn: unknown) => void clean.push(fn as () => unknown) };
  try {
    const real = await realEmbedder(t, embedder);
    const all = await partsOf(set);
    const similar = await ready({ embed: (x) => real.embed(x), wake: () => undefined, model: 1 }, all);
    const skills = all[1]?.skills ?? ownSkills;
    const failed = (e: unknown): never => {
      throw e;
    };
    const found = new Map<string, Finding[]>();
    for (const { say } of parts.flatMap((p) => p.said))
      found.set(
        say,
        findSkills(say, skills, await nearness({ similar, clock: systemClock, failed }, say, skills)),
      );
    return found;
  } finally {
    for (const fn of clean.reverse()) await fn();
  }
}

export type SetReport = readonly FindReport[];
/** Asks each part in turn, tells its numbers at once, for a job can end first, and stops at the first in trouble. */
export async function askSet(
  lab: LiveLab,
  model: ModelInfo,
  { ownSkills, parts, room }: SetPlan,
  hints: ReadonlyMap<string, readonly Finding[]> = new Map(),
  tell: (line: string) => void = () => undefined,
): Promise<SetReport> {
  const reports: FindReport[] = [];
  for (const { name, said } of parts) {
    const found = (say: string): readonly Finding[] => hints.get(say) ?? [];
    const r = await askAll(lab, model, said, ownSkills, { room, found });
    reports.push({ ...r, model: `${r.model}, ${name}` });
    tell(
      `${r.provider}, ${name}: asked ${r.asked}, right ${r.right} of ${r.meant}, quiet ${r.quiet} of ${r.none}`,
    );
    if (r.trouble !== undefined) break;
  }
  return reports;
}
/** What is good enough, for each part and each provider; written down before the first run (lane L27). */
const FOUND = 0.8;
const QUIET = 0.9;
const partPassed = (r: FindReport): boolean =>
  r.trouble === undefined &&
  r.asked === r.meant + r.none &&
  (r.meant === 0 || r.right / r.meant >= FOUND) &&
  (r.none === 0 || r.quiet / r.none >= QUIET);
export const setPassed = (r: SetReport): boolean => r.length > 0 && r.every(partPassed);
export const setTable = (all: readonly SetReport[]): string => table(all.flat(), partPassed);
export const setNotAsked = (o: Parameters<typeof notAsked>[0]): SetReport => [notAsked(o)];
