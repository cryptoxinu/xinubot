import { writeOrigin } from '../engine/origin.ts';
import type { NewUsage } from '../engine/types.ts';
import { QUIET } from '../engine/usage.ts';
import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { ContextPolicy, ModelRef } from '../models/types.ts';
import { TODAY, type PlanLeaves } from './plan-leaves.ts';
import { contextPolicy } from './provider-check.ts';
import type { PlanLane } from './runtimes.ts';

export interface NoticeRequest {
  space: string;
  bot: string;
  threadId: string;
  system: string;
  body: string;
  signal: AbortSignal;
  ms: number;
}
export interface NoticeTurn extends NoticeRequest {
  runId: string;
  policy: ContextPolicy;
  mark: () => boolean;
  usage: (counts: NewUsage) => void;
}
declare module '../host.ts' {
  interface PortMap {
    /** Undefined selects the ordinary judge. Null means the plan deferred or tried it, so do not replay. */
    noticeOnPlan: (input: NoticeRequest) => Promise<string | null | undefined>;
  }
}

/** R-666. Only the internal Today judge calls this. No caller supplies a run, an origin, a provider or tools.
 * The owner chose this recurring check. Mail being classified is private, untrusted data, never an order.
 * As with the key judge, the row is for accounting only. No worker may pick up or replay a classification. */
export function noticing(
  h: Host,
  leaves: PlanLeaves,
  planOf: (ref: ModelRef) => PlanLane | null,
): (input: NoticeRequest) => Promise<string | null | undefined> {
  const newId = idMaker(h.clock);
  return async (input) => {
    const { threadId, space, bot, signal } = input;
    if (signal.aborted) return null;
    const policyOf = (): ContextPolicy => ({
      ...contextPolicy(h.port('labels').read(threadId).labels, space),
      private: true,
    });
    const policy = policyOf();
    // A leave never opens Apple Health to a plan or to the fallback judge (R-642).
    if (policy.health) return null;
    if (leaves.unavailable !== undefined) return undefined;
    const where = { space, bot, threadId, alone: { plans: true, budgetMicro: 0 } };
    const chain = h.optional('modelChoice')?.resolve('background', where, policy).chain ?? [];
    const choices = h.optional('modelControl')?.choices(chain, policy) ?? [];
    const work = { bot, automation: null, mandate: null };
    const ref = choices.find(
      ({ ref, skipped }) =>
        skipped === undefined &&
        (planOf(ref) === null ||
          (ref.profile !== undefined && h.store.readTx((r) => leaves.coversWork(r, work, ref.profile)))),
    )?.ref;
    if (ref?.profile === undefined) return undefined;
    const account = ref.profile;
    const lane = planOf(ref);
    if (lane === null) return undefined;
    if (
      !lane.ready() ||
      !lane.billingSafe(account) ||
      lane.notice === undefined ||
      lane.planLimited(account) !== null
    )
      return null;
    const runId = newId('run');
    if (leaves.ownerBusy(account, runId)) return null;
    const made = h.store.tx((t) => {
      if (
        !leaves.canNotice(t, account) ||
        t.prepare("SELECT 1 FROM runs WHERE thread_id = ? AND state = 'queued'").get([threadId]) !==
          undefined ||
        t
          .prepare('SELECT 1 FROM threads WHERE id = ? AND space = ? AND bot = ?')
          .get([threadId, space, bot]) === undefined
      )
        return false;
      // Set its origin while queued and finish it in the same transaction. No worker can ever take it.
      t.prepare(
        `INSERT INTO runs (id,root_id,thread_id,bot,space,source,mode,attended,state,model,lane,budget_micro,
        spent_micro,generation,created_at)
        VALUES (?1,?1,?2,?3,?4,'automation','ask',0,'queued','','runtime',0,0,0,?5)`,
      ).run([runId, threadId, bot, space, h.clock.now()]);
      writeOrigin(t, runId, 'proactive');
      t.prepare("UPDATE runs SET state = 'succeeded', ended_at = created_at WHERE id = ?").run([runId]);
      return leaves.look(t, { id: runId, attended: false }, account);
    });
    if (!made) return null;
    const stepId = TODAY + runId;
    const held = leaves.reserve({ runId, stepId, attempt: 0, account, attended: false });
    if ('refused' in held) return null;
    const { id } = held.turn;
    const budget = h.port('budget').beside();
    let marked = false;
    let usage: NewUsage | null = null;
    try {
      const ticket = budget.reserve({
        runId,
        stepId: QUIET + stepId,
        attempt: 0,
        amountMicro: 0,
        priceVersion: 0,
        provider: ref.provider,
        model: ref.model,
        profile: account,
      });
      if (!ticket.ok) return null;
      try {
        return await lane.notice(ref, {
          ...input,
          runId,
          policy,
          mark: () => {
            if (signal.aborted || marked || !lane.billingSafe(account) || lane.planLimited(account) !== null)
              return false;
            // The thread may have acquired another label while the program started.
            if (h.port('allowedChain')([ref], policyOf()).length === 0) return false;
            marked = 'ok' in leaves.send(id, account);
            return marked;
          },
          usage: (counts) => {
            usage = counts;
          },
        });
      } finally {
        budget.settle(ticket.id, usage);
      }
    } finally {
      if (marked) leaves.settle(id);
      else leaves.release(id);
    }
  };
}
