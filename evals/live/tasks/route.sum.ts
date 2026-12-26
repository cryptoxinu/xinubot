// Adds the runs of the suite `task-routes` up to one result: `node evals/live/tasks/route.sum.ts <folder>`, with a
// folder into which `gh run download` put what each run left. It sends nothing.
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KEPT, addUp, readRun } from './route-parts.ts';
import { routed, table } from './route.ts';

const folder = process.argv[2];
if (folder === undefined) throw new Error('give the folder with the results of the runs');
const files = globSync(`**/${KEPT}`, { cwd: folder }).sort();
const reports = addUp(files.map((f) => readRun(readFileSync(join(folder, f), 'utf8'))));
console.log(`${files.length} runs`);
console.log(table(reports));
process.exitCode = reports.every(routed) ? 0 : 1;
