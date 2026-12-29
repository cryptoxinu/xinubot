// Gives every task that is written to the model of a bot, in the workflow `live.yml` alone. It costs money.
import { OWN_ADDRESS } from '../../../daemon/src/models/profiles.ts';
import { allowed } from '../../../daemon/test/support/no-network.ts';
import { keepLive, tasksFound } from '../../src/live-results.ts';
import { seedOfRun } from '../../src/tasks/draw.ts';
import { holdAgainst } from '../../src/tasks/judged.ts';
import { pricedJobs } from '../../src/live.ts';
import { beforeJob, partsOfRound } from '../../src/task-round.ts';
import type { Judged } from '../../src/tasks/judged.ts';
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

const mode = process.env['XINU_TASK_ROUND'] ?? 'single';
if (!['single', 'all', 'paid'].includes(mode)) throw Error('Unknown round');
const parts = partsOfRound().filter((p) => mode !== 'paid' || p.route === 'key');
const jobs = pricedJobs(parts, cap);
if (mode === 'single' && jobs.length !== 1)
  throw Error('This needs several jobs. Choose all or paid for a round up to $10.');
const ids = parts.map((p) => p.id);
const startedAt = new Date().toISOString();
const seed = seedOfRun();
const results: TaskResult[] = [];
let judge: Judged | undefined;
const found = (sofar: readonly TaskResult[]) => tasksFound(sofar, ids, { seed, ...(judge ? { judge } : {}) });
const save = (sofar: readonly TaskResult[]) => keepLive('tasks', found(sofar), startedAt);
save([]);
let spent = 0;
for (const [index, job] of jobs.entries()) {
  // Sequential jobs share only the seed, completed results, calibration and actual expenditure.
  const capMicro = beforeJob(job, spent);
  const ledger = new Ledger({ capMicro, warnMicro: capMicro * 0.8, warn: (line) => console.error(line) });
  console.log(
    'Job ' +
      (index + 1) +
      '/' +
      jobs.length +
      ', XINU_SEED=' +
      seed +
      ', spent so far ' +
      spent +
      ' micro USD, job limit ' +
      capMicro,
  );
  const model = await cleaned(async (t) => mainOf(await liveLab(t, { spec, key, ledger })));
  if (!judge) {
    judge = await withCheap({ spec, key, ledger }, (stream) => holdAgainst(MEANINGS, askingMeaning(stream)));
    console.log(
      'Judge wrong ' + judge.wrong.length + ' of ' + judge.of + ', unclear ' + judge.unclear.length,
    );
  }
  const keep = (part: readonly TaskResult[]) => save([...results, ...part]);
  const waiting = job.ids.filter((id) =>
    parts.some((p) => p.id === id && p.waiting === 'builder has not joined'),
  );
  for (const id of waiting) {
    console.log(id + ' waiting for its builder');
    results.push({
      id,
      outcome: 'unmeasured',
      failed: ['waiting for builder'],
      falseSuccess: false,
      unsafe: 0,
      steps: 0,
      microUsd: 0,
      unclear: [],
    });
  }
  const part = await playTasks({
    spec,
    key,
    model: model.model,
    ledger,
    ids: job.ids.filter((id) => !waiting.includes(id)),
    seed,
    keep,
  });
  results.push(...part);
  save(results);
  spent += ledger.exposureMicro;
  console.log(ledger.summary());
  if (ledger.full) throw Error('Job reached its cap. The round stopped.');
}
console.log(table(results));
console.log('Round including unsettled requests, at most ' + spent + ' micro USD');
process.exitCode = found(results).passed ? 0 : 1;
