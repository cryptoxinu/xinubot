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
    const control = h.optional('modelControl');
    if (control === null) return undefined;
    const choices = control.choices(chain, policy);
    const work = { bot, automation: null, mandate: null };
    // Only a durable send ends the choice. An ordinary model in this order
    // belongs to the key judge, which has its own budget and admission.
    let deferred = false;
    for (const { ref, skipped } of choices) {
      if (signal.aborted) return null;
      if (skipped !== undefined) continue;
      const lane = planOf(ref);
      if (lane === null) return undefined;
      const account = ref.profile;
      if (account === undefined || !h.store.readTx((r) => leaves.coversWork(r, work, account))) continue;
      deferred = true;
      const available = () => lane.ready() && lane.billingSafe(account) && lane.planLimited(account) === null;
      if (!available() || lane.notice === undefined) continue;
      const runId = newId('run');
      if (leaves.ownerBusy(account, runId)) continue;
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
      if (!made) continue;
      const stepId = TODAY + runId;
      const held = leaves.reserve({ runId, stepId, attempt: 0, account, attended: false });
      if ('refused' in held) continue;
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
          const answer = await lane.notice(ref, {
            ...input,
            runId,
            policy,
            mark: () => {
              if (signal.aborted || marked || !available()) return false;
              // The thread may have acquired another label while the program started.
              const current = policyOf();
              const choice = control.choices([ref], current)[0];
              if (
                current.health ||
                h.port('allowedChain')([ref], current).length === 0 ||
                choice === undefined ||
                choice.skipped !== undefined ||
                choice.ref.profile !== account
              )
                return false;
              marked = 'ok' in leaves.send(id, account);
              return marked;
            },
            usage: (counts) => {
              usage = counts;
            },
          });
          if (marked) return answer;
          if (policyOf().health) return null;
        } finally {
          budget.settle(ticket.id, usage);
        }
      } finally {
        if (marked) leaves.settle(id);
        else leaves.release(id);
      }
    }
    return deferred ? null : undefined;
  };
}
