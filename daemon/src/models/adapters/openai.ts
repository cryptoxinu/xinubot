import { createOpenAI } from '@ai-sdk/openai';
import type { Adapter } from '../wire.ts';
import { type Dialect, play } from './library.ts';
import { objOf } from './usage.ts';

/** Events about the answer as a whole, with nothing of it. */
const ABOUT = ['response.created', 'response.queued', 'response.in_progress', 'response.failed'];

const dialect: Dialect = {
  model: (c) =>
    createOpenAI({ apiKey: c.key ?? 'none', baseURL: c.baseUrl, fetch: c.transport.fetch }).responses(
      c.model,
    ),
  options: (c) => ({
    openai: {
      // Nothing is kept at the provider; its state comes back to us encrypted instead.
      store: false,
      ...(c.effort === null ? {} : { reasoningEffort: c.effort, forceReasoning: true }),
      ...(c.longCache ? { promptCacheOptions: { mode: 'implicit', ttl: '12h' } } : {}),
    },
  }),
  vendorTool: (type) => `openai.${type}`,
  counts: {
    ...{ input: 'input_tokens', output: 'output_tokens', total: 'total_tokens' },
    cachedRead: 'input_tokens_details.cached_tokens',
    cacheWrite: 'input_tokens_details.cache_write_tokens',
    reasoning: 'output_tokens_details.reasoning_tokens',
  },
  frame(raw) {
    const f = objOf(raw);
    const type = String(f['type']);
    const end = type === 'response.completed' || type === 'response.incomplete';
    return {
      content: type.startsWith('response.') && !end && !ABOUT.includes(type),
      ...{ end, usage: end ? objOf(f['response'])['usage'] : null },
    };
  },
};
export const adapter: Adapter = { stream: (c) => play(c, dialect) };
