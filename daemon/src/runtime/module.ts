import { onAfterBreak } from '../engine/after-break.ts';
import { BROKE, NOT_SENT, lostText } from '../engine/again.ts';
import { LONG_WORK } from '../engine/go-on.ts';
import { type Reader, findRun, isOwnersTurn } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule, Host } from '../host.ts';
import { isHosted } from '../installation/payer.ts';
import { idMaker } from '../ids.ts';
import { readBounds } from '../model-control/bounds.ts';
import { pickedAt } from '../model-control/chosen-at.ts';
import { speaksFor } from '../model-control/labels.ts';
import type { Resolved } from '../model-control/types.ts';
import type { ModelRef, Skipped } from '../models/types.ts';
import { type OwnTexts, builtInSources, shippedTexts } from '../prompt/built-in-sources.ts';
import type { PromptSources } from '../prompt/types.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { wireTools } from '../tools/wire.ts';
import { aloneChain, withSignIns } from './alone-chain.ts';
import { Checkpoints } from './checkpoint.ts';
import { CodeWorks } from './code-work.ts';
import { Contexts, sameModel } from './context.ts';
import { Judging } from './judging.ts';
import { LateVerdicts } from './late.ts';
import { planQuestions } from './noticing.ts';
import { NativeRuntime } from './native.ts';
import { isPassedOver } from './passed-over.ts';
import { noteReader } from './pictures.ts';
import { planQueuedBusyIn } from './plan-busy-check.ts';
import { planCompactor } from './plan-compaction.ts';
import { PlanLeaves, noticingLimits } from './plan-leaves.ts';
import { Planner } from './planner.ts';
import { firstCostOf } from './first-cost.ts';
import { mountRoutes } from './routes.ts';
import { contextPolicy } from './provider-check.ts';
import { aloneWork, astray, modelPicker, modelResolver } from './resolve-models.ts';
import { type PlanLane, planLanes, registerRuntime } from './runtimes.ts';
import { hasActed, staying } from './same-account.ts';
import { Sessions } from './session.ts';
import { judgeStillOpen } from './still-open.ts';
import { TurnHandlers } from './turn-handlers.ts';
import { Worker } from './worker.ts';

export { registerPlanLane, registerRuntime } from './runtimes.ts';
export { registerCodeWork } from './code-work.ts';
export { registerTurnHandler } from './turn-handlers.ts';
export * from './types.ts';

/** The agent loop: every bot's way from a message to an answer. */
export function agentLoopModule(o: { texts?: OwnTexts } = {}): DaemonModule {
  let late: LateVerdicts | null = null;
  let begin = (): void => undefined;
  return {
    name: 'agent-loop',
    core: true,
    requires: ['engine', 'effects', 'actionStates', 'budget', 'policy'],
    wants: ['modelClient', 'prices'],
    wire(h: Host) {
      const { clock } = h;
      const texts = o.texts ?? shippedTexts();
      const log = () => h.log;
      const store = (): Store => h.store;
      const blobs = (): BlobStore => h.port('blobs');
      const redactor = () => h.port('redactor');
      const { tools, labels, executor } = wireTools(h);
      onAfterBreak();
      const isOn = (module: string): boolean =>
        h.health().some((x) => x.module === module && x.state !== 'degraded');
      h.provide('promptSources', builtInSources({ clock, tools, store, log, texts, isOn }));
      const sources = (): PromptSources => h.port('promptSources');
      const sessions = new Sessions({ clock, log, store, blobs, sources, redactor, harness: texts.harness });
      const contexts = new Contexts(clock, store, blobs, redactor);
      const control = () => h.optional('modelControl');
      const choice = () => h.optional('modelChoice');
      // The owner's signed leaves (R-637): the one engine both plans share, asked read-only here to decide whether a run
      // nobody attends may offer a plan model at all. The reservation and the mark happen later, in the plan runtime.
      const planLeaves = new PlanLeaves({
        store,
        clock,
        isHosted: () => isHosted(h),
        queuedBusy: (account, except) => store().readTx((r) => planQueuedBusyIn(r, h, account, except)),
      });
      // A leave that hangs on a mandate ends when the mandate does, in the mandate's own stop transaction (R-637 points
      // 3, 13). Registered here, from the one core place that holds the engine, so it fires once however many plan
      // modules are loaded; idempotent, so a second plan module's own end would change nothing.
      h.extend('mandates', (m) => m.onStop((t, id) => void planLeaves.endForMandate(t, id)));
      // A leave scoped to one automation ends when that automation goes or a bot replaces it with a free edit of its own
      // (A2): the owner signed it for the work he tapped, which a removal or an unbidden bot edit is not. Wired from the
      // one core place, beside the mandate hook, in the scheduler's own ending transaction; idempotent.
      h.extend('automations', (a) =>
        a.onEnded((t, id) => void planLeaves.endForAutomation(t, id.bot, id.slug)),
      );
      const pickModels = modelPicker({
        ...{ store, sources, control, choice },
        leaveCovers: (run, account) => planLeaves.probe(run, account),
        roster: () => h.optional('roster'),
      });
      h.provide('pickModels', pickModels);
      const resolveModels = modelResolver(pickModels);
      const noteOf = noteReader({ log, redactor, pictures: () => h.optional('pictures') });
      const isAstray = (run: Run, refs: readonly ModelRef[], answers?: readonly string[]): string | null =>
        astray({ store, choice, roster: () => h.optional('roster') }, run, refs, answers);
      const common = {
        astray: isAstray,
        noteOf,
        clock,
        log,
        store,
        blobs,
        redactor,
        labels,
        sessions,
        contexts,
        sources,
        executor,
      };

      const verdicts = (late = new LateVerdicts({ clock, log, store, choice }));
      const asks = {
        client: () => h.port('modelClient'),
        allowed: () => h.port('allowedChain'),
        resolveModels,
      };
      // A bot that is kept to an agent asks no other, whoever would name it (R-736).
      const mayAsk = (bot: string, ref: ModelRef): boolean => choice()?.mayAsk(bot, ref) ?? true;
      const ownModels = (bot: string): ModelRef[] =>
        h
          .port('ownModels')()
          .filter((ref) => mayAsk(bot, ref));
      const asking = { ...common, ...asks, tools, control, ownModels, mayAsk };
      const judging = new Judging({ ...common, ...asks, late: (l) => verdicts.add(l) });
      h.provide('judging', judging);
      const chosenAt = (r: Reader, run: Run): number => choice()?.chosenAt(r, run) ?? 0;
      begin = () => {
        const budget = () => h.port('budget');
        judgeStillOpen({ ...common, ...asks, budget }, (l) => verdicts.add(l, true)).catch((e: unknown) =>
          h.log.error('runtime.still_open', e),
        );
      };
      registerRuntime(
        'native',
        () => new NativeRuntime({ ...asking, chosenAt, judging, pictures: () => h.optional('pictures') }),
      );
      /** The program that runs this model, when it is one of a plan. */
      const planOf = (model: ModelRef): PlanLane | null => {
        const runtime = h.optional('modelControl')?.runtimeOf(model) ?? null;
        return runtime === null ? null : (planLanes.get(runtime) ?? null);
      };
      h.extend('healthParts', (parts) =>
        parts.also(() =>
          store().readTx((r) =>
            noticingLimits(r, clock.now()).map(({ account, title, detail }) => ({
              component: `reading.noticing.${account}`,
              title,
              state: 'ok',
              detail,
            })),
          ),
        ),
      );
      const questions = planQuestions(h, planLeaves, planOf);
      h.provide('noticeOnPlan', questions.notice);
      h.provide('askOnPlan', questions.ask);
      const signInOf = (model: ModelRef): string => model.profile ?? model.provider;
      // A plan sign-in whose program is installed and ready runs on the subscription lane; otherwise the native loop
      // (R-147, audit N1). The lane is also chosen only when the owner has signed that this login bills the plan with
      // paid overage off (LN-4): without that proof the run falls to the native lane with its next model rather than
      // being started on the plan and failing admission. The same signed statement admission reads, read here up front.
      const canRun = (model: ModelRef): boolean => {
        const plan = planOf(model);
        return plan?.ready() === true && plan.billingSafe(signInOf(model));
      };
      /** Those of its chain that nothing stands against now. One whose sign-ins are all paused names none of them. */
      const openOf = ({ chain, skipped }: Pick<Resolved, 'chain' | 'skipped'>): ModelRef[] =>
        chain.filter((r) => !skipped.some((s) => speaksFor(r, s.ref)));
      /** Once the run has acted, each plan of its chain is the one that it was at, and no other of that company (R-148). */
      const stayingFor = (
        run: Run,
        found: Resolved | null,
        chain: readonly ModelRef[],
      ): ((refs: readonly ModelRef[]) => ModelRef[]) =>
        store().readTx((r) => {
          const { firstPlans } = readBounds(r);
          const { bot, space, threadId, id: runId } = run;
          // A choice for the message itself is as old as the run.
          const isNone = found === null || found.from === 'message';
          const picked = isNone ? 0 : pickedAt(r, found, { bot, space, threadId, runId });
          const named = found?.isNamed === true ? found.chain : null;
          return staying(r, runId, chain, {
            // Another account than the one that the bot is kept to, or that was named for this message, is none to stay at.
            mayStay: (ref) => mayAsk(bot, ref) && (named === null || named.some((x) => sameModel(x, ref))),
            runtimeOf: (ref) => control()?.runtimeOf(ref) ?? null,
            chosenAt: (runtime) => Math.max(picked, firstPlans[runtime]?.at ?? 0),
          });
        });
      /** The plans among the models of a run that nobody waits for, whatever a leave allows them today. */
      const allowedFor = (run: Run, readyOnly: boolean): ModelRef[] => {
        const policy = contextPolicy(labels.read(run.threadId).labels, run.space);
        const { bot, space, threadId, id: runId, budgetMicro } = run;
        const work = store().readTx((r) =>
          aloneWork(r, run, run.tier === 'background' ? 'background' : 'talk'),
        );
        if (work === null || isOwnersTurn(run)) return [];
        const where = {
          bot,
          space,
          threadId,
          runId,
          itself: true,
          alone: { plans: true, budgetMicro },
        } as const;
        const found = h.optional('modelChoice')?.resolve(work.role, where, policy) ?? null;
        const own = withSignIns(control(), work.own, space).filter((ref) => mayAsk(bot, ref));
        const all = found?.chain ?? [];
        const stays = stayingFor(run, found, [...own, ...all]);
        const chain = aloneChain(
          control(),
          stays(own),
          stays(all),
          (account) => !readyOnly || planLeaves.probe(run, account),
        );
        if (!readyOnly) return chain.filter(canRun);
        return (control()?.choices(chain, policy) ?? []).flatMap(({ ref, skipped }) =>
          skipped === undefined && (planOf(ref) === null || canRun(ref)) ? [ref] : [],
        );
      };
      const plansOf = (run: Run): string[] => {
        return [...new Set(allowedFor(run, false).map(signInOf))];
      };
      const resolvedFor = (run: Run, isNext: boolean): Resolved | null => {
        // An attended root owner turn always resolves; a run nobody started that way resolves only where a signed leave
        // could cover it (R-637). `isOwnersTurn` is unchanged for its other callers.
        if (!isOwnersTurn(run) && !planLeaves.probe({ id: run.id, attended: run.attended })) return null;
        const policy = contextPolicy(labels.read(run.threadId).labels, run.space);
        const { bot, space, threadId, id: runId, attended } = run;
        const work = store().readTx((r) =>
          aloneWork(r, run, run.tier === 'background' ? 'background' : 'talk'),
        );
        const where = { bot, space, threadId, runId, itself: true, isNext } as const;
        const found = h.optional('modelChoice')?.resolve(work?.role ?? 'talk', where, policy) ?? null;
        if (found === null) return found;
        // Nobody waits for it: those that it asks are the ones that its automation names, then those chosen for that
        // kind of work, and no plan without a leave for that sign-in. The same chain as `modelPicker` gives the run.
        const own = withSignIns(control(), work?.own ?? [], space).filter((ref) => mayAsk(bot, ref));
        const stays = stayingFor(run, found, [...own, ...found.chain]);
        const chain =
          work === null
            ? stays(found.chain)
            : aloneChain(control(), stays(own), stays(found.chain), (account) =>
                planLeaves.probe({ id: runId, attended }, account),
              );
        const isAsFound =
          chain.length === found.chain.length &&
          chain.every((ref, i) => sameModel(ref, found.chain[i] ?? null));
        if (work === null && isAsFound) return found;
        const skipped = (control()?.choices(chain, policy) ?? []).flatMap((c) => c.skipped ?? []);
        const { outcome, why, chosen, role, from, mode } = found;
        const as = { why, chosen, role, from, mode, chain, skipped };
        const now = openOf(as)[0];
        return now === undefined
          ? { ...as, outcome: outcome === 'ok' ? 'exhausted' : outcome }
          : { ...as, outcome: 'ok', now };
      };
      // The lane follows the first model the owner's choice resolves to for this talk — the one that would answer
      // now, after the breakers — and only for an attended root turn (LN-5). A talk set to another model, an
      // unattended or child run, or a plan sign-in that a limit or lapse has passed over all return a non-plan or
      // null model here, so the run stays on the native loop with its next model and L40's line (LN-6).
      const laneModel = (run: Run, isNext: boolean): ModelRef | null => {
        const resolved = resolvedFor(run, isNext);
        if (resolved === null) return null;
        // Of those that nothing stands against, a plan without its program here, or without the owner's word on what it
        // bills, is passed over too: the next may be the plan of another vendor.
        if (resolved.outcome === 'ok')
          return openOf(resolved).find((r) => planOf(r) === null || canRun(r)) ?? resolved.now ?? null;
        // No model resolves now. If one that this talk would ask is a plan sign-in HELD at the breaker — and nothing
        // else can answer — keep the run on the runtime lane so its held-path names the limit and its reset to the owner
        // on this message too, not a bare "no model can be reached now" (LN-33). Any other reason the plan cannot run
        // (space forbids, not signed) stays native.
        const isHeld = ({ ref, why }: Skipped): boolean =>
          (why === 'cooling' || why === 'quota') && planOf(ref)?.planLimited(signInOf(ref)) != null;
        return resolved.skipped.find(isHeld)?.ref ?? null;
      };
      h.provide(
        'planner',
        new Planner({
          store,
          models: () => h.optional('botModels'),
          lane: (model) => (canRun(model) ? 'runtime' : null),
          // The lane is laid when a run begins, and when a word of the owner takes it up again: for what waits.
          laneModel: (run) => laneModel(run, true),
        }),
      );
      // R-637 point 5: the lease engine ends an owner-first wait on the same terms the plan gate began it on. It asks
      // this for the queued-owner half of that question (a planner resolve), so a still-queued owner message holds the
      // wait instead of flapping it. One reentrant read, no write and no model call — safe inside the lease engine's tx.
      h.provide('planQuotaReady', (r, id) => {
        const run = findRun(r, id);
        return (
          run !== null && allowedFor(run, true).some((ref) => planOf(ref)?.planLimited(signInOf(ref)) == null)
        );
      });
      h.provide('planShareUsed', (r, run, account) => {
        if (planLeaves.usedUp(r, run, account) === null) return false;
        const waiting = findRun(r, run.id);
        return (
          waiting !== null && plansOf(waiting).includes(account) && allowedFor(waiting, true).length === 0
        );
      });
      h.provide('planBusyQueued', (r, account, exceptRunId) => planQueuedBusyIn(r, h, account, exceptRunId));
      // Shortens an over-long history with L05's compactor before the plan lane starts (N25/LN-17). Built from the
      // same parts the native runtime compacts with, so a plan turn is cut exactly as a native one is.
      const compact = planCompactor(asking);
      h.provide(
        'worker',
        new Worker({
          ...common,
          checkpoints: new Checkpoints({ ...asking, pickModels }),
          compact,
          // The plan that would answer now, else the one that stands first, whose own words then say what is wrong. What
          // answers now can also be no plan any more: the plans before it are used up, or the owner chose another model
          // while the run waited for them.
          allowed: asks.allowed,
          healthWords: () => h.optional('healthWords'),
          plan: (run, chain, isNext) => {
            const now = laneModel(run, isNext);
            if (now !== null && planOf(now) === null) return null;
            // What has acted is not begun at the first plan either, where that is another account.
            const isBound = store().readTx((r) => hasActed(r, run.id));
            const own = isBound
              ? (resolvedFor(run, isNext)?.chain ?? stayingFor(run, null, chain)(chain))
              : chain;
            const ref = now !== null && canRun(now) ? now : own[0];
            const lane = ref === undefined ? null : planOf(ref);
            return ref === undefined || lane === null ? null : { ref, make: () => lane.make(ref) };
          },
          waitsForPlan: (run) => planLeaves.waitForPlan(run, plansOf(run)),
          allHeld: (run) => {
            const resolved = resolvedFor(run, false);
            if (resolved?.outcome !== 'exhausted') return null;
            const all = store().readTx((r) => h.optional('accountPool')?.held(r, resolved.skipped) ?? null);
            if (all === null) return null;
            return { message: all.message, ...(all.earliest === undefined ? {} : { at: all.earliest.at }) };
          },
          wouldWaitForPlan: (run) => planLeaves.wouldWait(run, plansOf(run)),
          passesOver: (run, ref, chain) =>
            isPassedOver({ store, labels, control, chosenAt, allowed: asks.allowed }, run, ref, chain),
          astray: isAstray,
          handlers: new TurnHandlers({ clock, log, store }),
          codeWorks: new CodeWorks({
            ...{ log, store, executor },
            isForOne: (r, id, space) => choice()?.isForOne(r, id, space) ?? false,
          }),
          need: (module) => h.need(module),
          whyOff: (module) => h.health().find((x) => x.module === module)?.reason,
          codeOff: (module) => h.health().find((x) => x.module === module)?.code,
          deltas: () => h.optional('deltas'),
          isClosed: (thread) => h.optional('vaultUse')?.isRead(thread) === true,
          pickModels,
          choice,
          citations: () => h.optional('citations'),
          mended: (r, runId, text) => h.optional('tasks')?.mended(r, runId, text) ?? text,
          newId: idMaker(clock),
        }),
      );
      // The two buttons of the card with which long work waits. Money is raised by a signature, and never by a tap.
      onNoticeAction(LONG_WORK, (t, card, action, c) => {
        if (action !== 'go_on' && action !== 'stop_here')
          throw new XinuError('unsupported', 'a limit is raised with the signature of the owner');
        h.port('signals').answerHold(t, card, action, c.deviceId);
        return 'stays';
      });
      // One tap sends the order again that a model has not answered. When that cannot be, the notice says why.
      onNoticeAction(BROKE, (t, card, action) => {
        if (action !== 'go_on' || card.kind !== 'notice' || card.runId === undefined)
          throw new XinuError('unsupported', 'this notice has no such button');
        const order = h.port('signals').takeUp(t, card.runId);
        if ('runId' in order) return 'final';
        const text = `${lostText(findRun(t, card.runId)?.stateReason)}${NOT_SENT[order.not]}`;
        t.updateCard(card.id, { body: { ...card.body, text, actions: ['ack'] } });
        return 'stays';
      });
      h.provide('firstCost', firstCostOf({ store, pickModels, prices: () => h.port('prices') }));
      mountRoutes({ clock, store, pickModels, labels, sessions, prices: () => h.port('prices') });
    },
    work() {
      begin();
      return Promise.resolve();
    },
    stop: () => late?.stop() ?? Promise.resolve(),
  };
}
