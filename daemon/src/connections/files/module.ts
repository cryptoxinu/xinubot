import { join } from 'node:path';
import type { DaemonModule } from '../../host.ts';
import { Http } from '../../web/http.ts';
import { googleGuide } from '../guides/google.ts';
import { microsoftGuide } from '../guides/microsoft.ts';
import { registerConnection, registerGuide, registerSuite } from '../registry.ts';
import { googleSuite } from '../suites/google.ts';
import { microsoftSuite } from '../suites/microsoft.ts';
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
 * The part "Files" of Google and of Microsoft. It is the first part of both, so it brings the suites and their guides;
 * mail and calendar (L20a, L21) register descriptors of their own and nothing else. It has no tool: that is `find_file`.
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
        },
        all,
      );
      made = drives;
      h.provide('cloudFiles', drives);
      registerSuite(googleSuite(() => h.port('connections').ask));
      registerSuite(microsoftSuite());
      registerGuide(googleGuide);
      registerGuide(microsoftGuide);
      for (const drive of all) registerConnection(drives.descriptor(drive));
    },
    work() {
      made?.sweep();
      return Promise.resolve();
    },
  };
}
