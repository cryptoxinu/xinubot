import { automationWork } from '../engine/module.ts';
import { findRun } from '../engine/rows.ts';
import type { ModelChoice } from '../model-control/module.ts';
import { type ByAutomatic, meant } from '../model-control/types.ts';
import type { ModelControl, ModelRef } from '../models/types.ts';
import type { PromptSources } from '../prompt/types.ts';
import type { Store } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { unique } from './context.ts';
import { contextPolicy } from './provider-check.ts';

/** What a model is wanted for. */
export type ModelRole = 'talk' | 'write_out' | 'background' | 'vision';
/** Whose choice counts. */
export interface ModelScope {
  /** The run, whose messages can have a choice of their own. */
  id?: string;
  bot: string;
  threadId: string;
  space: string;
}
/** The models to ask, in their order. Every choice of a model for a request goes through this one function. */
export type ResolveModels = (role: ModelRole, scope: ModelScope) => Promise<ModelRef[]>;
export interface Picked {
  chain: ModelRef[];
  /** Those of the chain that were meant to answer. None: whichever does is as good. */
  wanted: ModelRef[];
  /** Of a choice of Automatic's. */
  automatic?: ByAutomatic;
}
const NOBODY: Picked = { chain: [], wanted: [] };
export type PickModels = (role: ModelRole, scope: ModelScope) => Promise<Picked>;

declare module '../host.ts' {
  interface PortMap {
    /** For a part that asks before a run begins which models it would have (L14). */
    pickModels: PickModels;
  }
}

/**
 * What the owner chose (L40), or without that part what the bot is set up with. Each entry names its sign-in, so that
 * the same model through another one stays an entry of its own, and one that has failed is not asked again under
 * another name.
 */
export function modelPicker(p: {
  store: () => Store;
  sources: () => PromptSources;
  control: () => ModelControl | null;
  choice: () => ModelChoice | null;
  /**
   * Whether a signed leave lets this run — unattended, a child or a hand-off — draw on this plan sign-in (R-637). Only
   * with it does a plan stay in the chain of a run nobody waits for; without it (older callers), such a run keeps no
   * plan, exactly as R-157 had it. The engine (`PlanLeaves`) is the authority; this only decides which models to offer.
   */
  leaveCovers?: (run: { id: string; attended: boolean }, account: string) => boolean;
}): PickModels {
  const named = (chain: ModelRef[], space: string): ModelRef[] => {
    const policy = contextPolicy(NONE, space);
    return chain.map((r) => {
      if (r.profile !== undefined) return r;
      const inUse = (p.control()?.choices([r], policy) ?? []).filter((c) => c.skipped?.why !== 'paused');
      // The first that this space may use; with none, the first at all, so that its refusal is told.
      return (inUse.find((c) => c.skipped?.why !== 'policy') ?? inUse[0])?.ref ?? r;
    });
  };
  const isWriting = (threadId: string): boolean =>
    p.store().readTx((r) => r.prepare('SELECT model_choice FROM threads WHERE id = ?').get([threadId]))?.[
      'model_choice'
    ] === 'writing';
  /**
   * What nobody waits for draws on the owner's plan only where a leave covers it (R-637, changing R-157). A plan
   * sign-in a leave covers for this run stays; every other plan login is dropped so the run falls to a non-plan model.
   */
  const withoutPlans = (chain: ModelRef[], run?: { id: string; attended: boolean }): ModelRef[] => {
    const plans = new Set(
      (p.control()?.profiles() ?? [])
        .filter((x) => x.kind === 'plan_login')
        .map((x) => `${x.provider}\n${x.profile}`),
    );
    return chain.filter(
      (ref) =>
        !plans.has(`${ref.provider}\n${ref.profile ?? ''}`) ||
        (run !== undefined && (p.leaveCovers?.(run, ref.profile ?? '') ?? false)),
    );
  };
  const pick: PickModels = async (role, { id, bot, threadId, space }) => {
    // Also refuses a bot that does not work in this space.
    const { primary, fallback, writing, background } = (await p.sources().bot(bot, space)).model;
    const found = p.choice()?.resolve(role, {
      ...{ bot, threadId, space },
      ...(id === undefined ? {} : { runId: id }),
    });
    // Nothing chosen for pictures: the talk goes on with those of its models that can see them.
    if (role === 'vision')
      return found?.role === role ? { chain: found.chosen, wanted: meant(found) } : NOBODY;
    if (found !== undefined && found.outcome !== 'none')
      return {
        ...{ chain: found.chain, wanted: meant(found) },
        ...(found.automatic === undefined ? {} : { automatic: found.automatic }),
      };
    const first = { talk: isWriting(threadId) ? writing : undefined, write_out: writing, background }[role];
    const chain = [...(first === undefined ? [] : [first]), primary, ...fallback];
    return { chain: unique(named(chain, space)), wanted: [] };
  };
  return async (role, scope) => {
    const { id, space } = scope;
    const { alone, work, run } = p.store().readTx((r) => {
      const found = id === undefined ? null : findRun(r, id);
      const root = found === null || found.rootId === found.id ? found : findRun(r, found.rootId);
      return {
        alone: found !== null && (!found.attended || found.parentId !== undefined),
        work: root === null ? null : automationWork(r, root),
        run: found === null ? null : { id: found.id, attended: found.attended },
      };
    });
    if (!alone) return pick(role, scope);
    // The usual model of an automation is the one for work in the background (rule 21).
    const inBackground = role === 'talk' && work?.model === 'background';
    const found = await pick(inBackground ? 'background' : role, scope);
    const own = role === 'talk' ? named(work?.models ?? [], space) : [];
    const keep = run ?? undefined;
    const chain = withoutPlans(unique([...own, ...found.chain]), keep);
    if (own.length > 0) return { chain, wanted: withoutPlans(own.slice(0, 1), keep) };
    // The line under its answer says why Automatic chose so, also when nobody waited for it.
    return { ...found, chain, wanted: withoutPlans(found.wanted, keep) };
  };
}
export const modelResolver =
  (pick: PickModels): ResolveModels =>
  async (role, scope) =>
    (await pick(role, scope)).chain;
