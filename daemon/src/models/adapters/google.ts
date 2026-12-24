import { createGoogle } from '@ai-sdk/google';
import type { Adapter } from '../wire.ts';
import { type Dialect, play } from './library.ts';
import { listOf, objOf } from './usage.ts';

const NO_ID = 'made-up-';

const dialect: Dialect = {
  model(c) {
    let n = 0;
    return createGoogle({
      ...{ apiKey: c.key ?? 'none', baseURL: c.baseUrl, fetch: c.transport.fetch },
      generateId: () => `${NO_ID}${n++}`,
    }).languageModel(c.model);
  },
  options: (c) => ({ google: c.effort === null ? {} : { thinkingConfig: { thinkingLevel: c.effort } } }),
  madeUp: (id) => id.startsWith(NO_ID),
  // No count of written tokens: from the day they cost more, `PriceBook` prices all fresh input as written.
  counts: {
    ...{ input: 'promptTokenCount', output: 'candidatesTokenCount', total: 'totalTokenCount' },
    ...{ cachedRead: 'cachedContentTokenCount', reasoning: 'thoughtsTokenCount', reasoningApart: true },
  },
  frame(raw) {
    const f = objOf(raw);
    const [c = {}] = listOf(f['candidates']);
    const parts = listOf(objOf(c['content'])['parts']);
    const blocked = objOf(f['promptFeedback'])['blockReason'];
    return {
      content: parts.some((p) => p['text'] !== ''),
      end: typeof c['finishReason'] === 'string' || typeof blocked === 'string',
      usage: f['usageMetadata'],
    };
  },
  early({ promptFeedback }) {
    const reason = (promptFeedback as { blockReason?: unknown } | null | undefined)?.blockReason;
    return typeof reason === 'string' ? { category: reason } : null;
  },
};
export const adapter: Adapter = { stream: (c) => play(c, dialect) };
