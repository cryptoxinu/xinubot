import { textTokens } from '../prompt/estimate.ts';
import { plainLine } from './folder.ts';
import type { ListedSkill } from './types.ts';

/** The part of the prompt has 1,500, and its title takes the rest. About 60 skills have a line in it. */
export const INDEX_TOKENS = 1_490;
/** So many letters of each line, tried in this order until every skill has one. */
const WIDTHS = [Infinity, 100, 80, 60, 45] as const;

/** How a skill is loaded. `skill` is not among the tools of each request, so whoever names one says it. */
export const HOW = 'tool_call with name "skill", operation "load", args {"name": "…"}';
/** The index is known by it, also in a conversation that began with an older one. */
const MARK = `Ways to do things, written for you. Before work that one fits, load it and follow it: ${HOW}.`;
const HEAD = `${MARK} The owner seldom says the words of a line: go by what they want done. Talk and questions need none.`;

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
  const [, after = ''] = text.split(MARK, 2);
  const lines = new Map<string, string>();
  const names = new Set<string>();
  let more = false;
  // Its lines stand without an empty one between them, and what follows it does not.
  for (const line of after.replace(/^.*\n/, '').split('\n\n', 1)[0]?.split('\n') ?? []) {
    const [, name, about] = /^([a-z0-9-]+): (.*)$/.exec(line) ?? [];
    if (name !== undefined) lines.set(name, about ?? '');
    else if (/^And \d+ more\.$/.test(line)) more = true;
    else for (const short of line.replace(/^Also: /, '').split(', ')) if (short !== '') names.add(short);
  }
  for (const name of lines.keys()) names.add(name);
  return { names, lines, more };
}

/** Whether a line of an index is this one, which may stand there shortened. */
export const isLine = (shown: string, line: string): boolean =>
  shown === line || (shown.endsWith('…') && plainLine(line, Infinity).startsWith(shown.slice(0, -1)));
const shortened = (line: string, width: number): string =>
  [...line].length <= width ? line : plainLine(line, width);

const byName = (a: IndexEntry, b: IndexEntry): number =>
  Number(a.builtin) - Number(b.builtin) || (a.name < b.name ? -1 : 1);

/**
 * One line for each skill: those of the owner, then those that ship, by name. So the text stays the same, and in the
 * cache, however often one is used. When not all fit, the lines are shortened; then the ones used least have only their
 * names, and then the rest is a number. Beside a message a bot is told of those without a line that are near to it.
 */
export function indexText(entries: readonly IndexEntry[], max = INDEX_TOKENS): string {
  if (entries.length === 0) return '';
  const all = [...entries].sort((a, b) => b.uses - a.uses || byName(a, b));
  const text = (full: number, names: number, width: number): string => {
    const lined = all.slice(0, full).sort(byName);
    const short = all.slice(full, names).sort(byName);
    const rest = all.length - names;
    return [
      HEAD,
      ...lined.map((e) => `${e.name}: ${shortened(e.line, width)}`),
      ...(short.length === 0 ? [] : [`${full === 0 ? '' : 'Also: '}${short.map((e) => e.name).join(', ')}`]),
      ...(rest === 0 ? [] : [`And ${rest} more.`]),
    ].join('\n');
  };
  const fits = (full: number, names: number, width: number): boolean =>
    textTokens(text(full, names, width)) <= max;
  const width = WIDTHS.find((w) => fits(all.length, all.length, w));
  if (width !== undefined) return text(all.length, all.length, width);
  const least = WIDTHS[WIDTHS.length - 1] ?? 0;
  // Every skill keeps its name before any has a line, unless not even the names fit.
  let names = all.length;
  while (names > 0 && !fits(0, names, least)) names--;
  let full = names;
  while (full > 0 && !fits(full, names, least)) full--;
  return text(full, names, least);
}

export const entryOf = (s: ListedSkill, line: string, uses: number): IndexEntry => ({
  ...{ name: s.name, line, uses, builtin: s.origin === 'builtin' },
});
