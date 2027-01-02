import { join } from 'node:path';
import type { DaemonModule } from '../../host.ts';
import { Http } from '../../web/http.ts';
import { registerConnection } from '../registry.ts';
import { bringSuites } from '../suites/bring.ts';
import { Drives } from './drives.ts';
import { googleDrive } from './google.ts';
import { microsoftDrive } from './microsoft.ts';
import { pickedDrive } from './picked.ts';
import type { CloudFiles } from './types.ts';

/** A separate registration. On since 2027-01-01 by the owner's decision; the live account trial is still owed. */
export const GOOGLE_PICKED: { open: boolean } = { open: true };

declare module '../../host.ts' {
  interface PortMap {
    cloudFiles: CloudFiles;
  }
}

/**
 * The part "Files" of Google and of Microsoft. It brings the suites as mail does (`suites/bring.ts`). Its files
 * are found and taken by `find_file` (`daemon/src/find/cloud-source.ts`), so it has no tool of its own.
 */
export function cloudFilesModule(o: {
  /** The data folder. */
  folder: string;
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
  /**
   * Google with single files that the owner picks, for the day on which Google does not let this program read all of a
   * drive. The build switch and a protocol fixture are the only callers.
   */
  picks?: true;
}): DaemonModule {
  let made: Drives | null = null;
  return {
    name: 'cloud-files',
    core: false,
    requires: [],
    wants: ['connections', 'workspace', 'guardedDialer'],
    wire(h) {
      const { clock } = h;
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const parts = [googleDrive, microsoftDrive];
      const isPicking = o.picks === true;
      const drives = new Drives(
        {
          ...{ clock, http, quarantine: join(o.folder, 'quarantine'), store: () => h.store },
          ...{ connections: () => h.port('connections'), workspace: () => h.port('workspace') },
          blobs: () => h.port('blobs'),
        },
        isPicking ? [...parts, pickedDrive] : parts,
      );
      made = drives;
      h.provide('cloudFiles', drives);
      bringSuites(() => h.port('connections').ask);
      for (const drive of parts) registerConnection(drives.descriptor(drive));
      if (isPicking) registerConnection(drives.picked());
    },
    work() {
      made?.sweep();
      return Promise.resolve();
    },
  };
}
