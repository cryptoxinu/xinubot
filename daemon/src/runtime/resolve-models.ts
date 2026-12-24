import type { ModelChoice } from '../model-control/module.ts';
import type { ModelControl, ModelRef } from '../models/types.ts';
import type { PromptSources } from '../prompt/types.ts';
import type { Store } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { unique } from './context.ts';
import { contextPolicy } from './provider-check.ts';

/** What a model is wanted for. */
export type ModelRole = 'talk' | 'write_out' | 'background';
/** Whose choice counts. */
export interface ModelScope {
  bot: string;
  threadId: string;
  space: string;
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
  /** L40's scoped model choices. When a choice is set for the role at any scope, its chain wins over bot config. */
  choice?: () => ModelChoice | null;
}): ResolveModels {
  const named = (chain: ModelRef[], space: string): ModelRef[] => {
    const policy = contextPolicy(NONE, space);
    return chain.map((r) => {
      if (r.profile !== undefined) return r;
      const inUse = (p.control()?.choices([r], policy) ?? []).filter((c) => c.skipped?.why !== 'paused');
      // The first that this space may use; with none, the first at all, so that its refusal is told.
      return (inUse.find((c) => c.skipped?.why !== 'policy') ?? inUse[0])?.ref ?? r;
    });
  };
  const choice = (threadId: string): unknown =>
    p.store().readTx((r) => r.prepare('SELECT model_choice FROM threads WHERE id = ?').get([threadId]))?.[
      'model_choice'
    ];
  return async (role, { bot, threadId, space }) => {
    const { primary, fallback, writing, background } = (await p.sources().bot(bot, space)).model;
    const wanted = role === 'talk' && choice(threadId) === 'writing' ? 'write_out' : role;
    // L40: an explicit scoped choice for this role wins. Only `ok` (a usable, allowed chain) replaces bot config; a
    // choice that is set but forbidden or used up falls back here so the bot stays alive, and its `not_allowed`/
    // `exhausted` state is told on the Models surface, not here.
    const picked = p.choice?.();
    if (picked != null) {
      const resolved = picked.resolve({
        role: wanted,
        scopeIds: { thread: threadId, bot, space },
        policy: contextPolicy(NONE, space),
      });
      if (resolved.outcome === 'ok') return unique(resolved.chain);
    }
    const first = { talk: undefined, write_out: writing, background }[wanted];
    return unique(named([...(first === undefined ? [] : [first]), primary, ...fallback], space));
  };
}
