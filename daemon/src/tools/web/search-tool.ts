import type { Json, JsonObject } from '@xinu/proto';
import { sourceRef } from '../../connections/registry.ts';
import { audienceOfRun } from '../../engine/automation-visibility.ts';
import { XinuError } from '../../errors.ts';
import type { JSONSchema } from '../../models/types.ts';
import { isLocalOnly } from '../../policy/settings.ts';
import type { LabelStore } from '../../policy/types.ts';
import type { Redactor } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { accountAnswer } from '../../web/accounts.ts';
import type { Citations } from '../../web/citations.ts';
import { SEARCH_TOOL, type Searches } from '../../web/history.ts';
import type { AddressRecord } from '../../web/address-record.ts';
import { type Checked, MAX_QUERY, checkQuery, wordsOf } from '../../web/query-check.ts';
import { FROM_WEB, webResult } from '../../web/results.ts';
import type { Answer, Freshness, Ladder, SearchOpts, SearchResult, Try, XPost } from '../../web/types.ts';
import { OWNER_PLACE } from '../labels.ts';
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
  addresses: Pick<AddressRecord, 'handles' | 'tellsPlace'>;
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
  /** One text as it would leave, by the labels of this thread. */
  const checked = (text: string, ctx: ToolContext, most = MAX_QUERY): Checked & { secret: boolean } => {
    const redacted = p.redactor().redact(text, 'provider', { thread: ctx.threadId });
    const { labels } = p.labels().read(ctx.threadId);
    return {
      ...checkQuery(redacted.text, { private: labels.private, most }),
      secret: redacted.hits.length > 0,
    };
  };

  /**
   * All that would leave. The names of people on X are free text as well: they pass the same checks and use up the same
   * 200 signs, and beside private content only those go that the owner or a source gave.
   */
  const leaving = async (op: string, args: SearchArgs, ctx: ToolContext): Promise<Leaving> => {
    const { from = [], since, until } = op === 'x_search' ? args : {};
    const isPrivate = p.labels().read(ctx.threadId).labels.private;
    const given = isPrivate && from.length > 0 ? await p.addresses.handles(ctx.threadId) : null;
    const names = from.map((h) => h.replace('@', ''));
    const seen = names.map((name) => ({ name, ...checked(name, ctx) }));
    const good = seen.filter((h) => h.sent === h.name && (given?.has(h.name.toLowerCase()) ?? true));
    const sent = [...new Set(good.map((h) => h.name))];
    const q = checked(args.query, ctx, MAX_QUERY - sent.reduce((n, h) => n + h.length + 1, 0));
    const contact = isPrivate ? [...new Set([...q.contact, ...seen.flatMap((h) => h.contact)])] : [];
    return {
      ...{ sent: q.sent, cut: q.cut, secret: q.secret || seen.some((h) => h.secret) },
      leftOut: [...contact, ...(good.length < names.length ? ['handle'] : [])],
      // Without the people it names it would be another question.
      nobody: names.length > 0 && good.length === 0,
      x: {
        ...(sent.length === 0 ? {} : { from: sent }),
        ...(since === undefined ? {} : { since }),
        ...(until === undefined ? {} : { until }),
      },
    };
  };

  return {
    name: SEARCH_TOOL,
    description:
      'Search the web or X. Cite by ref, as [s1]. With `account`, tells how to search that account.',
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
    notYet: {
      web: {
        kind: 'no_route',
        what: 'Every way to search the web was tried, and none works now.',
        nearest: 'Xinu Bot reads a page whose address you send.',
      },
      x: {
        kind: 'no_route',
        what: 'Every way to search X was tried, and none works now.',
        nearest: 'Paste the posts that matter into the chat.',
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
        throw new XinuError(
          'policy_blocked',
          'the owner said no to this question, so it is not asked again. Go on with what you have',
        );
      const { sent, x } = await leaving(op, args, ctx);
      const places = p.listed(ctx.space, op === 'x_search' ? 'x' : 'web');
      const names = places.map((s) => s.name).join(', ');
      const [first] = places;
      const isAround = p.labels().read(ctx.threadId).labels.privateSources.includes(OWNER_PLACE);
      return {
        ...{ ...none, payload: new TextEncoder().encode([`Search for: ${sent}`, ...limitsOf(x)].join('\n')) },
        subject: first === undefined ? null : { kind: 'site', origin: first.origin },
        target: { query: sent, providers: places.map((s) => s.name), ...x },
        sink: { kind: 'listed_search', names, query: sent },
        ...(isAround ? { tellsPlace: await p.addresses.tellsPlace(ctx.threadId, sent) } : {}),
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

      const { sent, cut, secret, leftOut, nobody, x } = await leaving(op, args, ctx);
      const notes = {
        ...(cut ? { queryCut: true } : {}),
        ...(leftOut.length > 0 ? { leftOut } : {}),
        ...(secret ? { secretLeftOut: true } : {}),
      };
      if (sent === '') return webResult({ results: [], ...notes, notSent: 'nothing was left to search for' });
      if (nobody)
        return webResult({
          ...{ results: [], ...notes },
          notSent: 'none of these names was given by the owner or a source, so nobody was asked about them',
        });
      for (const date of [x.since, x.until])
        if (date !== undefined && Number.isNaN(Date.parse(date)))
          throw new XinuError('invalid_argument', 'there is no such date');
      const opts: SearchOpts = {
        ...{ runId: ctx.runId, stepId: ctx.stepId, signal: ctx.signal },
        maxResults: isX ? (args.maxPosts ?? 20) : (args.maxResults ?? 6),
        ...(args.freshness === undefined ? {} : { freshness: args.freshness }),
        ...(isX ? { x } : {}),
      };
      const kind = isX ? 'x' : 'web';
      const audience = p.store().readTx((r) => audienceOfRun(r, ctx.runId));
      const answer = await p.ladder.ask({
        audience,
        runId: ctx.runId,
        space: ctx.space,
        kind,
        query: sent,
        words,
        opts,
      });
      const result = webResult({ ...(await shown(p.citations, ctx.runId, answer, isX)), ...notes });
      const { account } = answer;
      return {
        ...result,
        ...(isWayless(answer) ? { noRoute: kind } : {}),
        ...(account === undefined
          ? {}
          : { labels: { ...FROM_WEB, private: true, privateSources: [sourceRef(account)] } }),
      };
    },
  };
}

/** Nobody could be asked, or nobody answered. One that found nothing has answered. */
const isWayless = ({ answeredBy, tries }: Answer): boolean =>
  answeredBy === null && !tries.some((t) => t.outcome === 'empty');

interface Leaving {
  sent: string;
  cut: boolean;
  secret: boolean;
  leftOut: string[];
  nobody: boolean;
  x: { from?: string[]; since?: string; until?: string };
}
/** For the owner, who reads what would leave. */
const limitsOf = ({ from, since, until }: Leaving['x']): string[] => [
  ...(from === undefined ? [] : [`Only of: ${from.map((h) => `@${h}`).join(', ')}`]),
  ...(since === undefined ? [] : [`From: ${since}`]),
  ...(until === undefined ? [] : [`Until: ${until}`]),
];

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
