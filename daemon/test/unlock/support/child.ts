import { LOCK } from '../../../src/unlock/open.ts';
import { asMain } from '../../support/as-main.ts';

// The daemon in a process that a test can kill, with the lock of the owner's apps switched on.

LOCK.open = true;
await asMain({ entries: (all) => all });
