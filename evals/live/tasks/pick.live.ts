// Asks real models which task the owner's requests are for, in the workflow `live.yml` alone. It costs money.
import { notAsked, table } from '../skills/find.ts';
import { askProviders } from '../skills/providers.ts';
import { askPicks, picked } from './pick.ts';

await askProviders({
  ...{ ask: askPicks, passed: picked, none: notAsked },
  table: (reports) => table(reports, picked),
});
