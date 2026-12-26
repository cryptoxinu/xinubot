import { LONG_WORK } from '../engine/go-on.ts';
import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { ModelRef, Skipped } from '../models/types.ts';
import { type OwnTexts, builtInSources, shippedTexts } from '../prompt/built-in-sources.ts';
import type { PromptSources } from '../prompt/types.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { wireTools } from '../tools/wire.ts';
import { Checkpoints } from './checkpoint.ts';
import { Contexts } from './context.ts';
import { Judging } from './judging.ts';
import { LateVerdicts } from './late.ts';
import { NativeRuntime } from './native.ts';
import { isPassedOver } from './passed-over.ts';
import { noteReader } from './pictures.ts';
import { planCompactor } from './plan-compaction.ts';
import { Planner } from './planner.ts';
import { firstCostOf } from './first-cost.ts';
import { mountRoutes } from './routes.ts';
import { contextPolicy } from './provider-check.ts';
import { modelPicker, modelResolver } from './resolve-models.ts';
import { registerRuntime, runtimes } from './runtimes.ts';
import { Sessions } from './session.ts';
import { judgeStillOpen } from './still-open.ts';
import { TurnHandlers } from './turn-handlers.ts';
import { Worker } from './worker.ts';

export { registerRuntime } from './runtimes.ts';
export { registerTurnHandler } from './turn-handlers.ts';
export * from './types.ts';

/** The agent loop: every bot's way from a message to an answer. */
export function agentLoopModule(o: { texts?: OwnTexts } = {}): DaemonModule {
  let late: LateVerdicts | null = null;
  let begin = (): void => undefined;
  return {
    name: 'agent-loop',
    core: true,
    requires: ['engine', 'effects', 'actionStates', 'budget', 'modelClient', 'prices', 'policy'],
    wire(h: Host) {
      const { clock } = h;
      const texts = o.texts ?? shippedTexts();
      const log = () => h.log;
      const store = (): Store => h.store;
      const blobs = (): BlobStore => h.port('blobs');
      const redactor = () => h.port('redactor');
      const { tools, labels, executor } = wireTools(h);
      const isOn = (module: string): boolean =>
        h.health().some((x) => x.module === module && x.state !== 'degraded');
      h.provide('promptSources', builtInSources({ clock, tools, store, log, texts, isOn }));
      const sources = (): PromptSources => h.port('promptSources');
      const sessions = new Sessions({ clock, log, store, blobs, sources, redactor, harness: texts.harness });
      const contexts = new Contexts(clock, store, blobs, redactor);
      const control = () => h.optional('modelControl');
      const choice = () => h.optional('modelChoice');
      const pickModels = modelPicker({ store, sources, control, choice });
      h.provide('pickModels', pickModels);
      const resolveModels = modelResolver(pickModels);
      const noteOf = noteReader({ log, redactor, pictures: () => h.optional('pictures') });
      const common = {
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
      const asking = { ...common, ...asks, tools, control };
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
      // A plan sign-in whose program is installed and ready runs on the subscription lane; otherwise the
      // native loop (R-147, audit N1). `runtimeOf` reads the model's profile; `claudePlan.ready` the install.
      // The lane is also chosen only when the owner has signed that this login bills the plan with paid overage
      // off (LN-4): without that proof the run falls to the native lane with its next model rather than being
      // started on the plan and failing admission. The same signed statement admission reads, read here up front.
      const lane = (model: ModelRef): 'runtime' | null => {
        const runtime = h.optional('modelControl')?.runtimeOf(model) ?? null;
        if (runtime === null) return null;
        const plan = h.optional('claudePlan');
        if (plan?.ready() !== true) return null;
        return plan.billingSafe(model.profile ?? model.provider) ? 'runtime' : null;
      };
      // The lane follows the first model the owner's choice resolves to for this talk — the one that would answer
      // now, after the breakers — and only for an attended root turn (LN-5). A talk set to another model, an
      // unattended or child run, or a plan sign-in that a limit or lapse has passed over all return a non-plan or
      // null model here, so the run stays on the native loop with its next model and L40's line (LN-6).
      const laneModel = (run: Run): ModelRef | null => {
        if (!run.attended || run.parentId !== undefined) return null;
        const choice = h.optional('modelChoice');
        if (choice === null) return null;
        const policy = contextPolicy(labels.read(run.threadId).labels, run.space);
        const resolved = choice.resolve(
          'talk',
          { bot: run.bot, space: run.space, threadId: run.threadId, runId: run.id },
          policy,
        );
        if (resolved.outcome === 'ok') return resolved.now ?? null;
        // No model resolves now. If one that this talk would ask is a plan sign-in HELD at the breaker — and nothing
        // else can answer — keep the run on the runtime lane so its held-path names the limit and its reset to the owner
        // on this message too, not a bare "no model can be reached now" (LN-33). Any other reason the plan cannot run
        // (space forbids, not signed) stays native.
        const mc = h.optional('modelControl');
        const plan = h.optional('claudePlan');
        const isHeld = ({ ref, why }: Skipped): boolean =>
          (why === 'cooling' || why === 'quota') &&
          mc?.runtimeOf(ref) != null &&
          plan?.planLimited(ref.profile ?? ref.provider) != null;
        return resolved.skipped.find(isHeld)?.ref ?? null;
      };
      h.provide(
        'planner',
        new Planner({
          store,
          clock,
          models: () => h.optional('botModels'),
          lane,
          laneModel,
        }),
      );
      // Shortens an over-long history with L05's compactor before the plan lane starts (N25/LN-17). Built from the
      // same parts the native runtime compacts with, so a plan turn is cut exactly as a native one is.
      const compact = planCompactor(asking);
      h.provide(
        'worker',
        new Worker({
          ...common,
          checkpoints: new Checkpoints({ ...asking, pickModels }),
          compact,
          // The plan model that would answer now stands first in the chain the runtime asks; else the one already
          // first, whose own words then say what is wrong (BR8-1). Only one plan ships here, so its runtime is the
          // one registered for the lane.
          plan: (run, chain) => {
            const now = laneModel(run);
            const ref = now !== null && lane(now) === 'runtime' ? now : chain[0];
            const make = runtimes.get('runtime');
            return ref === undefined || make === undefined ? null : { ref, make };
          },
          passesOver: (run, ref, chain) =>
            isPassedOver({ store, labels, control, chosenAt, allowed: asks.allowed }, run, ref, chain),
          handlers: new TurnHandlers({ clock, log, store }),
          need: (module) => h.need(module),
          whyOff: (module) => h.health().find((x) => x.module === module)?.reason,
          deltas: () => h.optional('deltas'),
          pickModels,
          choice,
          citations: () => h.optional('citations'),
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
