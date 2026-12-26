import type { BrowserService } from '../browser/types.ts';
import type { EngineSignals } from '../engine/types.ts';
import type { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Mandates } from '../policy/mandates/index.ts';
import type { Grants } from '../policy/types.ts';
import type { BlobStore, Store } from '../store/index.ts';
import type { Answers } from '../trackers/answers.ts';
import type { Trackers } from '../trackers/module.ts';

/** What the parts of the errands share. Everything but the clock is there once the daemon is wired. */
export interface ErrandParts {
  clock: Clock;
  newId: ReturnType<typeof idMaker>;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  browser: () => BrowserService;
  mandates: () => Mandates;
  grants: () => Pick<Grants, 'revoke'>;
  answers: () => Answers;
  trackers: () => Pick<Trackers, 'writeRecord'>;
  signals: () => Pick<EngineSignals, 'reviewEnded'>;
}
export const TOOL = 'errand';
