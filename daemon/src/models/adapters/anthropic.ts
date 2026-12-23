import { createAnthropic } from '@ai-sdk/anthropic';
import type { Adapter } from '../wire.ts';
import { type Dialect, play } from './library.ts';

const dialect: Dialect = {
  model: (c) =>
    createAnthropic({ apiKey: c.key ?? 'none', baseURL: c.baseUrl, fetch: c.transport.fetch }).languageModel(
      c.model,
    ),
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
  },
  early({ stopDetails }) {
    if (typeof stopDetails !== 'object' || stopDetails === null) return null;
    const { category } = stopDetails as { category?: unknown };
    return { category: typeof category === 'string' ? category : null };
  },
};
export const adapter: Adapter = { stream: (c) => play(c, dialect) };
