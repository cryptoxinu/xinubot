import type { Host } from '../../host.ts';
import { modelPicker, modelResolver } from '../../runtime/resolve-models.ts';
import type { WriterParts } from './writer.ts';

/** In `wire`: with what a single request without tools is made, by the model that talks or by the one behind it. */
export function callParts(h: Host, role: 'talk' | 'background'): WriterParts {
  const chain = modelResolver(
    modelPicker({
      ...{ store: () => h.store, sources: () => h.port('promptSources') },
      ...{ control: () => h.optional('modelControl'), choice: () => h.optional('modelChoice') },
    }),
  );
  return {
    ...{ clock: h.clock, log: () => h.log, redactor: () => h.port('redactor') },
    ...{ client: () => h.port('modelClient'), allowed: () => h.port('allowedChain') },
    budget: () => h.port('budget'),
    chain: async (of) => {
      const pick = h.optional('pickModels');
      return pick === null ? chain(role, of) : (await pick(role, of)).chain;
    },
    plan: (q) => h.optional('askOnPlan')?.(q) ?? Promise.resolve(undefined),
  };
}
