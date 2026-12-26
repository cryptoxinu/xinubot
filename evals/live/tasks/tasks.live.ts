// Gives every task that is written to the model of a bot, in the workflow `live.yml` alone. It costs money.
import { OWN_ADDRESS } from '../../../daemon/src/models/profiles.ts';
import { allowed } from '../../../daemon/test/support/no-network.ts';
import { keepLive, tasksFound } from '../../src/live-results.ts';
import { seedOfRun } from '../../src/tasks/draw.ts';
import { holdAgainst } from '../../src/tasks/judged.ts';
import { TASKS } from '../../src/tasks/manifest.ts';
import { MEANINGS } from '../../src/tasks/meanings.ts';
import type { TaskResult } from '../../src/tasks/score.ts';
import { liveLab } from '../models/lab.ts';
import { Ledger } from '../models/ledger.ts';
import { PROVIDERS } from '../models/providers.ts';
import { mainOf } from '../prefix/count.ts';
import { askingMeaning } from './meaning.ts';
import { cleaned, playTasks, table, withCheap } from './play.ts';

const cap = Number(process.env['XINU_LIVE_CAP_DOLLARS']);
if (!(cap > 0 && cap <= 5)) throw new Error('XINU_LIVE_CAP_DOLLARS must be more than 0 and at most 5');
const spec = PROVIDERS.find((p) => p.slug === 'anthropic');
const key = process.env['XINU_LIVE_ANTHROPIC_KEY'] ?? '';
// Read once; no command that a task runs finds it.
delete process.env['XINU_LIVE_ANTHROPIC_KEY'];
if (spec === undefined || key === '') throw new Error('the environment "live" has no secret for the tasks');
allowed.add(new URL(OWN_ADDRESS[spec.wire] ?? '').hostname);

const startedAt = new Date().toISOString();
const capMicro = cap * 1_000_000;
const ledger = new Ledger({ capMicro, warnMicro: capMicro * 0.8, warn: (line) => console.error(line) });
// The one that the product itself suggests for a bot. Reading the catalogue costs nothing.
const model = await cleaned(async (t) => mainOf(await liveLab(t, { spec, key, ledger })));
const ids = Object.keys(TASKS);
const seed = seedOfRun();
// Before the first task: a job that ends early has spent the money, and with the seed the run can be had again.
console.log(`${spec.slug}, ${model.model}, XINU_SEED=${seed}`);
// The judge first, against answers whose meaning is known: what it says of the tasks is worth no more than that.
const judge = await withCheap({ spec, key, ledger }, (stream) =>
  holdAgainst(MEANINGS, askingMeaning(stream)),
);
console.log(
  `The judge: ${judge.wrong.length} of ${judge.of} labelled answers wrong, ${judge.unclear.length} unclear`,
);
// Until the last one the file says that it is not whole, which the gate refuses.
const found = (sofar: readonly TaskResult[]) => tasksFound(sofar, ids, { seed, judge });
const keep = (sofar: readonly TaskResult[]): void => keepLive('tasks', found(sofar), startedAt);
keep([]);
const results = await playTasks({ spec, key, model: model.model, ledger, ids, seed, keep });
console.log(table(results));
console.log(ledger.summary());
process.exitCode = found(results).passed && !ledger.full ? 0 : 1;
