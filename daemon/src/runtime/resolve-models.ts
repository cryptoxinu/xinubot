import type { ModelEffort } from '@xinu/proto';
import { mayTakePart } from '../bots/models.ts';
import type { Roster } from '../bots/roster.ts';
import { automationWork } from '../engine/module.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { ModelChoice } from '../model-control/module.ts';
import { NEEDS_LEAVE } from '../model-control/only.ts';
import { type Answers, type ByAutomatic, type Where, meant } from '../model-control/types.ts';
import type { ModelControl, ModelRef } from '../models/types.ts';
import type { PromptSources } from '../prompt/types.ts';
import type { Store } from '../store/index.ts';
import { aloneChain, withSignIns, withoutPlans } from './alone-chain.ts';
import { unique } from './context.ts';

/** What a model is wanted for. */
export type ModelRole = 'talk' | 'write_out' | 'background' | 'vision';
/** Whose choice counts. */
export interface ModelScope {
  /** The run, whose messages can have a choice of their own. */
  id?: string;
  bot: string;
  threadId: string;
  space: string;
  /** It is for the work of the run itself, and not for what looks after it. */
  itself?: true;
  /** What the run has read is done with, and it goes on with what waits for it. */
  isNext?: boolean;
  /** The run that would begin this work, which has none of its own yet: the leave of that one counts (R-637). */
  below?: string;
}
/** The models to ask, in their order. Every choice of a model for a request goes through this one function. */
export type ResolveModels = (role: ModelRole, scope: ModelScope) => Promise<ModelRef[]>;
export interface Picked {
  effort?: ModelEffort;
  chain: ModelRef[];
  /** Those of the chain that were meant to answer. None: whichever does is as good. */
  wanted: ModelRef[];
  /** Of a choice of Automatic's. */
  automatic?: ByAutomatic;
  /** The bot is kept to an agent, or one was named, and nobody of it can be asked: what the owner is told (R-736). */
  why?: string;
  /** The owner named it for this answer, so nobody else is asked for any part of it. */
  isNamed?: true;
  /** What it is for. */
  answers?: Answers;
}
const NOBODY: Picked = { chain: [], wanted: [] };
const ASTRAY =
  'This is a part of the work of a bot that is kept to one agent, and this bot does not work with only that one any more. Nobody was asked. Ask for it again, or keep both bots to the same agent under Models.';
const GIVEN_ANOTHER =
  'This bot was given another agent while it was at work on this, so the one that it had was asked nothing more. Send it again, and its new one answers.';
export type PickModels = (role: ModelRole, scope: ModelScope) => Promise<Picked>;

/**
 * Whether the work of a bot that is kept to one agent would now be done by another one, as the owner can have changed the
 * bot since its work was begun, and for a part of the work of another bot that one too (R-736). `refs`: those that are about
 * to be asked, which were chosen a while ago or anew since. `answers`: what they were chosen for, where that is known.
 * Null: nothing stands against it; else what the owner is told.
 */
export function astray(
  p: { store: () => Store; roster?: () => Roster | null; choice: () => ModelChoice | null },
  run: Run,
  refs: readonly ModelRef[] = [],
  answers?: Answers,
): string | null {
  const isOwn = (ref: ModelRef): boolean => p.choice()?.mayWork(run, ref, answers) ?? true;
  return partAstray(p, run, refs) ?? (refs.length === 0 || refs.some(isOwn) ? null : GIVEN_ANOTHER);
}
/** The same by the agent of the bot that gave the part. */
function partAstray(
  p: Parameters<typeof astray>[0],
  { link, parentId, bot }: Run,
  refs: readonly ModelRef[],
): string | null {
  const roster = p.roster?.() ?? null;
  if (link !== 'spawn' || parentId === undefined || roster === null) return null;
  const { from, isWith } = p.store().readTx((r) => {
    const from = findRun(r, parentId)?.bot;
    return { from, isWith: from === undefined || mayTakePart(r, roster, from, bot) };
  });
  const mayAsk = (ref: ModelRef): boolean => from === undefined || (p.choice()?.mayAsk(from, ref) ?? true);
  return isWith && refs.every(mayAsk) ? null : ASTRAY;
}

declare module '../host.ts' {
  interface PortMap {
    /** For a part that asks before a run begins which models it would have (L14). */
    pickModels: PickModels;
  }
}

/**
 * What a run that nobody waits for goes by: whose choice counts, and the models that its automation names itself. Null:
 * somebody waits for it. The choice of its lane asks here too, so that both speak of the same models.
 */
export function aloneWork(
  r: Reader,
  run: Run,
  role: ModelRole,
): { role: ModelRole; own: readonly ModelRef[] } | null {
  if (run.attended && run.parentId === undefined) return null;
  const root = run.rootId === run.id ? run : findRun(r, run.rootId);
  const work = role !== 'talk' || root === null ? null : automationWork(r, root);
  // The usual model of an automation is the one for work in the background (rule 21).
  return { role: work?.model === 'background' ? 'background' : role, own: work?.models ?? [] };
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
  leaveCovers?: (run: { id: string; attended: boolean }, account?: string) => boolean;
  /** Without it no bot is kept to anything. */
  roster?: () => Roster | null;
}): PickModels {
  const named = (chain: readonly ModelRef[], space: string): ModelRef[] =>
    withSignIns(p.control(), chain, space);
  const isWriting = (threadId: string): boolean =>
    p.store().readTx((r) => r.prepare('SELECT model_choice FROM threads WHERE id = ?').get([threadId]))?.[
      'model_choice'
    ] === 'writing';
  const mayAsk = (bot: string, ref: ModelRef): boolean => p.choice()?.mayAsk(bot, ref) ?? true;
  const pick = async (
    role: ModelRole,
    { id, bot, threadId, space, itself, isNext }: ModelScope,
    alone?: NonNullable<Where['alone']>,
  ): Promise<Picked> => {
    // Also refuses a bot that does not work in this space.
    const { model } = await p.sources().bot(bot, space);
    const where: Where = {
      ...{ bot, threadId, space },
      ...(id === undefined ? {} : { runId: id }),
      ...(itself === undefined ? {} : { itself }),
      ...(isNext === undefined ? {} : { isNext }),
      ...(alone === undefined ? {} : { alone }),
    };
    const choice = p.choice();
    const first = choice?.resolve(role, where);
    // Right after a start the programs of the plans have not been looked at yet, and nobody else may answer.
    const isEarly = first?.isKept === true && first.chain.length === 0;
    if (isEarly) await choice?.agents.known();
    const found = isEarly ? choice?.resolve(role, where) : first;
    // Nothing chosen for pictures: the talk goes on with those of its models that can see them.
    if (role === 'vision')
      return found?.role === role ? { chain: found.chosen, wanted: meant(found) } : NOBODY;
    if (found !== undefined && found.outcome !== 'none')
      return {
        // Where the task chose, the line under the answer says who gave it, and nobody stands in for anybody.
        ...{ chain: found.chain, wanted: found.automatic === undefined ? meant(found) : [] },
        ...(found.automatic === undefined ? {} : { automatic: found.automatic }),
        ...(found.effort === undefined ? {} : { effort: found.effort }),
        ...(found.isKept === true && found.chain.length === 0 ? { why: found.why } : {}),
        ...(found.isNamed === true ? { isNamed: true as const } : {}),
        ...(found.answers === undefined ? {} : { answers: found.answers }),
      };
    const { primary, fallback, writing, background } = model;
    const own = { talk: isWriting(threadId) ? writing : undefined, write_out: writing, background }[role];
    const chain = unique(named([...(own === undefined ? [] : [own]), primary, ...fallback], space));
    return { chain: chain.filter((ref) => mayAsk(bot, ref)), wanted: [] };
  };
  return async (role, scope) => {
    const { id, space, below } = scope;
    const { run, work, above } = p.store().readTx((r) => {
      const found = id === undefined ? null : findRun(r, id);
      const above = below === undefined ? null : findRun(r, below);
      return { run: found, work: found === null ? null : aloneWork(r, found, role), above };
    });
    const why = run === null ? null : astray(p, run);
    if (why !== null) return { ...NOBODY, why };
    if (above !== null) {
      const from = { id: above.id, attended: above.attended };
      const covers = (account?: string): boolean => p.leaveCovers?.(from, account) ?? false;
      const found = await pick(role, scope, { plans: covers(), budgetMicro: 0 });
      return covered(found, { own: [], isTold: true, isCovered: covers });
    }
    if (run === null || work === null) return pick(role, scope);
    const found = await pick(work.role, scope);
    // The bot is kept to its agent in what its automations name too.
    const own = named(work.own, space).filter((ref) => mayAsk(scope.bot, ref));
    const isCovered = (account: string): boolean =>
      p.leaveCovers?.({ id: run.id, attended: run.attended }, account) ?? false;
    return covered(found, { own, isTold: p.choice()?.isKept(scope.bot) === true, isCovered });
  };

  /** What is left for work that nobody waits for. */
  function covered(
    found: Picked,
    o: { own: readonly ModelRef[]; isTold: boolean; isCovered: (account: string) => boolean },
  ): Picked {
    const { own, isTold, isCovered } = o;
    const chain = aloneChain(p.control(), own, found.chain, isCovered);
    if (own.length > 0) return { chain, wanted: withoutPlans(p.control(), own.slice(0, 1), isCovered) };
    const isLeft = isTold && chain.length === 0 && found.chain.length > 0;
    // The line under its answer says why Automatic chose so, also when nobody waited for it.
    return {
      ...{ ...found, chain, wanted: withoutPlans(p.control(), found.wanted, isCovered) },
      ...(isLeft ? { why: `The agent that would do this ${NEEDS_LEAVE}. Nobody else was asked.` } : {}),
    };
  }
}
export const modelResolver =
  (pick: PickModels): ResolveModels =>
  async (role, scope) =>
    (await pick(role, scope)).chain;
