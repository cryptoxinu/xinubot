import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isMain } from './lib.ts';

/**
 * Leaves a trace when the app stops answering while the screen tests of the phone run. The tests say what they do at every
 * step, so a silence is a test that waits for the app. After `SILENT` seconds the app is sampled, which shows where its
 * threads stand. Starting the app is often that slow, so the sample goes when the tests speak again before `LONG`.
 * After `LONG` a second one shows whether anything moved, and both stay.
 */
export const SILENT = 11;
export const LONG = 20;
/** Of one job. The first ones are the ones to read: what comes after a silence is often its consequence. */
export const KEPT = 5;
/** The head of a sample has the threads. All of a job stay below 3 MB, and packed they are a tenth of it. */
export const BYTES = 200_000;

export type Act = 'first' | 'second' | 'drop' | undefined;

/** Says what to do at each look. `quiet` is how many seconds the tests have been silent. */
export function steps(): (quiet: number, runs: boolean) => Act {
  let state: 'speaks' | 'sampled' | 'kept' = 'speaks';
  let kept = 0;
  let before = 0;
  return (quiet, runs) => {
    const spoke = quiet < before || quiet < SILENT;
    before = quiet;
    if (spoke) {
      const was = state;
      state = 'speaks';
      return was === 'sampled' ? 'drop' : undefined;
    }
    if (!runs) return undefined;
    if (state === 'speaks' && kept < KEPT) {
      state = 'sampled';
      return 'first';
    }
    if (state === 'sampled' && quiet >= LONG) {
      state = 'kept';
      kept += 1;
      return 'second';
    }
    return undefined;
  };
}

const run = (command: string, ...args: string[]): string => {
  const { stdout, stderr, error } = spawnSync(command, args, {
    ...{ encoding: 'utf8', maxBuffer: 64e6, timeout: 30_000 },
  });
  return stdout || stderr || (error?.message ?? '');
};
const pidOf = (...how: string[]): string => /^\d+/.exec(run('pgrep', ...how))?.[0] ?? '';

/** Three seconds of a process. The file is the superuser's, as the sample is, until it is given to us. */
function sample(pid: string, file: string): void {
  const said = pid === '' ? 'it does not run' : run('sudo', '-n', 'sample', pid, '3', '5', '-file', file);
  if (existsSync(file)) run('sudo', '-n', 'chmod', 'a+rw', file);
  else writeFileSync(file, `no sample: ${said}\n`);
  if (statSync(file).size > BYTES) truncateSync(file, BYTES);
}

/** What the tests said last. */
function lastWords(file: string): string {
  const handle = openSync(file, 'r');
  try {
    const { size } = fstatSync(handle);
    const buffer = Buffer.alloc(Math.min(size, 2000));
    readSync(handle, buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString('utf8').split('\n').slice(-6).join('\n');
  } finally {
    closeSync(handle);
  }
}

/** Looks every two seconds, until it is ended with the tests. */
async function watch(said: string, folder: string): Promise<void> {
  const next = steps();
  let number = 1;
  for (;;) {
    await sleep(2000);
    const quiet = (Date.now() - statSync(said).mtimeMs) / 1000;
    const app = quiet < SILENT ? '' : pidOf('-nf', '/Xinu Bot[.]app/Xinu Bot');
    const act = next(quiet, app !== '');
    const at = join(folder, String(number));
    if (act === 'drop') rmSync(at, { recursive: true, force: true });
    if (act === 'first') {
      mkdirSync(at, { recursive: true });
      const load = loadavg()
        .map((n) => n.toFixed(0))
        .join(' ');
      writeFileSync(join(at, 'when.txt'), `${new Date().toISOString()}, load ${load}\n${lastWords(said)}`);
      sample(app, join(at, 'app-1.txt'));
    }
    if (act === 'second') {
      sample(app, join(at, 'app-2.txt'));
      sample(pidOf('-nx', 'SpringBoard'), join(at, 'springboard.txt'));
      number += 1;
    }
  }
}

if (isMain(import.meta.url)) {
  const [said = '', folder = ''] = process.argv.slice(2);
  await watch(said, folder);
}
