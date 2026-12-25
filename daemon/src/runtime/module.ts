import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { type OwnTexts, builtInSources, shippedTexts } from '../prompt/built-in-sources.ts';
import type { PromptSources } from '../prompt/types.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { wireTools } from '../tools/wire.ts';
import { Contexts } from './context.ts';
import { LateVerdicts } from './late.ts';
import { NativeRuntime } from './native.ts';
import { noteReader } from './pictures.ts';
import { Planner } from './planner.ts';
import { mountRoutes } from './routes.ts';
import { modelPicker, modelResolver } from './resolve-models.ts';
import { registerRuntime } from './runtimes.ts';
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
      const sessions = new Sessions({ clock, log, store, blobs, sources, harness: texts.harness });
      const contexts = new Contexts(clock, store, blobs);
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
      begin = () => {
        const budget = () => h.port('budget');
        judgeStillOpen({ ...common, ...asks, budget }, (l) => verdicts.add(l, true)).catch((e: unknown) =>
          h.log.error('runtime.still_open', e),
        );
      };
      registerRuntime(
        'native',
        () =>
          new NativeRuntime({
            ...{ ...common, tools },
            ...asks,
            control,
            chosenAt: (r, run) => choice()?.chosenAt(r, run) ?? 0,
            late: (l) => verdicts.add(l),
          }),
      );
      h.provide('planner', new Planner({ store, clock, models: () => h.optional('botModels') }));
      h.provide(
        'worker',
        new Worker({
          ...common,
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
      mountRoutes({ clock, store, pickModels, labels, sessions, prices: () => h.port('prices') });
    },
    work() {
      begin();
      return Promise.resolve();
    },
    stop: () => late?.stop() ?? Promise.resolve(),
  };
}
