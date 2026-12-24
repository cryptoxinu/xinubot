import type { Logger } from '../log.ts';
import type { Store } from '../store/index.ts';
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
