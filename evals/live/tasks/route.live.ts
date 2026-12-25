// Sends sentences of the owner to their homes with real models in the loop. It costs money, so in CI it runs in the
// workflow `live.yml` alone. Another set of the same form can be given as a file: `node route.live.ts <set.yaml>`.
// All of it costs more than one run may, so a run asks one provider, and `XINU_LIVE_PART` cuts the sentences.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { routesLoad } from '../../src/live.ts';
import { OUT, commitNow } from '../../src/runner.ts';
import { askProviders } from '../skills/providers.ts';
import { KEPT, partOf, runOf, setOf } from './route-parts.ts';
import { askRoutes, notAsked, ownSentences, routed, sentencesOf, table } from './route.ts';

const file = process.argv[2];
const all = file === undefined ? ownSentences() : sentencesOf(file);
const part = process.env['XINU_LIVE_PART'] ?? '1/1';
const sentences = partOf(all, part);
console.log(`part ${part}: ${sentences.length} of ${all.length} sentences`);
const commit = commitNow();
const reports = await askProviders({
  load: await routesLoad(sentences),
  ask: (lab, main) => askRoutes(lab, main, sentences),
  ...{ passed: routed, table, none: notAsked },
});
mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, KEPT),
  `${JSON.stringify(runOf({ commit, set: setOf(all), part }, reports), null, 2)}\n`,
);
