import type { Answer, Asked, FixtureWeb } from './fixture-web.ts';

export interface FakeHit {
  url: string;
  title: string;
  text: string;
  at?: string;
}
export type Service = 'tavily' | 'exa' | 'xai' | 'anthropic' | 'openai';
const PLACES: Record<Service, string> = {
  ...{ tavily: 'api.tavily.com/search', exa: 'api.exa.ai/search', xai: 'api.grok.com/v1/responses' },
  ...{ anthropic: 'api.anthropic.com/v1/messages', openai: 'api.openai.com/v1/responses' },
};
/** What it counts: searches, posts and profiles. `null` leaves the count out of its answer. */
export interface Billed {
  calls?: number;
  posts?: number;
  profiles?: number;
  input?: number;
  output?: number;
}
const json = (v: unknown): Answer => ({ type: 'application/json', body: JSON.stringify(v) });

/** Each answer in the form that its service documents. */
const FORMS: Record<Service, (hits: FakeHit[], b: Billed | null) => unknown> = {
  tavily: (hits) => ({
    results: hits.map((h) => ({
      url: h.url,
      title: h.title,
      content: h.text,
      score: 0.5,
      published_date: h.at,
    })),
    usage: { credits: 1 },
  }),
  exa: (hits) => ({
    results: hits.map((h) => ({ url: h.url, title: h.title, highlights: [h.text], publishedDate: h.at })),
    costDollars: { total: 0.007 },
  }),
  xai: (hits, b) => {
    const posts = hits.map((h) => ({ url: h.url, author: h.title, text: h.text, at: h.at }));
    return {
      output: [
        { type: 'custom_tool_call', name: 'x_keyword_search' },
        {
          type: 'message',
          content: [
            {
              ...{ type: 'output_text', text: `Here:\n${JSON.stringify(posts)}` },
              annotations: hits.map((h) => ({ type: 'url_citation', url: h.url })),
            },
          ],
        },
      ],
      usage: {
        ...{ input_tokens: b?.input ?? 1000, output_tokens: b?.output ?? 100 },
        ...(b === null
          ? {}
          : {
              server_side_tool_usage_details: {
                ...{ x_posts_fetched: b.posts ?? hits.length, x_users_fetched: b.profiles ?? 0 },
                x_search_calls: b.calls ?? 1,
              },
            }),
      },
    };
  },
  anthropic: (hits, b) => ({
    content: [
      { type: 'server_tool_use', name: 'web_search', input: { query: 'x' } },
      {
        type: 'web_search_tool_result',
        content: hits.map((h) => ({ type: 'web_search_result', url: h.url, title: h.title, page_age: h.at })),
      },
      {
        ...{ type: 'text', text: 'Found. See also https://invented.example.net/x' },
        citations: hits.map((h) => ({ type: 'web_search_result_location', url: h.url, cited_text: h.text })),
      },
    ],
    usage: {
      ...{ input_tokens: b?.input ?? 1000, output_tokens: b?.output ?? 100 },
      ...(b === null ? {} : { server_tool_use: { web_search_requests: b.calls ?? 1 } }),
    },
  }),
  openai: (hits, b) => ({
    output: [
      ...Array.from({ length: b?.calls ?? 1 }, () => ({
        type: 'web_search_call',
        action: { type: 'search', sources: hits.map((h) => ({ type: 'url', url: h.url })) },
      })),
      {
        type: 'message',
        content: hits.map((h) => ({
          ...{ type: 'output_text', text: `${h.text} (source)` },
          annotations: [{ type: 'url_citation', url: h.url, title: h.title, start_index: h.text.length }],
        })),
      },
    ],
    usage: { input_tokens: b?.input ?? 1000, output_tokens: b?.output ?? 100 },
  }),
};

/** The search services, played by the fixture web at their real names. Nothing leaves this Mac. */
export class FakeSearch {
  readonly #web: FixtureWeb;

  constructor(web: FixtureWeb) {
    this.#web = web;
  }

  answers(s: Service, hits: FakeHit[], billed: Billed | null = {}): void {
    this.#web.set(PLACES[s], json(FORMS[s](hits, billed)));
  }
  fails(s: Service, a: Answer): void {
    this.#web.set(PLACES[s], a);
  }
  hits(s: Service): number {
    return this.#web.hits(PLACES[s]);
  }
  asked(s: Service): (Asked & { json: Record<string, unknown> })[] {
    return this.#web.asked
      .filter((a) => a.host + a.path === PLACES[s])
      .map((a) => ({ ...a, json: JSON.parse(a.body) as Record<string, unknown> }));
  }
}

export const hit = (n: number | string, host = 'news.example.com'): FakeHit => ({
  ...{ url: `https://${host}/story/${n}`, title: `Story ${n}`, text: `What story ${n} says.` },
  at: '2026-12-20T08:00:00Z',
});
export const post = (id: number, author = 'someone'): FakeHit => ({
  ...{ url: `https://x.com/${author}/status/${id}`, title: author, text: `Post ${id}` },
  at: '2026-12-20T08:00:00Z',
});
