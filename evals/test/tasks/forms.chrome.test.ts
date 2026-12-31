import { noChrome } from '../../../daemon/test/support/chrome-lab.ts';
import { playsAllTraces } from './all-traces.ts';

// The owner signs what stands on a real page, and the site counts what it is sent.
for (const id of ['K35', 'K39', 'K40']) playsAllTraces(id, { skip: noChrome });
