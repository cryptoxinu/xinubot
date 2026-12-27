import type { HomeRepo } from '../bots/home-repo.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { OwnJobs } from '../scheduler/own-jobs.ts';
import type { Store } from '../store/index.ts';

/** What every part of the systems works with. */
export interface SystemParts {
  store: () => Store;
  clock: Clock;
  log: () => Pick<Logger, 'error' | 'info'>;
  home: () => HomeRepo;
  /** The folder `home/` on the disk. */
  root: string;
  jobs: () => OwnJobs;
  /** In a start without the scheduler nothing begins, and later each step asks its system first, so it goes without it. */
  halts: OwnJobs['halt'];
  /** Where a step reports, for the same start: nobody knows it there. */
  talkOf: OwnJobs['talkOf'];
}
