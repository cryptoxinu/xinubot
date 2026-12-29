import { stem } from '../skills/find.ts';
import { plainWordsOf } from './plain-words.ts';
import type { FoundTool } from './types.ts';

/** Of one server, as long as others fit too. */
const PLACES_EACH = 2;
/** Nobody looks for these, and a name that is full of them is no better for it. */
const SMALL = new Set(
  `a an and are at be by can could do does for from got have i in is it let me my of on or our please so that the this to
   us want was what will with would you your`.split(/\s+/),
);

/** The words that say something, without the endings of English: `note` and `notes`, `entry` and `entries`. */
const wordsOf = (text: string): Set<string> =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((w) => !SMALL.has(w))
      .map((w) => stem(w.normalize('NFKD').replaceAll(/\p{M}/gu, ''))),
  );
const share = (of: ReadonlySet<string>, inside: ReadonlySet<string>): number =>
  of.size === 0 ? 0 : [...of].filter((w) => inside.has(w)).length / of.size;
/** Who looks for something wants it found, and not looked at. */
const plain = (query: string): string => query.replaceAll(/\b(?:look(?:ing|ed)? for|locate)\b/gi, 'find');
const spaced = (text: string): string => text.replaceAll(/[_:.]/g, ' ');

type Named = Pick<FoundTool, 'name' | 'operation' | 'description'>;
/** `mcp:<server>` of a tool of a server; every other tool stands for itself. */
export const serverOf = (f: Pick<FoundTool, 'name'>): string | null => /^mcp:[^:]+/.exec(f.name)?.[0] ?? null;

/**
 * How well a tool answers a question, by plain words. How much of its name was asked for counts most, so that a name
 * with a word for everything fits nothing well. Then the ordinary words for what it does, then how much of the
 * question it knows at all.
 */
function score(asked: ReadonlySet<string>, operations: readonly Named[]): number {
  const [first] = operations;
  if (first === undefined) return 0;
  const server = serverOf(first);
  const name = wordsOf(spaced(server === null ? first.name : first.name.slice(server.length)));
  // Every tool of a server is called by the same operation, which says nothing.
  const each = server === null ? operations.map((f) => wordsOf(spaced(f.operation))) : [];
  const ordinary = wordsOf(plainWordsOf(first.name));
  const about = wordsOf(`${spaced(server?.slice(4) ?? '')} ${first.description}`);
  const all = new Set([...name, ...each.flatMap((x) => [...x]), ...ordinary, ...about]);
  return (
    4 * share(name, asked) +
    3 * share(asked, ordinary) +
    Math.max(0, ...each.map((x) => share(x, asked))) +
    share(asked, all)
  );
}

/**
 * The best tool first, each once with all its operations, of which the one that was asked for is first. A server gets a
 * third place only when no other tool wants it.
 */
export function ranked<F extends Named>(query: string, all: readonly F[], limit: number): F[][] {
  const asked = wordsOf(plain(query));
  const near = (f: F): number => share(wordsOf(spaced(f.operation)), asked);
  const fits = [...Map.groupBy(all, (f) => f.name).values()]
    .map((operations) => ({ operations, n: score(asked, operations) }))
    .filter(({ n }) => n > 0)
    .sort((a, b) => b.n - a.n || ((a.operations[0]?.name ?? '') < (b.operations[0]?.name ?? '') ? -1 : 1))
    // Those that fit alike stay in the order of the tool: what comes first is what one begins with.
    .map(({ operations }) => operations.toSorted((a, b) => near(b) - near(a)));
  const taken = new Map<string, number>();
  const [early, late]: [F[][], F[][]] = [[], []];
  for (const tool of fits) {
    const server = tool[0] === undefined ? null : serverOf(tool[0]);
    const n = server === null ? 0 : (taken.get(server) ?? 0) + 1;
    if (server !== null) taken.set(server, n);
    (n <= PLACES_EACH ? early : late).push(tool);
  }
  return [...early, ...late].slice(0, limit);
}
