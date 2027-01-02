import type { HealthComponent } from '@xinu/proto';
import { isPartOf } from '../engine/health.ts';
import type { Logger } from '../log.ts';
import type { Store } from '../store/index.ts';
import { profileKey } from './breakers.ts';
import type { Profiles } from './profiles.ts';
import type { ModelHealth } from './types.ts';

/** What is wrong with a provider, a profile or a model. Each change is one `health.changed` event. */
export class Health {
  readonly #store: () => Store;
  readonly #log: () => Logger;
  readonly #now = new Map<string, ModelHealth>();

  constructor(store: () => Store, log: () => Logger) {
    this.#store = store;
    this.#log = log;
  }

  set(component: string, state: ModelHealth['state'], detail: string): void {
    const before = this.#now.get(component);
    if (before?.state === state && before.detail === detail) return;
    if (state === 'ok') {
      if (before === undefined) return;
      this.#now.delete(component);
    } else this.#now.set(component, { component, state, detail });
    this.#log().info('models.health', { component, state, detail });
    this.#store().tx((t) =>
      t.append({ type: 'health.changed', payload: { component: `models/${component}`, state, detail } }),
    );
  }

  list(): ModelHealth[] {
    return [...this.#now.values()];
  }
}

/** What is old or was not read is for the page of the models: they answer all the same. */
const ANSWERS: ReadonlySet<ModelHealth['state']> = new Set(['ok', 'outdated', 'unverified']);

/**
 * For `GET /health`: what does not answer. A fault of a sign-in that the owner has removed or paused since is none, and
 * nobody would report its end.
 */
export function modelFaults(
  all: readonly ModelHealth[],
  { profiles, faults }: ReturnType<Profiles['read']>,
): HealthComponent[] {
  const used = profiles.filter((p) => !p.paused);
  const stands = ({ component: c, state }: ModelHealth): boolean => {
    if (c === 'order' || faults.some((f) => c === f.profile || c.endsWith(`/${f.profile}`))) return true;
    // A price belongs to the model of a provider, whichever sign-in asks for it.
    if (state === 'unpriced') return used.some((p) => c.startsWith(`${p.provider}/`));
    return used.some((p) => isPartOf(c, profileKey(p)));
  };
  return all
    .filter((m) => !ANSWERS.has(m.state) && stands(m))
    .map((m): HealthComponent => ({ ...m, component: `models/${m.component}` }));
}
