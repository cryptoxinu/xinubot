import type { HomeRepo } from '../bots/home-repo.ts';
import type { Roster } from '../bots/roster.ts';
import type { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { ModelChoice } from '../model-control/module.ts';
import type { ModelControl } from '../models/types.ts';
import type { Mandates } from '../policy/mandates/index.ts';
import type { Clock } from '../ports.ts';
import type { PlanLeaves } from '../runtime/plan-leaves.ts';
import type { BlobStore, Store } from '../store/index.ts';
import type { AutomationFiles } from './digest.ts';
import type { BeginTask, TaskForm } from './forms.ts';

/** What every part of the scheduler works with. */
export interface Parts {
  store: () => Store;
  clock: Clock;
  log: () => Pick<Logger, 'error' | 'info'>;
  newId: ReturnType<typeof idMaker>;
  home: () => HomeRepo;
  /** The files as they lie on the disk. */
  files: Pick<AutomationFiles, 'read'>;
  roster: () => Pick<Roster, 'find' | 'list'>;
  mandates: () => Mandates;
  blobs: () => BlobStore;
  modelControl: () => Pick<ModelControl, 'profiles' | 'choices'> | null;
  modelChoice: () => Pick<ModelChoice, 'resolve' | 'nameOf' | 'mayAsk'> | null;
  /** What the owner's signed leave lets such work draw on (R-637). */
  planLeaves: () => Pick<PlanLeaves, 'coversWork'>;
  /** L89c. */
  taskForm: () => TaskForm | null;
  beginTask: () => BeginTask | null;
}
