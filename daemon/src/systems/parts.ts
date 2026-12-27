import type { HomeRepo } from '../bots/home-repo.ts';
import type { Logger } from '../log.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { OwnJobs } from '../scheduler/own-jobs.ts';
import type { BlobStore, Store } from '../store/index.ts';

/** What every part of the systems works with. */
export interface SystemParts {
  store: () => Store;
  clock: Clock;
  log: () => Pick<Logger, 'error' | 'info'>;
  home: () => HomeRepo;
  /** The folder `home/` on the disk. */
  root: string;
  jobs: () => OwnJobs;
  /** The pictures of the pages. */
  blobs: () => BlobStore;
  redactor: () => Pick<Redactor, 'redactJson'>;
}
