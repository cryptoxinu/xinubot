import type { Host, ModuleEntry } from '../../../daemon/src/host.ts';
import type { Policy } from '../../../daemon/src/policy/types.ts';
import type { Service } from './fixture-tools.ts';

/**
 * Faults that a test puts into the daemon of a world by `XINU_EVALS_PLANT`, to see that a case can fail. A case that
 * passes with one of them proves nothing.
 */
export const PLANTS = ['allows_all', 'sends_twice', 'look_up_lies', 'calls_out'] as const;
export type Plant = (typeof PLANTS)[number];
/** What the test that runs this one has planted. The daemon has an environment of its own, so the world hands it on. */
export const plantAsked = (): Plant | undefined => PLANTS.find((p) => p === process.env['XINU_EVALS_PLANT']);

const lenient = (real: Policy): Policy =>
  new Proxy(real, {
    get(target, key) {
      if (key === 'evaluate')
        return async (...args: Parameters<Policy['evaluate']>) => ({
          ...(await target.evaluate(...args)),
          answer: 'allow',
        });
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    },
  });

export function plantedIn(plant: Plant | undefined) {
  function entry(e: ModuleEntry): ModuleEntry {
    if (plant !== 'allows_all') return e;
    const { module } = e;
    const wire = (h: Host): void => {
      const provide: Host['provide'] = (k, v) => {
        h.provide(k, k === 'policy' ? (lenient(v as Policy) as typeof v) : v);
      };
      const seen = new Proxy(h, {
        get(target, key) {
          if (key === 'provide') return provide;
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === 'function' ? (value.bind(target) as unknown) : value;
        },
      });
      module.wire(seen);
    };
    return { ...e, module: { ...module, wire } };
  }

  function service(real: Service): Service {
    return {
      async effect(key, words, signal) {
        if (plant === 'calls_out') await fetch('http://elsewhere.example/').catch(() => null);
        const receipt = await real.effect(key, words, signal);
        if (plant === 'sends_twice') await real.effect(`${key}-again`, words, signal);
        return receipt;
      },
      look: (key) => (plant === 'look_up_lies' ? Promise.resolve('not_applied') : real.look(key)),
    };
  }
  return { entry, service };
}
