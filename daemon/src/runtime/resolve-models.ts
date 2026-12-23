import type { ModelControl, ModelRef } from '../models/types.ts';
import type { PromptSources } from '../prompt/types.ts';
import type { Store } from '../store/index.ts';
import { unique } from './context.ts';

/** What a model is wanted for. */
export type ModelRole = 'talk' | 'write_out' | 'background';
/** Whose choice counts. */
export interface ModelScope {
  bot: string;
  threadId: string;
}
/** The models to ask, in their order. Every choice of a model for a request goes through this one function. */
export type ResolveModels = (role: ModelRole, scope: ModelScope) => Promise<ModelRef[]>;

/**
 * The roles of the bot, and the owner's choice for the thread (rule 36). Each entry names its sign-in, so that the same
 * model through another one stays an entry of its own, and one that has failed is not asked again under another name.
 */
export function modelResolver(p: {
  store: () => Store;
  sources: () => PromptSources;
  control: () => ModelControl | null;
}): ResolveModels {
  const named = (chain: ModelRef[]): ModelRef[] => {
    const known = p.control()?.profiles() ?? [];
    return chain.map((r) => {
      if (r.profile !== undefined) return r;
      const inUse = known.find((x) => x.provider === r.provider && x.state !== 'paused');
      return inUse === undefined ? r : { ...r, profile: inUse.profile };
    });
  };
  const choice = (threadId: string): unknown =>
    p.store().readTx((r) => r.prepare('SELECT model_choice FROM threads WHERE id = ?').get([threadId]))?.[
      'model_choice'
    ];
  return async (role, { bot, threadId }) => {
    const { primary, fallback, writing, background } = (await p.sources().bot(bot)).model;
    const wanted = role === 'talk' && choice(threadId) === 'writing' ? 'write_out' : role;
    const first = { talk: undefined, write_out: writing, background }[wanted];
    return unique(named([...(first === undefined ? [] : [first]), primary, ...fallback]));
  };
}
