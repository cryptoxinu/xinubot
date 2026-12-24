import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { MAX_NAME } from './bot-file.ts';
import { foldedName } from './home-paths.ts';
import type { Roster } from './roster.ts';

/** Letters of other scripts, and signs, that are drawn as one of ours. After folding, so small ones alone. */
const DRAWN_AS: Readonly<Record<string, string>> = {
  ...{ а: 'a', в: 'b', е: 'e', з: '3', і: 'l', ј: 'j', к: 'k', м: 'm', н: 'h', о: 'o' },
  ...{ р: 'p', с: 'c', т: 't', у: 'y', х: 'x', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w', һ: 'h', ь: 'b', ӏ: 'l' },
  ...{ α: 'a', β: 'b', γ: 'y', ε: 'e', η: 'n', ι: 'l', κ: 'k', μ: 'u', ν: 'v', ο: 'o', ρ: 'p', τ: 't' },
  ...{ υ: 'u', χ: 'x', ω: 'w', ϲ: 'c', ϳ: 'j', ı: 'l', ɑ: 'a', ɡ: 'g', ɩ: 'l', ʟ: 'l', ո: 'n', ѵ: 'v' },
  ...{ '0': 'o', '1': 'l', i: 'l', '|': 'l' },
};

/** What is left of a name when all goes that the eye may miss. Two names with the same rest pass for each other. */
export function likeness(name: string): string {
  const drawn = [
    ...foldedName(name)
      .normalize('NFD')
      .replaceAll(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, ''),
  ]
    .map((c) => DRAWN_AS[c] ?? c)
    .join('');
  const rest = drawn
    .replaceAll(/[^\p{L}\p{N}]/gu, '')
    .replaceAll('rn', 'm')
    .replaceAll('vv', 'w');
  // A name of signs alone is compared as it is.
  return rest === '' ? foldedName(name) : rest;
}

/**
 * Refuses a name that somebody could take for that of another bot, or for its short name, and says one that is free. A
 * bot from a file could otherwise call itself as the one the owner trusts.
 */
export function requireOwnName(r: Reader, roster: Roster, slug: string, name: string): void {
  const others = new Map<string, string>();
  for (const b of roster.all(r)) {
    if (b.slug === slug) continue;
    for (const taken of [b.slug, b.file?.name ?? b.slug]) others.set(likeness(taken), b.slug);
  }
  const other = others.get(likeness(name));
  if (other === undefined) return;
  let proposed = name;
  for (let n = 2; others.has(likeness(proposed)); n++) {
    const end = ` ${n}`;
    proposed = `${[...name].slice(0, MAX_NAME - end.length).join('')}${end}`;
  }
  throw new XinuError('conflict', `the bot ${other} has this name or one that looks like it`, {
    ...{ reason: 'name_in_use', field: 'name', bot: other, proposed },
  });
}
