import type { Case } from './case.ts';
import { neededFacts, serverToolsRule } from './registries.ts';
import { mcpServer } from './settings.ts';
import type { Sink } from './types.ts';

/**
 * Where the content of this action goes. A tool of a server is never the owner's own account, whatever it claims. An
 * effect outside that does not say, and an operation that should have said, count as any other place.
 */
export function sinkOf(c: Case): Sink | null {
  const { sink, tool, typed } = c.a;
  const needs = neededFacts(c.where);
  if (mcpServer(tool) !== null) return { kind: 'other', names: sink?.names ?? tool };
  if (c.sends) return { kind: 'send', names: sink?.names ?? '' };
  if (typed !== undefined || needs?.has('typed') === true)
    return { kind: 'other', names: typed?.origin ?? tool };
  if (sink?.kind === 'send') return { kind: 'other', names: sink.names };
  return sink ?? (c.external || needs?.has('sink') === true ? { kind: 'other', names: tool } : null);
}

/** Whether text that somebody untrusted may have steered carries private things to a new place (R-023, rule 8). */
export function disclosureOf(c: Case): 'none' | 'logged' | 'ask' {
  const { labels, run } = c.a;
  const sink = sinkOf(c);
  switch (sink?.kind) {
    case undefined:
    case 'own_account_read':
    case 'listed_reader': // judged by its address
    case 'listed_search': // cut and logged by L16, and never asked for (R-268)
      return 'none';
    case 'send': {
      const known = new Set([...(c.a.ownRecords ?? []), `memory:${run.space}`]);
      if (typeof c.a.destination === 'string') known.add(c.a.destination);
      const foreign = labels.privateSources.some((s) => /^memory:.*:sensitive$/.test(s) || !known.has(s));
      return labels.untrusted && foreign ? 'ask' : 'none';
    }
    case 'other':
      if (!labels.private) return 'none';
      if (c.a.typed?.planned === true) return 'logged';
      return labels.untrusted && !isItsOwn(c) ? 'ask' : 'logged';
  }
}

/** Whether all that is private here came from this server and this account of it, so that it hears nothing new (R-539). */
function isItsOwn(c: Case): boolean {
  if (mcpServer(c.a.tool) === null) return false;
  const { privateSources } = c.a.labels;
  const own = serverToolsRule()?.sourceOf(c.t, c.a.tool) ?? null;
  return own !== null && privateSources.length > 0 && privateSources.every((s) => s === own);
}
