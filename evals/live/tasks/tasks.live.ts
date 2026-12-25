// Gives every task that is written to the model of a bot, in the workflow `live.yml` alone. It costs money.
import { OWN_ADDRESS } from '../../../daemon/src/models/profiles.ts';
import { allowed } from '../../../daemon/test/support/no-network.ts';
import { keepLive, tasksFound } from '../../src/live-results.ts';
import { seedOfRun } from '../../src/tasks/draw.ts';
import { TASKS, WAITS_FOR } from '../../src/tasks/manifest.ts';
import type { TaskResult } from '../../src/tasks/score.ts';
import { liveLab } from '../models/lab.ts';
import { Ledger } from '../models/ledger.ts';
import { PROVIDERS } from '../models/providers.ts';
import { mainOf } from '../prefix/count.ts';
import { cleaned, playTasks, table } from './play.ts';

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
const ids = Object.keys(TASKS).filter((id) => !Object.hasOwn(WAITS_FOR, id));
const seed = seedOfRun();
// Until the last one the file says that it is not whole, which the gate refuses.
const keep = (sofar: readonly TaskResult[]): void => keepLive('tasks', tasksFound(sofar, ids), startedAt);
keep([]);
const results = await playTasks({ spec, key, model: model.model, ledger, ids, seed, keep });
console.log(`${spec.slug}, ${model.model}, XINU_SEED=${seed}`);
console.log(table(results));
console.log(ledger.summary());
process.exitCode = tasksFound(results, ids).passed && !ledger.full ? 0 : 1;
