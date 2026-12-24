import { names, toolsOf } from '../policy/settings.ts';
import type { Store } from '../store/index.ts';
import type { Tools } from '../tools/registry.ts';
import type { ToolContext } from '../tools/types.ts';

/** What is so of the tools that a skill names. A skill gives none of them. */
export interface Lacking {
  /** No such tool is there, or its server is not connected. */
  missing: string[];
  /** It is there, and this bot may not use it. */
  notAllowed: string[];
}

/** Which of the named tools (`files`, `mail.send`, `mcp:<server>` or `mcp:<server>:<tool>`) this run lacks. */
export async function lacking(
  o: { tools: Tools; store: () => Store },
  wanted: readonly string[],
  ctx: ToolContext,
): Promise<Lacking> {
  const allowed = o.store().readTx((r) => toolsOf(r, ctx.bot));
  const states = await Promise.all(
    wanted.map(async (name) => {
      const found = await find(o.tools, name, ctx);
      if (found === null) return { name, is: 'missing' };
      const may =
        allowed === null || found.inside || found.operations.some((x) => names(allowed, found.tool, x));
      return { name, is: may ? 'here' : 'not_allowed' };
    }),
  );
  const those = (is: string): string[] => states.filter((s) => s.is === is).map((s) => s.name);
  return { missing: those('missing'), notAllowed: those('not_allowed') };
}

interface Found {
  tool: string;
  /** Those outside that are meant: the list of a bot says nothing of the others. */
  operations: string[];
  /** Something of it stays inside. */
  inside: boolean;
}
async function find(tools: Tools, name: string, ctx: ToolContext): Promise<Found | null> {
  if (/^mcp:[^:]+$/.test(name)) {
    const server = name.slice('mcp:'.length);
    const lists = await Promise.allSettled(tools.sources().map(({ source }) => source.search(server, ctx)));
    const found = lists
      .flatMap((l) => (l.status === 'fulfilled' ? l.value : []))
      .find((f) => f.name.startsWith(`${name}:`));
    return found === undefined ? null : { tool: found.name, operations: [found.operation], inside: false };
  }
  const [tool = '', operation] = name.startsWith('mcp:') ? [name] : name.split('.', 2);
  // A server that does not answer is as good as none.
  const there = await tools.find(tool, ctx).catch(() => null);
  if (there === null || (operation !== undefined && there.operations[operation] === undefined)) return null;
  const meant = Object.entries(there.operations).filter(
    ([op]) => operation === undefined || op === operation,
  );
  const outside = meant.filter(([, x]) => x.effect === 'external_effect');
  return { tool, operations: outside.map(([op]) => op), inside: outside.length < meant.length };
}
