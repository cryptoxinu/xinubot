import { LONG_WORK } from '../engine/go-on.ts';
import { XinuError } from '../errors.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { type OwnTexts, builtInSources, shippedTexts } from '../prompt/built-in-sources.ts';
import type { PromptSources } from '../prompt/types.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { wireTools } from '../tools/wire.ts';
import { Checkpoints } from './checkpoint.ts';
import { Contexts } from './context.ts';
import { NativeRuntime } from './native.ts';
import { noteReader } from './pictures.ts';
import { Planner } from './planner.ts';
import { mountRoutes } from './routes.ts';
import { modelPicker, modelResolver } from './resolve-models.ts';
import { registerRuntime } from './runtimes.ts';
import { Sessions } from './session.ts';
import { TurnHandlers } from './turn-handlers.ts';
import { Worker } from './worker.ts';

export { registerRuntime } from './runtimes.ts';
export { registerTurnHandler } from './turn-handlers.ts';
export * from './types.ts';

/** The agent loop: every bot's way from a message to an answer. */
export function agentLoopModule(o: { texts?: OwnTexts } = {}): DaemonModule {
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

      const asking = {
        ...{ ...common, tools, control },
        client: () => h.port('modelClient'),
        allowed: () => h.port('allowedChain'),
      };
      registerRuntime('native', () => new NativeRuntime({ ...asking, resolveModels }));
      h.provide('planner', new Planner({ store, clock, models: () => h.optional('botModels') }));
      h.provide(
        'worker',
        new Worker({
          ...common,
          checkpoints: new Checkpoints({ ...asking, pickModels }),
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
      mountRoutes({ clock, store, pickModels, labels, sessions, prices: () => h.port('prices') });
    },
  };
}
