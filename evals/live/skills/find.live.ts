// Asks real models for the skills of the held-out sentences, in the workflow `live.yml` alone. It costs money.
import { askAll, passed } from './find.ts';
import { askProviders } from './providers.ts';

await askProviders(askAll, passed);
