import type { JsonObject, Labels } from '@xinu/proto';
import { writeOrigin } from '../engine/origin.ts';
import { findRun, isOwnersTurn } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { schemaPrompt, shapeCheck } from '../models/schema.ts';
import { textTokens } from '../prompt/estimate.ts';
import { unionLabels } from '../store/tx.ts';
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
interface Question extends NoticeRequest {
  runId: string;
  chain: ModelRef[];
  labels: Labels;
  stepId?: string;
  output: JsonObject;
  mayHaveMore?: true;
  maxOutputTokens: number;
}
type Reply = Promise<string | null | undefined>;
export type AskOnPlan = (input: Question) => Reply;
export interface NoticeTurn extends NoticeRequest {
  ownersTurn: boolean;
  sessionId: string;
  maxOutputTokens?: number;
  runId: string;
  policy: ContextPolicy;
  mark: () => boolean;
  usage: (counts: NewUsage) => void;
}
declare module '../host.ts' {
  interface PortMap {
    /** Undefined selects the ordinary judge. Null means the plan deferred or tried it, so do not replay. */
    noticeOnPlan: (input: NoticeRequest) => Reply;
    /** A tool-free question within a real run. Authority comes from that run alone. */
    askOnPlan: AskOnPlan;
  }
}

export function planQuestions(
  h: Host,
  leaves: PlanLeaves,
  planOf: (ref: ModelRef) => PlanLane | null,
): { notice: (input: NoticeRequest) => Reply; ask: AskOnPlan } {
  const newId = idMaker(h.clock);

  // The scheduled Today check alone creates an already ended accounting row (R-666).
  // Mail being classified is private data, never the origin of an order.
  function today({ threadId, space, bot }: NoticeRequest, runId: string, account: string): boolean {
    return h.store.tx((t) => {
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
  }
  async function ask(input: NoticeRequest, q?: Question): Reply {
    const { threadId, space, bot, signal } = input;
    if (signal.aborted) return null;
    const control = h.optional('modelControl');
    if (control === null) return undefined;
    if (q !== undefined && !q.chain.some((ref) => control.runtimeOf(ref) !== null)) return undefined;
    const runOf = () => (q === undefined ? null : h.store.readTx((r) => findRun(r, q.runId)));
    const run = runOf();
    if (
      q !== undefined &&
      (run === null || run.threadId !== threadId || run.space !== space || run.bot !== bot)
    )
      return undefined;
    const owner = run !== null && isOwnersTurn(run);
    const policyOf = (): ContextPolicy => {
      const labels = h.port('labels').read(threadId).labels;
      return q === undefined
        ? { ...contextPolicy(labels, space), private: true }
        : contextPolicy(unionLabels(labels, q.labels), space);
    };
    const policy = policyOf();
    if (policy.health) return null;
    if (!owner && leaves.unavailable !== undefined) return undefined;
    const where = { space, bot, threadId, alone: { plans: true, budgetMicro: 0 } };
    const chain = q?.chain ?? h.optional('modelChoice')?.resolve('background', where, policy).chain ?? [];
    const choices = control.choices(chain, policy);
    const output =
      q === undefined
        ? null
        : (h.port('redactor').redactJson(q.output, 'provider', { thread: threadId, inMemory: true })
            .value as JsonObject);
    const check = output === null ? null : shapeCheck(output, q?.mayHaveMore);
    const body =
      output === null
        ? input.body
        : h.port('redactor').redact(input.body, 'provider', { thread: threadId, isOwners: true }).text +
          '\n\n' +
          schemaPrompt(output);
    const requestBytes = Buffer.byteLength(input.system) + Buffer.byteLength(body);
    // Only a durable send ends the choice. An ordinary model in this order
    // belongs to the key judge, which has its own budget and admission.
    let deferred = false;
    for (const { ref, skipped } of choices) {
      if (signal.aborted) return null;
      if (skipped !== undefined) continue;
      const lane = planOf(ref);
      if (lane === null) return undefined;
      const account = ref.profile;
      if (account === undefined) continue;
      if (
        q === undefined &&
        !h.store.readTx((r) => leaves.coversWork(r, { bot, automation: null, mandate: null }, account))
      )
        continue;
      deferred = true;
      const available = () => lane.ready() && lane.billingSafe(account) && lane.planLimited(account) === null;
      if (!available() || lane.notice === undefined) continue;
      const runId = run?.id ?? newId('run');
      if (!owner && leaves.ownerBusy(account, runId)) continue;
      if (q === undefined && !today(input, runId, account)) continue;
      const model = q === undefined ? undefined : control.models(account).find((m) => m.model === ref.model);
      const maxOutputTokens =
        q === undefined
          ? undefined
          : Math.min(q.maxOutputTokens, model?.maxOutputTokens ?? q.maxOutputTokens);
      if (
        model?.notInPlan === true ||
        (model !== undefined &&
          textTokens(input.system) + textTokens(body) + (maxOutputTokens ?? 0) > model.contextTokens)
      )
        continue;
      // Two independent readings of one answer (e.g. the budget) can share a tool step,
      // but must not share a session directory or the identity of a plan turn.
      const sessionId = newId('stp');
      const stepId = q === undefined ? TODAY + runId : sessionId;
      const held = owner
        ? null
        : leaves.reserve({ runId, stepId, attempt: 0, account, attended: run?.attended ?? false });
      if (held !== null && 'refused' in held) continue;
      const id = held?.turn.id;
      const budget =
        q === undefined
          ? h.port('budget').beside()
          : q.stepId === undefined
            ? h.port('budget').quiet()
            : h.port('budget');
      let marked = false;
      let usage: NewUsage | null = null;
      try {
        const ticket = budget.reserve({
          runId,
          stepId: q === undefined ? QUIET + stepId : (q.stepId ?? stepId),
          requestBytes,
          attempt: 0,
          amountMicro: 0,
          priceVersion: 0,
          provider: ref.provider,
          model: ref.model,
          profile: account,
        });
        if (!ticket.ok) {
          if (q?.stepId !== undefined)
            throw new XinuError('out_of_budget', `the limit "${ticket.limit}" is reached`, {
              limit: ticket.limit,
            });
          return null;
        }
        try {
          const answer = await lane.notice(ref, {
            ...{ space, bot, threadId, signal, system: input.system, body, ms: input.ms },
            ...{ runId, sessionId, ownersTurn: owner },
            ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
            policy,
            mark: () => {
              if (signal.aborted || !available()) return false;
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
              if (q !== undefined) {
                const now = runOf();
                if (
                  now === null ||
                  now.threadId !== threadId ||
                  now.space !== space ||
                  now.bot !== bot ||
                  isOwnersTurn(now) !== owner
                )
                  return false;
              }
              // A test of the program went out on the first yes, so the turn stays used whatever is said now.
              if (marked) return id === undefined || 'ok' in leaves.goesOn(id, account);
              marked = id === undefined ? owner : 'ok' in leaves.send(id, account);
              return marked;
            },
            usage: (counts) => {
              usage = { ...counts, requestBytes };
            },
          });
          if (marked) return signal.aborted || answer === null || check?.(answer) != null ? null : answer;
          if (policyOf().health) return null;
        } finally {
          budget.settle(ticket.id, usage);
        }
      } finally {
        if (id !== undefined) {
          if (marked) leaves.settle(id);
          else leaves.release(id);
        }
      }
    }
    return deferred ? null : undefined;
  }
  return { notice: (input) => ask(input), ask: (q) => ask(q, q) };
}
