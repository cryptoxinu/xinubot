// Shows real models the pages that `draw.ts` wrote and `XinuKit` drew (R-408), in the workflow `live.yml` alone. It
// costs money.
import { mkdirSync, writeFileSync } from 'node:fs';
import { askProviders } from '../skills/providers.ts';
import { numberOf, readDrawings } from './draw.ts';
import { askLook, lookLoad, notAsked, passed, table } from './look.ts';
import { pagesOf } from './pages.ts';

const [number, folder = ''] = process.argv.slice(2);
const pages = pagesOf(numberOf(number));
const drawings = readDrawings(folder, pages);
const reports = await askProviders({
  load: lookLoad(),
  ask: (lab, model) => askLook(lab, model, pages, drawings),
  ...{ passed, table, none: notAsked },
});
mkdirSync('evals/out', { recursive: true });
writeFileSync('evals/out/look.json', JSON.stringify({ number, reports }, null, 2));
