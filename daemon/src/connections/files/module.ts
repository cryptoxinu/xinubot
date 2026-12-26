import { join } from 'node:path';
import type { DaemonModule } from '../../host.ts';
import { Http } from '../../web/http.ts';
import { registerConnection } from '../registry.ts';
import { bringSuites } from '../suites/bring.ts';
import { Drives } from './drives.ts';
import { googleDrive } from './google.ts';
import { microsoftDrive } from './microsoft.ts';
import type { CloudFiles } from './types.ts';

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
}): DaemonModule {
  let made: Drives | null = null;
  return {
    name: 'cloud-files',
    core: false,
    requires: ['connections', 'workspace', 'guardedDialer'],
    wire(h) {
      const { clock } = h;
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const all = [googleDrive, microsoftDrive];
      const drives = new Drives(
        {
          ...{ clock, http, quarantine: join(o.folder, 'quarantine'), store: () => h.store },
          ...{ connections: () => h.port('connections'), workspace: () => h.port('workspace') },
          blobs: () => h.port('blobs'),
        },
        all,
      );
      made = drives;
      h.provide('cloudFiles', drives);
      bringSuites(() => h.port('connections').ask);
      for (const drive of all) registerConnection(drives.descriptor(drive));
    },
    work() {
      made?.sweep();
      return Promise.resolve();
    },
  };
}
