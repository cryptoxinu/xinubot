import { type Source, type SourceParts, NO_TOKENS, fields, list, postJson, resultsOf } from './source.ts';

const NAME = 'tavily';
const URL_ = 'https://api.tavily.com/search';
const TOTAL_MS = 15_000;

/** Tavily: a free allowance each month without a card. When it is used up, the service says so and nothing is billed. */
export const tavily = (p: SourceParts): Source => ({
  ...{ name: NAME, title: 'Tavily', rung: 3, kind: 'web', costClass: 'free' },
  async ready(q) {
    const key = await p.key(NAME);
    if (key === null) return { skip: 'no key' };
    const { maxResults, freshness } = q.opts;
    const body = JSON.stringify({
      ...{ query: q.query, search_depth: 'basic', max_results: maxResults, include_published_date: true },
      ...(freshness === undefined ? {} : { time_range: freshness }),
    });
    return {
      key,
      bill: { provider: NAME, model: 'search' },
      most: { requestBytes: 0, maxOutputTokens: 0, units: { search_call: 1 } },
      async ask(signal) {
        const answer = await postJson(p, {
          ...{ url: URL_, body, q, source: NAME, signal, totalMs: TOTAL_MS },
          headers: { authorization: `Bearer ${key}` },
          // Of the plan, and of what may be paid beyond it.
          statuses: { 432: 'payment', 433: 'payment' },
        });
        const given = list(answer['results']).map((r) => {
          const { url, title, content, published_date } = fields(r);
          return { url, title, snippet: content, publishedAt: published_date };
        });
        const usage = { ...NO_TOKENS, units: { search_call: 1 } };
        return { found: resultsOf(given, NAME, maxResults), used: { usage } };
      },
    };
  },
});
