// Asks real models for the skills of the held-out sentences, in the workflow `live.yml` alone. It costs money.
import { skillsLoad } from '../../src/live.ts';
import { askAll, notAsked, passed, table } from './find.ts';
import { askProviders } from './providers.ts';

await askProviders({ load: await skillsLoad(), ask: askAll, passed, table, none: notAsked });
