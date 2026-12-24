// Asks real models which task the owner's requests are for, in the workflow `live.yml` alone. It costs money.
import { askProviders } from '../skills/providers.ts';
import { askPicks, picked } from './pick.ts';

await askProviders(askPicks, picked);
