import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { macSystem } from './mac-system.ts';
import { type Answer, type Proc, isMark, membersAgain, membersOf, signalMember, sweep } from './members.ts';

/**
 * The keeper of one job: a small program of ours beside the sandbox, that no job can reach. It finds and ends what
 * belongs to the job, at the word of the daemon, and by itself once the daemon is gone and its pipe ends. A job gives
 * it nothing to read. Arguments: the mark of the job, and the folder for the record that Stop reads, or nothing.
 */
const [mark = '', records = ''] = process.argv.slice(2);
const SWEEP_MS = 2000;
/** A job that was just being started when the daemon died gets into its sandbox a moment later. */
const LATE_MS = 500;

if (!isMark(mark)) throw new Error('this is no mark of a job');
const system = macSystem(mark);
const record = records === '' ? null : join(records, `${process.pid}.json`);
if (record !== null) {
  const [startedAt, startedMicros] = (system.now(process.pid)?.started ?? '0.0').split('.').map(Number);
  // Only this one folder: a data folder that is gone by now does not come back, and then there is no keeper.
  try {
    mkdirSync(records, { mode: 0o700 });
  } catch (e) {
    if (!existsSync(records)) throw e;
  }
  const text = JSON.stringify({ pid: process.pid, startedAt, startedMicros, role: 'job', group: false });
  writeFileSync(`${record}.new`, text, { mode: 0o600 });
  renameSync(`${record}.new`, record);
}

let [all, last]: [number, Proc[]] = [0, []];
const say = (members: Proc[]): void => {
  last = members;
  process.stdout.write(`${JSON.stringify({ all, members } satisfies Answer)}\n`);
};
/** With the count of all processes, for which each of them is asked. */
const sayAll = (members: Proc[]): void => {
  all = system.ids().length;
  say(members);
};
const finish = (): void => {
  sweep(system, SWEEP_MS);
  system.pause(LATE_MS);
  const left = sweep(system, SWEEP_MS);
  if (record !== null) rmSync(record, { force: true });
  process.exit(left.length === 0 ? 0 : 1);
};

process.stdout.on('error', () => undefined);
for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(name, finish);
createInterface({ input: process.stdin })
  .on('line', (order) => {
    if (order === 'end') return sayAll(sweep(system, SWEEP_MS));
    if (order === 'peek') return say(membersAgain(system, last));
    const members = membersOf(system);
    if (order === 'term') for (const p of members) signalMember(system, p, 'SIGTERM');
    sayAll(members);
  })
  .on('close', finish);
// The first answer also shows that the system answers.
sayAll([]);
