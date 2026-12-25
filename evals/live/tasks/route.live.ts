// Sends sentences of the owner to their homes with real models in the loop. It costs money, so in CI it runs in the
// workflow `live.yml` alone. Another set of the same form can be given as a file: `node route.live.ts <set.yaml>`.
import { askProviders } from '../skills/providers.ts';
import { askRoutes, notAsked, ownSentences, routed, sentencesOf, table } from './route.ts';

const file = process.argv[2];
const sentences = file === undefined ? ownSentences() : sentencesOf(file);
await askProviders({
  ask: (lab, main) => askRoutes(lab, main, sentences),
  ...{ passed: routed, table, none: notAsked },
});
