import type { OpenedStore } from '../../src/store/index.ts';

/**
 * For a daemon that a test runs without a Xinu Host: nobody answers for the newest of each signed rule, so each counts by
 * its signature alone. Nothing that ships writes this, and it goes when a Xinu Host answers after all.
 */
export function withoutHost(store: OpenedStore): OpenedStore {
  store.tx((t) => t.prepare("INSERT INTO host_heard (id, by) VALUES (1, 'nobody')").run());
  return store;
}
