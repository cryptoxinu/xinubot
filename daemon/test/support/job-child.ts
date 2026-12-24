import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { systemClock } from '../../src/clock.ts';
import { jobEnvironment } from '../../src/tools/shell/developer.ts';
import { JOB_LIMITS, MacSandbox } from '../../src/tools/shell/runner.ts';

/** A daemon that starts one job and is killed while it runs. Arguments: the folder of its workspaces, and the command. */
const [workspaces = '', command = ''] = process.argv.slice(2);
const run = join(workspaces, 'run_01JZ0000000000000000000000');
const folder = join(run, 'jobs/one');
const files = join(run, 'files');
for (const path of [folder, files]) mkdirSync(path, { recursive: true });
writeFileSync(join(folder, 'command'), command);
const log = { info: () => undefined, error: () => undefined };
const sandbox = new MacSandbox({ clock: systemClock, log, developer: null, runtime: null });
sandbox.holds(true);
await sandbox.run(
  {
    ...{ folder, commandFile: join(folder, 'command'), cwd: files, env: jobEnvironment(files, null) },
    reach: { readFiles: [], readRoots: [], writeRoots: [files], noStart: [], noRead: [] },
    limits: JOB_LIMITS,
  },
  new AbortController().signal,
);
