import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { JSONSchema } from '../../models/types.ts';
import { isLocalOnly } from '../../policy/settings.ts';
import type { LabelStore } from '../../policy/types.ts';
import type { Redactor } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { accountAnswer } from '../../web/accounts.ts';
import type { Citations } from '../../web/citations.ts';
import { SEARCH_TOOL, type Searches } from '../../web/history.ts';
import { type Checked, checkQuery, wordsOf } from '../../web/query-check.ts';
import { webResult } from '../../web/results.ts';
import type { Answer, Freshness, Ladder, SearchOpts, SearchResult, Try, XPost } from '../../web/types.ts';
import type { ActionFacts, Tool, ToolContext, ToolResult } from '../types.ts';

interface SearchArgs {
  query: string;
  maxResults?: number;
  freshness?: Freshness;
  account?: string;
  maxPosts?: number;
  from?: string[];
  since?: string;
  until?: string;
}
export interface SearchParts {
  store: () => Store;
  redactor: () => Redactor;
  labels: () => LabelStore;
  ladder: Ladder;
  searches: Searches;
  citations: Citations;
  /** The services that a question of this space can go to, for the owner and the log. */
  listed(space: string, kind: 'web' | 'x'): { name: string; origin: string }[];
}

/** The one sentence of "This Mac only" (S1). */
export const LOCAL_ONLY =
  'This space is set to "This Mac only", so nothing of it goes to a search or a page reader. Only the owner can change that.';
/** Also when a label brought the content of such a space into this thread. */
export function refuseLocalOnly(store: Store, labels: LabelStore, ctx: ToolContext): void {
  const spaces = [ctx.space, ...labels.read(ctx.threadId).labels.spaces];
  if (store.readTx((r) => spaces.some((s) => isLocalOnly(r, s))))
    throw new XinuError('policy_blocked', LOCAL_ONLY);
}

const day: Json = { type: 'string', pattern: '^\\d{4}-\\d\\d-\\d\\d$' };
const words: Json = { type: 'string', minLength: 1, maxLength: 400 };
const object = (properties: Record<string, Json>): JSONSchema => ({
  ...{ type: 'object', properties, required: ['query'], additionalProperties: false },
});
const common = { effect: 'read', labels: { readsPrivate: false, returnsUntrusted: true } } as const;
const TIMEOUT_MS = 170_000;
/** Fifty posts of the longest kind. */
const MOST_CHARS = 50_000;

export function searchTool(p: SearchParts): Tool {
  /** What would leave, by the labels of this thread. */
  const checked = (query: string, ctx: ToolContext): Checked & { secret: boolean } => {
    const { text, hits } = p.redactor().redact(query, 'provider');
    const { labels } = p.labels().read(ctx.threadId);
    return { ...checkQuery(text, { private: labels.private }), secret: hits.length > 0 };
  };

  return {
    name: SEARCH_TOOL,
    description:
      'Search the web or X. Cite a source by its ref, as [s1]. With `account`, tells how to search that account.',
    load: 'always',
    operations: {
      search: {
        ...{ ...common, timeoutMs: TIMEOUT_MS, maxChars: MOST_CHARS },
        schema: object({
          query: words,
          maxResults: { type: 'integer', minimum: 1, maximum: 10 },
          freshness: { type: 'string', enum: ['day', 'week', 'month', 'year'] },
          account: { type: 'string', maxLength: 64 },
        }),
      },
      x_search: {
        ...{ ...common, timeoutMs: TIMEOUT_MS, maxChars: MOST_CHARS },
        schema: object({
          query: words,
          maxPosts: { type: 'integer', minimum: 1, maximum: 50 },
          from: { type: 'array', maxItems: 10, items: { type: 'string', pattern: '^@?\\w{1,15}$' } },
          since: day,
          until: day,
        }),
      },
    },
    summary: (op) => (op === 'x_search' ? 'Searching X' : 'Searching the web'),

    async facts(op, given, ctx): Promise<ActionFacts> {
      const args = given as SearchArgs;
      const none = { subject: null, risks: [], account: null, machine: 'host' };
      const payload = new TextEncoder().encode(`Search for: ${args.query}`);
      if (args.account !== undefined) {
        const target = { asks: args.account };
        return { ...none, target, payload, sink: { kind: 'own_account_read', names: args.account } };
      }
      refuseLocalOnly(p.store(), p.labels(), ctx);
      if (await p.searches.deniedIn(ctx.runId, wordsOf(args.query), ctx.stepId))
        throw new XinuError('policy_blocked', 'this question was refused before, so it is not asked again');
      const { sent } = checked(args.query, ctx);
      const places = p.listed(ctx.space, op === 'x_search' ? 'x' : 'web');
      const names = places.map((x) => x.name).join(', ');
      const [first] = places;
      return {
        ...{ ...none, payload: new TextEncoder().encode(`Search for: ${sent}`) },
        subject: first === undefined ? null : { kind: 'site', origin: first.origin },
        target: { query: sent, providers: places.map((x) => x.name) },
        sink: { kind: 'listed_search', names, query: sent },
      };
    },

    async run(op, given, ctx): Promise<ToolResult> {
      const args = given as SearchArgs;
      const isX = op === 'x_search';
      const words = wordsOf(args.query);
      if (args.account !== undefined) {
        const account = accountAnswer(p.store(), ctx.space, args.account);
        if (account.state === 'refused')
          p.searches.refuse(ctx.runId, args.account, args.query, account.reason);
        return webResult({ results: [], account: { ...account } });
      }
      const before = p.searches.refusedIn(ctx.runId, words);
      if (before !== null)
        return webResult({ results: [], account: { state: 'refused', reason: before.reason } });

      const { sent, cut, contact, secret } = checked(args.query, ctx);
      const { labels } = p.labels().read(ctx.threadId);
      const notes = {
        ...(cut ? { queryCut: true } : {}),
        ...(labels.private && contact.length > 0 ? { leftOut: contact } : {}),
        ...(secret ? { secretLeftOut: true } : {}),
      };
      if (sent === '') return webResult({ results: [], ...notes, notSent: 'nothing was left to search for' });
      const { from, since, until } = args;
      for (const date of [since, until])
        if (date !== undefined && Number.isNaN(Date.parse(date)))
          throw new XinuError('invalid_argument', 'there is no such date');
      const opts: SearchOpts = {
        ...{ runId: ctx.runId, stepId: ctx.stepId, signal: ctx.signal },
        maxResults: isX ? (args.maxPosts ?? 20) : (args.maxResults ?? 6),
        ...(args.freshness === undefined ? {} : { freshness: args.freshness }),
        ...(isX
          ? {
              x: {
                ...(from === undefined || from.length === 0
                  ? {}
                  : { from: from.map((h) => h.replace('@', '')) }),
                ...(since === undefined ? {} : { since }),
                ...(until === undefined ? {} : { until }),
              },
            }
          : {}),
      };
      const kind = isX ? 'x' : 'web';
      const answer = await p.ladder.ask({
        runId: ctx.runId,
        space: ctx.space,
        kind,
        query: sent,
        words,
        opts,
      });
      return webResult({ ...(await shown(p.citations, ctx.runId, answer, isX)), ...notes });
    },
  };
}

async function shown(c: Citations, runId: string, a: Answer, isX: boolean): Promise<JsonObject> {
  const { retrievedAt } = a;
  const refs = await c.mark(
    runId,
    a.found.map((f) => ({ url: f.url, title: 'title' in f ? f.title : f.author, retrievedAt })),
  );
  const found = a.found.map((f, i): JsonObject => {
    const ref = refs[i] ?? '';
    if (!('title' in f)) return { ref, ...postOf(f) };
    const { url, title, snippet, publishedAt } = f satisfies SearchResult;
    return { ref, url, title, snippet, ...(publishedAt === undefined ? {} : { publishedAt }) };
  });
  return {
    ...(isX ? { posts: found } : { results: found }),
    ...{ answeredBy: a.answeredBy, ...(a.cached ? { cached: true } : {}) },
    // Who was not asked matters only to one who has no answer.
    tries: a.tries.filter((t) => a.answeredBy === null || t.outcome !== 'skipped').map(tryOf),
  };
}
const postOf = ({ url, author, text, at }: XPost): JsonObject => ({
  ...{ url, author, text },
  ...(at === undefined ? {} : { at }),
});
const tryOf = ({ rung, provider, outcome, reason, until }: Try): JsonObject => ({
  ...{ rung, provider, outcome },
  ...(reason === undefined ? {} : { reason }),
  ...(until === undefined ? {} : { until: new Date(until).toISOString() }),
});
