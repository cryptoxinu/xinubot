import type { JsonObject } from '@xinu/proto';
import type { FeatureId } from '../features/list.ts';
import type { Logger } from '../log.ts';
import { NONE } from './labels.ts';
import type { Tools } from './registry.ts';
import { openOperations } from './schema.ts';
import type { FoundTool, Tool, ToolContext, ToolResult } from './types.ts';

export const TOOL_SEARCH = 'tool_search';
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 8;
const MAX_QUERY = 200;

/** Of one server, as long as others fit too. */
const PLACES_EACH = 2;
/** So many characters the tools that were found fill, when the best of them leaves any. */
const ROOM = 5000;
/** Nobody looks for these, and a name that is full of them is no better for it. */
const SMALL = new Set(
  'a an and at by do for from i in is it me my of on or our please that the this to with you your'.split(' '),
);

const wordsOf = (text: string): Set<string> =>
  new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !SMALL.has(w)));
/** `note` and `notes`, `entry` and `entries`, `box` and `boxes`. */
const manyOf = (w: string): string[] => [`${w}s`, `${w}es`, w.replace(/y$/, 'ies')];
const isIn = (word: string, words: ReadonlySet<string>): boolean =>
  words.has(word) || [...words].some((w) => manyOf(w).includes(word) || manyOf(word).includes(w));
const share = (of: ReadonlySet<string>, inside: ReadonlySet<string>): number =>
  of.size === 0 ? 0 : [...of].filter((w) => isIn(w, inside)).length / of.size;

/** The names of our tools say `file` and `find`. Who asks for one says these too. */
const ALSO: Readonly<Record<string, string>> = { document: 'file', look: 'find', locate: 'find' };
const withAlso = (asked: ReadonlySet<string>): ReadonlySet<string> =>
  new Set([...asked, ...Object.keys(ALSO).flatMap((w) => (isIn(w, asked) ? [ALSO[w] ?? w] : []))]);

type Named = Pick<FoundTool, 'name' | 'operation' | 'description'>;
/** `mcp:<server>` of a tool of a server; every other tool stands for itself. */
const serverOf = (f: Named): string | null => /^mcp:[^:]+/.exec(f.name)?.[0] ?? null;

/**
 * How well a tool answers a question, by plain words. How much of its name was asked for counts most, so that a name
 * with a word for everything fits nothing well. Then how much of the question it knows at all.
 */
function score(asked: ReadonlySet<string>, f: Named): number {
  const server = serverOf(f);
  const plain = (text: string): string => text.replaceAll(/[_:]/g, ' ');
  const name = wordsOf(plain(server === null ? f.name : f.name.slice(server.length)));
  // Every tool of a server is called by the same operation, which says nothing.
  const operation = wordsOf(server === null ? plain(f.operation) : '');
  const about = wordsOf(`${plain(server?.slice(4) ?? '')} ${f.description}`);
  const all = new Set([...name, ...operation, ...about]);
  const named = share(name, withAlso(asked));
  // Two words that were both asked for say more than the one word of another name.
  const whole = named === 1 && name.size > 1 ? 1 : 0;
  return whole + 4 * named + 2 * share(operation, asked) + share(asked, all);
}

/**
 * The best first. Of tools that fit alike each has one place before one of them gets a second, or a tool with many operations
 * would push the others out. A server gets a third place only when no other tool wants it.
 */
export function ranked<F extends Named>(query: string, all: readonly F[], limit: number): F[] {
  const asked = wordsOf(query);
  const alike = new Map<string, number>();
  const fits = all
    .map((f) => ({ f, n: score(asked, f) }))
    .filter(({ n }) => n > 0)
    // Those of one tool stay in its own order: what comes first is what one begins with.
    .map((x) => {
      const mark = `${x.n} ${x.f.name}`;
      const turn = alike.get(mark) ?? 0;
      alike.set(mark, turn + 1);
      return { ...x, turn };
    })
    .sort(
      (a, b) => b.n - a.n || a.turn - b.turn || (a.f.name === b.f.name ? 0 : a.f.name < b.f.name ? -1 : 1),
    )
    .map(({ f }) => f);
  const taken = new Map<string, number>();
  const isEarly = new Map(
    fits.map((f) => {
      const server = serverOf(f);
      if (server === null) return [f, true] as const;
      const n = (taken.get(server) ?? 0) + 1;
      taken.set(server, n);
      return [f, n <= PLACES_EACH] as const;
    }),
  );
  return [...fits.filter((f) => isEarly.get(f)), ...fits.filter((f) => !isEarly.get(f))].slice(0, limit);
}

const ownHits = (t: Tool): FoundTool[] =>
  openOperations(t).map((operation) => ({
    ...{ name: t.name, operation, vendorText: false },
    description: t.localSummary ?? t.description,
    parameters: t.operations[operation]?.schema ?? {},
  }));

/**
 * What the model reads. What a tool says of itself stands with the first of its operations alone. The best tool comes
 * whole; what another one of ours takes comes along as long as there is room, and else with the words that bring it.
 */
export function told(found: readonly FoundTool[]): JsonObject[] {
  const said = new Set<string>();
  let room = ROOM;
  return found.map((f) => {
    const { description, parameters, ...named } = f;
    const mark = `${f.name}\n${description}`;
    const about = said.has(mark) ? {} : { description };
    said.add(mark);
    const whole = { ...named, ...about, parameters } as unknown as JsonObject;
    const size = JSON.stringify(whole).length;
    if (f.name !== found[0]?.name && serverOf(f) === null && size > room)
      return { ...named, ...about, more: `search for "${f.name} ${f.operation}" to see what it takes` };
    room -= size;
    return whole;
  });
}

/** `mayUse`: whether this run may use that operation of that tool. */
export function toolSearch(o: {
  tools: Tools;
  mayUse: (ctx: Pick<ToolContext, 'bot' | 'runId'>, tool: string, operation: string) => boolean;
  /** Whether a part that is on trial is on for this bot. */
  isOn: (feature: FeatureId, bot: string) => boolean;
  log: () => Logger;
}): Tool {
  async function search(query: string, limit: number, ctx: ToolContext): Promise<ToolResult> {
    const own = o.tools
      .all()
      .filter((t) => t.load === 'deferred' && t.isOffered?.() !== false)
      .filter((t) => t.feature === undefined || o.isOn(t.feature, ctx.bot))
      .flatMap(ownHits);
    const others = await Promise.all(
      o.tools.sources().map(async ({ source, module }) => {
        try {
          return await source.search(query, ctx);
        } catch (e) {
          o.log().error('tools.search', e, { module });
          return [];
        }
      }),
    );
    const usable = [...own, ...others.flat()].filter((f) => o.mayUse(ctx, f.name, f.operation));
    const found = ranked(query, usable, limit);
    // The words of a server that somebody added by address are not ours (R-115).
    const foreign = found.some((f) => f.vendorText);
    return {
      content: [{ type: 'text', text: JSON.stringify({ tools: told(found) }) }],
      origin: foreign ? 'untrusted' : 'system',
      labels: { ...NONE, untrusted: foreign },
    };
  }

  return {
    name: TOOL_SEARCH,
    description:
      'Find more tools by words for what they do: finding a file or document, writing to somebody for the owner, mail, calendar, a tracker. For the weather, opening hours or a place near by it finds a better one than web_search. Then use tool_call.',
    load: 'always',
    operations: {
      search: {
        schema: {
          type: 'object',
          properties: {
            query: { type: 'string', minLength: 1, maxLength: MAX_QUERY },
            limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT },
          },
          required: ['query'],
          additionalProperties: false,
        },
        effect: 'read',
        labels: 'per_result',
      },
    },
    run(_, args, ctx) {
      const { query, limit = DEFAULT_LIMIT } = args as { query: string; limit?: number };
      return search(query, limit, ctx);
    },
    summary: () => 'Looking for a tool',
  };
}
