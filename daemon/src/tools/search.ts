import type { FeatureId } from '../features/list.ts';
import type { Logger } from '../log.ts';
import type { JSONSchema } from '../models/types.ts';
import { NONE } from './labels.ts';
import { ranked, serverOf } from './ranking.ts';
import type { Tools } from './registry.ts';
import { openOperations, usageOf } from './schema.ts';
import type { FoundTool, Tool, ToolContext, ToolResult } from './types.ts';

export const TOOL_SEARCH = 'tool_search';
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 8;
const MAX_QUERY = 200;
/** So many characters of arguments in full. What is beyond stands in one line for each operation. */
const FULL = 5_000;
/** So much of a tool stands in the list of all of them, and so many characters of the tools of a server. */
const LINE = 100;
const SERVER_LINE = 300;

const ownHits = (t: Tool): FoundTool[] =>
  openOperations(t).map((operation) => ({
    ...{ name: t.name, operation, vendorText: false },
    description: t.localSummary ?? t.description,
    parameters: t.operations[operation]?.schema ?? {},
  }));

/** One tool of the answer. `operations` has the arguments in full, `others` one line for each of the rest. */
interface Shown {
  name: string;
  description: string;
  operations: Record<string, JSONSchema>;
  others?: string[];
}

/**
 * The tools that were found, the best first. The operation that was asked for comes first in full, of each tool, then the
 * others of the best ones, as long as there is room.
 */
export function shownTools(found: readonly (readonly FoundTool[])[]): Shown[] {
  let left = FULL;
  const inFull = new Set<FoundTool>();
  const rest = found.flatMap((operations) => operations.slice(1));
  for (const f of [...found.flatMap((operations) => operations.slice(0, 1)), ...rest]) {
    const length = JSON.stringify(f.parameters).length;
    // The first of all is what was looked for, however long it is.
    if (length > left && inFull.size > 0) continue;
    inFull.add(f);
    left -= length;
  }
  return found.flatMap((operations) => {
    const [first] = operations;
    if (first === undefined) return [];
    const others = operations.filter((f) => !inFull.has(f)).map((f) => usageOf(f.operation, f.parameters));
    return {
      ...{ name: first.name, description: first.description },
      operations: Object.fromEntries(
        operations.filter((f) => inFull.has(f)).map((f) => [f.operation, f.parameters]),
      ),
      ...(others.length === 0 ? {} : { others }),
    };
  });
}

/** Every tool that there is, in a line: for a question whose words none of them knows. */
export function listOf(all: readonly FoundTool[]): Record<string, string> {
  const lines: Record<string, string> = {};
  for (const f of all) {
    // The words of a server that somebody added by address are not ours (R-115).
    if (f.vendorText) continue;
    const server = serverOf(f);
    if (server === null) lines[f.name] = cut(f.description, LINE);
    else {
      const name = f.name.slice(server.length + 1);
      const before = lines[server];
      lines[server] = cut(before === undefined ? name : `${before}, ${name}`, SERVER_LINE);
    }
  }
  return lines;
}
const cut = (text: string, most: number): string =>
  text.length <= most ? text : `${text.slice(0, most - 1).trimEnd()}…`;

interface Answer {
  found: FoundTool[][];
  tools: Shown[];
  note?: string;
  /** The names of the tools that are not shown. */
  more?: string;
  all?: Record<string, string>;
}
/** What the model reads: the tools, and how to go on when the one that it wants is not among them. */
export function answerOf(query: string, all: readonly FoundTool[], limit: number): Answer {
  const found = ranked(query, all, limit);
  const tools = shownTools(found);
  if (tools.length === 0)
    return {
      ...{ found, tools },
      note: 'No tool has these words. These are all there are; search for the name of the one that fits.',
      all: listOf(all),
    };
  const isShort = tools.some((t) => t.others !== undefined);
  const shown = new Set(tools.map((t) => t.name));
  const more = new Set(all.filter((f) => !shown.has(f.name)).map((f) => serverOf(f) ?? f.name));
  return {
    ...{ found, tools },
    ...(isShort ? { note: 'For all arguments of one of `others` search for its tool and its name.' } : {}),
    ...(more.size === 0 ? {} : { more: [...more].join(', ') }),
  };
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
    const { found, ...answer } = answerOf(query, usable, limit);
    // The words of a server that somebody added by address are not ours (R-115).
    const foreign = found.flat().some((f) => f.vendorText);
    return {
      content: [{ type: 'text', text: JSON.stringify(answer) }],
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
