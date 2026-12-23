import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { Adapter } from '../wire.ts';
import { type Dialect, play } from './library.ts';
import { listOf, objOf } from './usage.ts';

const isEmpty = (v: unknown): boolean =>
  v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

const dialect: Dialect = {
  model: (c) =>
    createOpenAICompatible({
      ...{ name: 'compatible', baseURL: c.baseUrl, fetch: c.transport.fetch, includeUsage: true },
      ...(c.key === null ? {} : { apiKey: c.key }),
    }).chatModel(c.model),
  options: (c) => ({ compatible: c.effort === null ? {} : { reasoningEffort: c.effort } }),
  plain: true,
  counts: {
    ...{ input: 'prompt_tokens', output: 'completion_tokens', total: 'total_tokens' },
    cachedRead: 'prompt_tokens_details.cached_tokens',
    cacheWrite: 'prompt_tokens_details.cache_write_tokens',
    reasoning: 'completion_tokens_details.reasoning_tokens',
  },
  frame(raw) {
    const f = objOf(raw);
    const [c = {}] = listOf(f['choices']);
    const said = Object.entries(objOf(c['delta'])).filter(([k, v]) => k !== 'role' && !isEmpty(v));
    return { content: said.length > 0, end: typeof c['finish_reason'] === 'string', usage: f['usage'] };
  },
  madeUp: (id, given) => !given.has(id),
};
export const adapter: Adapter = { stream: (c) => play(c, dialect) };
