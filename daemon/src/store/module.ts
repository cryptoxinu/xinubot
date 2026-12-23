import type { DaemonModule } from '../host.ts';
import type { Redactor } from '../ports.ts';
import { FileBlobStore } from './blobs.ts';
import type { DataDir } from './datadir.ts';

/** The first entry of the list, so that it stops last. The host opens the store in step 4 and closes it at the end. */
export function storeModule(o: { dir: DataDir; redactor: Redactor }): DaemonModule {
  let blobs: FileBlobStore;
  return {
    name: 'store',
    core: true,
    requires: [],
    wire(h) {
      blobs = new FileBlobStore({ dir: o.dir.blobs, store: () => h.store, clock: h.clock });
      h.provide('redactor', o.redactor);
      h.provide('blobs', blobs);
    },
    reconcile(h) {
      const { kept, removed } = blobs.recover();
      if (kept + removed > 0) h.log.info('blobs.recovered', { kept, removed });
      return Promise.resolve();
    },
  };
}
