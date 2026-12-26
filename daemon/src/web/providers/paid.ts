import {
  type Source,
  type SourceParts,
  NO_TOKENS,
  count,
  fields,
  list,
  postJson,
  resultsOf,
  sinceOf,
} from './source.ts';

const NAME = 'exa';
const URL_ = 'https://api.exa.ai/search';
const TOTAL_MS = 20_000;

/** Exa: one price for a question with up to ten results. */
export const exa = (p: SourceParts): Source => ({
  ...{ name: NAME, title: 'Exa', rung: 4, kind: 'web', costClass: 'paid' },
  async ready(q) {
    const key = await p.key(NAME);
    if (key === null) return { skip: 'no key' };
    const { maxResults, freshness } = q.opts;
    const since = sinceOf(freshness, p.clock.now());
    const body = JSON.stringify({
      ...{ query: q.query, type: 'auto', numResults: maxResults, contents: { highlights: true } },
      ...(since === undefined ? {} : { startPublishedDate: since }),
    });
    return {
      key,
      bill: { provider: NAME, model: 'search' },
      most: { requestBytes: 0, maxOutputTokens: 0, units: { search_call: 1 } },
      async ask(signal) {
        const answer = await postJson(p, {
          ...{ url: URL_, body, q, source: NAME, signal, totalMs: TOTAL_MS },
          headers: { 'x-api-key': key },
        });
        const given = list(answer['results']).map((r) => {
          const { url, title, highlights, publishedDate } = fields(r);
          const snippet = list(highlights)
            .filter((h) => typeof h === 'string')
            .join(' … ');
          return { url, title, snippet, publishedAt: publishedDate };
        });
        const stated = fields(answer['costDollars'])['total'];
        const statedMicro = typeof stated === 'number' ? count(stated * 1_000_000) : null;
        return {
          found: resultsOf(given, NAME, maxResults),
          used: {
            usage: { ...NO_TOKENS, units: { search_call: 1 } },
            ...(statedMicro === null ? {} : { statedMicro }),
          },
        };
      },
    };
  },
});
