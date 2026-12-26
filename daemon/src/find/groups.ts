import { withoutEnding } from './kinds.ts';
import { changedAt } from './rank.ts';
import type { Group, Ranked } from './types.ts';
import { tokensOf } from './words.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const NEAR_MS = 30 * DAY_MS;
const NEAR_SIZE = 0.2;

/** A whole day in a name. A month or a year alone says for when a paper is, and not when it was written. */
const DAY =
  /(?<!\d)(?:(?:19|20)\d\d[-_. ]?(?:0[1-9]|1[0-2])[-_. ]?(?:0[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])[-_./](?:0?[1-9]|[12]\d|3[01])[-_./](?:19|20)\d\d)(?!\d)/g;
const COPY =
  /\((?:\d{1,2})\)|(?<!\p{L})(?:copy|kopie|copia|copie)(?:[ _-]?(?:of|von|de)(?!\p{L}))?(?:[ _-]*\d{1,2})?(?!\p{L}|\d)/giu;
const VERSION =
  /(?<!\p{L})(?:v|ver|version|rev|revision|fassung)[ ._-]?\d+(?:\.\d+)*(?!\d)|(?<!\p{L})(?:final|draft|signed|unsigned|entwurf|unterschrieben|borrador|firmado|new|old|neu|alt|updated|latest)(?!\p{L})/giu;

/** What is left of a name without its marks of a copy, a version or a day, and the days in it. */
function baseOf(name: string): { base: string; days: string } {
  const bare = withoutEnding(name);
  const days = (bare.match(DAY) ?? []).map((d) => d.replaceAll(/\D/g, '')).join(' ');
  const base = tokensOf(bare.replaceAll(DAY, ' ').replaceAll(COPY, ' ').replaceAll(VERSION, ' ')).join(' ');
  return { base, days };
}

/** The same paper a little earlier or later. Those of two months, each with its day in the name, are two papers. */
function isVersion(a: Ranked, b: Ranked): boolean {
  if (a.hit.kind !== b.hit.kind) return false;
  const [x, y] = [baseOf(a.hit.name), baseOf(b.hit.name)];
  if (x.base === '' || x.base !== y.base) return false;
  if (Math.abs(changedAt(a.hit) - changedAt(b.hit)) <= NEAR_MS) return true;
  const [least, most] = [a.hit.size, b.hit.size].sort((m, n) => m - n) as [number, number];
  return x.days === y.days && least > 0 && least >= most * (1 - NEAR_SIZE);
}
/**
 * Versions and copies of one file stand under the newest of them that fits as well as any (rule 12). They stay files of
 * their own: whoever picks takes one of them. `all`: the best first.
 */
export function grouped(all: readonly Ranked[]): Group[] {
  const groups: Ranked[][] = [];
  for (const one of all) {
    const there = groups.find((g) => g[0] !== undefined && isVersion(g[0], one));
    if (there === undefined) groups.push([one]);
    else there.push(one);
  }
  return groups.flatMap((g) => {
    const best = Math.max(...g.map((r) => r.fit));
    const [shown] = g.filter((r) => r.fit === best).sort((a, b) => changedAt(b.hit) - changedAt(a.hit));
    if (shown === undefined) return [];
    const others = g.filter((r) => r !== shown).sort((a, b) => changedAt(b.hit) - changedAt(a.hit));
    // The place of the group in the list is that of its best.
    return [{ ...shown, score: g[0]?.score ?? shown.score, others }];
  });
}
