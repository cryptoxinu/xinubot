/** Runs in the place of the daemon of a try-out, starts another program, and stays until somebody ends it. */
import { spawn } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const data = process.argv[process.argv.indexOf('--data') + 1] ?? '';
const other = spawn('/bin/sleep', ['600'], { stdio: 'ignore' });
writeFileSync(join(data, 'pid.new'), String(other.pid));
renameSync(join(data, 'pid.new'), join(data, 'pid'));
setInterval(() => undefined, 1000);
