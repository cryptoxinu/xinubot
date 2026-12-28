import { SITES } from '../../src/connections/sites.ts';
import { asMain } from './as-main.ts';

// The daemon as it ships, with the switch of the sites on, in a process that a test can kill.
SITES.open = true;
await asMain({ entries: (all) => all });
