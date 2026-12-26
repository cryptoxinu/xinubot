import type { DaemonModule } from '../host.ts';
import { setAccessManifest } from '../policy/registries.ts';
import { accessRow, permissionsRow } from './setup.ts';
import { Manifests } from './covers.ts';
import { MANIFESTS, readManifests } from './manifest.ts';

export * from './index.ts';

/** What the choice "Full access" turns on (R-196). `folder`: for a test, which has manifests of its own. */
export function accessModule(o: { folder?: string } = {}): DaemonModule {
  return {
    name: 'access',
    core: true,
    requires: ['policy', 'toolRegistry'],
    wire(h) {
      const manifests = new Manifests(readManifests(o.folder ?? MANIFESTS));
      h.provide('accessManifest', manifests);
      setAccessManifest(manifests);
      h.extend('setupRows', (rows) => {
        rows.fill('access', () => h.store.readTx(accessRow));
        rows.fill('permissions', () =>
          permissionsRow(manifests.current().manifest, h.optional('hostStatus')?.health() ?? null),
        );
      });
    },
  };
}
