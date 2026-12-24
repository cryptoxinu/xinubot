import type { Logger } from '../log.ts';
import { NONE } from './labels.ts';
import type { Tools } from './registry.ts';
import { openOperations } from './schema.ts';
import type { FoundTool, Tool, ToolContext, ToolResult } from './types.ts';

export const TOOL_SEARCH = 'tool_search';
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 8;
const MAX_QUERY = 200;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** How well a tool answers a question, by plain words: one in its name counts more than one in its description. */
export function score(query: string, f: Pick<FoundTool, 'name' | 'operation' | 'description'>): number {
  const name = new Set(wordsOf(f.name.replaceAll(/[_:]/g, ' ')));
  const operation = new Set(wordsOf(f.operation.replaceAll('_', ' ')));
  const about = new Set(wordsOf(f.description));
  return [...new Set(wordsOf(query))].reduce(
    (n, w) => n + (name.has(w) ? 4 : 0) + (operation.has(w) ? 2 : 0) + (about.has(w) ? 1 : 0),
    0,
  );
}

const ownHits = (t: Tool): FoundTool[] =>
  openOperations(t).map((operation) => ({
    ...{ name: t.name, operation, vendorText: false },
    description: t.localSummary ?? t.description,
    parameters: t.operations[operation]?.schema ?? {},
  }));

/** `mayUse`: whether this run may use that operation of that tool. */
export function toolSearch(o: {
  tools: Tools;
  mayUse: (ctx: Pick<ToolContext, 'bot' | 'runId'>, tool: string, operation: string) => boolean;
  log: () => Logger;
}): Tool {
  async function search(query: string, limit: number, ctx: ToolContext): Promise<ToolResult> {
    const own = o.tools
      .all()
      .filter((t) => t.load === 'deferred')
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
    const found = [...own, ...others.flat()]
      .filter((f) => o.mayUse(ctx, f.name, f.operation))
      .map((f) => ({ f, n: score(query, f) }))
      .filter(({ n }) => n > 0)
      .sort((a, b) => b.n - a.n || (a.f.name + a.f.operation < b.f.name + b.f.operation ? -1 : 1))
      .slice(0, limit)
      .map(({ f }) => f);
    // The words of a server that somebody added by address are not ours (R-115).
    const foreign = found.some((f) => f.vendorText);
    return {
      content: [{ type: 'text', text: JSON.stringify({ tools: found }) }],
      origin: foreign ? 'untrusted' : 'system',
      labels: { ...NONE, untrusted: foreign },
    };
  }

  return {
    name: TOOL_SEARCH,
    description:
      'Find more tools, for example for mail, calendar, contacts or a tracker, by words for what they do. Then use tool_call.',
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
