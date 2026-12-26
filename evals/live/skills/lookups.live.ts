// Asks real models whether they take the tools for the weather and for places, in the workflow `live.yml` alone. It costs money.
import { lookupsLoad } from '../../src/live.ts';
import { notAsked, passed, table } from './find.ts';
import { askLookups } from './lookups.ts';
import { askProviders } from './providers.ts';

await askProviders({ load: await lookupsLoad(), ask: askLookups, passed, table, none: notAsked });
