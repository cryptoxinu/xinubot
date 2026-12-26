import { join } from 'node:path';
import type { Host } from '../../host.ts';
import type { DataDir } from '../../store/datadir.ts';
import { ReaderChild } from './child.ts';
import { pinnedReader } from './pinned.ts';

/** The reader of this build, with its socket among the files of the daemon that nobody else opens. */
export const localReader = (h: Host, dir: DataDir): ReaderChild =>
  new ReaderChild({
    ...{ clock: h.clock, log: () => h.log, pinned: pinnedReader() },
    socket: join(dir.root, 'run', 'reader.sock'),
  });
