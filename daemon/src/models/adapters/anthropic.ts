import { createAnthropic } from '@ai-sdk/anthropic';
import type { Adapter } from '../wire.ts';
import { type Dialect, play } from './library.ts';
import { objOf } from './usage.ts';

const dialect: Dialect = {
  model: (c) => {
    // A keyless socket must neither inherit the SDK's environment key nor send a placeholder.
    const fetch: typeof c.transport.fetch = (input, init) => {
      if (c.key !== null) return c.transport.fetch(input, init);
      const headers = new Headers(init?.headers);
      headers.delete('x-api-key');
      return c.transport.fetch(input, { ...init, headers });
    };
    return createAnthropic({ apiKey: c.key ?? 'none', baseURL: c.baseUrl, fetch }).languageModel(c.model);
  },
  options: (c) => ({
    anthropic: {
      // Newer models think in any case and refuse a budget or an "off"; the level is the only control (rule 27).
      ...(c.effort === null ? {} : { thinking: { type: 'adaptive' }, effort: c.effort }),
      ...{ sendReasoning: true, toolStreaming: false, structuredOutputMode: 'outputFormat' },
    },
  }),
  mark: (c) => ({
    anthropic: { cacheControl: { type: 'ephemeral', ...(c.longCache ? { ttl: '1h' } : {}) } },
  }),
  vendorTool: (type) => `anthropic.${type}`,
  counts: {
    ...{ input: 'input_tokens', output: 'output_tokens' },
    ...{ cachedRead: 'cache_read_input_tokens', cacheWrite: 'cache_creation_input_tokens' },
    ...{ reasoning: 'output_tokens_details.thinking_tokens', inputApart: true },
    written: ['cache_creation.ephemeral_5m_input_tokens', 'cache_creation.ephemeral_1h_input_tokens'],
  },
  frame(raw) {
    const f = objOf(raw);
    const type = f['type'];
    const last = type === 'message_delta';
    // The start states the input, and the output so far.
    const first = type === 'message_start' ? objOf(f['message'])['usage'] : null;
    return {
      content: type === 'content_block_start' || type === 'content_block_delta',
      end: last && typeof objOf(f['delta'])['stop_reason'] === 'string',
      usage: last ? f['usage'] : first,
    };
  },
  early({ stopDetails }) {
    if (typeof stopDetails !== 'object' || stopDetails === null) return null;
    const { category } = stopDetails as { category?: unknown };
    return { category: typeof category === 'string' ? category : null };
  },
};
export const adapter: Adapter = { stream: (c) => play(c, dialect) };
