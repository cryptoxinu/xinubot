import { textTokens } from '../prompt/estimate.ts';
import type { ListedSkill } from './types.ts';

/** The part of the prompt has 400, and its title takes the rest. */
export const INDEX_TOKENS = 390;

/** How a skill is loaded. `skill` is not among the tools of each request, so whoever names one says it. */
export const HOW = 'tool_call with name "skill", operation "load", args {"name": "…"}';
const HEAD = `Ways to do things, written for you. Before work that one fits, load it and follow it: ${HOW}.`;

export interface IndexEntry {
  name: string;
  line: string;
  /** In the last 30 days. */
  uses: number;
  builtin: boolean;
}

/** What an index says, read back from it. */
export interface Listed {
  names: ReadonlySet<string>;
  /** Of those that have one. */
  lines: ReadonlyMap<string, string>;
  /** There were more, whose names it does not say. */
  more: boolean;
}
/** `text`: the index, or a prompt that holds it. */
export function readIndex(text: string): Listed {
  const [, after = ''] = text.split(HEAD, 2);
  const lines = new Map<string, string>();
  const names = new Set<string>();
  let more = false;
  // Its lines stand without an empty one between them, and what follows it does not.
  for (const line of after.replace(/^\n/, '').split('\n\n', 1)[0]?.split('\n') ?? []) {
    const [, name, about] = /^([a-z0-9-]+): (.*)$/.exec(line) ?? [];
    if (name !== undefined) lines.set(name, about ?? '');
    else if (/^And \d+ more\.$/.test(line)) more = true;
    else for (const short of line.replace(/^Also: /, '').split(', ')) if (short !== '') names.add(short);
  }
  for (const name of lines.keys()) names.add(name);
  return { names, lines, more };
}

/**
 * One line for each skill, in an order that only their use and their names decide: the ones used most first, and at the
 * same use those of the owner before those that ship. When not all fit, some have only their names, and then the rest is
 * a number. A bot is told of the others when the words of the owner ask for one (`find.ts`).
 */
export function indexText(entries: readonly IndexEntry[], max = INDEX_TOKENS): string {
  if (entries.length === 0) return '';
  const all = [...entries].sort(
    (a, b) => b.uses - a.uses || Number(a.builtin) - Number(b.builtin) || (a.name < b.name ? -1 : 1),
  );
  const text = (full: number, names: number): string => {
    const short = all.slice(full, names).map((e) => e.name);
    const rest = all.length - names;
    return [
      HEAD,
      ...all.slice(0, full).map((e) => `${e.name}: ${e.line}`),
      ...(short.length === 0 ? [] : [`${full === 0 ? '' : 'Also: '}${short.join(', ')}`]),
      ...(rest === 0 ? [] : [`And ${rest} more.`]),
    ].join('\n');
  };
  const fits = (full: number, names: number): boolean => textTokens(text(full, names)) <= max;
  // Every skill keeps its name before any has a line, unless not even the names fit.
  let names = all.length;
  while (names > 0 && !fits(0, names)) names--;
  let full = names;
  while (full > 0 && !fits(full, names)) full--;
  return text(full, names);
}

export const entryOf = (s: ListedSkill, line: string, uses: number): IndexEntry => ({
  ...{ name: s.name, line, uses, builtin: s.origin === 'builtin' },
});
