// Has real models answer the hard messages of the vault's intake, in the workflow `live.yml` alone. It costs money.
import { askProviders } from '../skills/providers.ts';
import { loadOf, notAsked, passed, playCatch, table } from './catch.ts';

await askProviders({ load: await loadOf(), ask: playCatch, passed, table, none: notAsked });
