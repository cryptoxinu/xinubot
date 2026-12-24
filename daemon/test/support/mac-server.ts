import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import { FakeHelper } from './fake-helper.ts';

/**
 * The real daemon with a Mac that says yes, for the tests of the apps: `node mac-server.ts --data <folder> --port <n>`.
 * For each line `pair` on the input it prints the text of a new QR code. With `--asks` its model asks the owner for an
 * approval with each message, on a port of its own. For a line `house` a simulated house starts beside it, and the code
 * of its desk lamp is printed.
 */
if (process.argv.includes('--asks')) await import('./asking-server.ts');
const MAIN = join(import.meta.dirname, '../../src/main.ts');
const daemon = spawn(process.execPath, [MAIN, ...process.argv.slice(2)], {
  stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
  env: { HOME: '/var/empty', TMPDIR: process.env['TMPDIR'] },
});
const mac = new FakeHelper({ fixtures: {}, stream: daemon.stdio[3] as Duplex });
let house: ChildProcess | undefined;
const end = (): void => {
  house?.kill('SIGTERM');
  daemon.kill('SIGTERM');
};
daemon.once('exit', (code) => {
  house?.kill('SIGTERM');
  process.exit(code ?? 1);
});
process.once('SIGTERM', end);

/** Starts the house in the same data folder and gives the code of its desk lamp once it runs. */
async function startHouse(): Promise<string> {
  const data = process.argv[process.argv.indexOf('--data') + 1] ?? '';
  const main = join(import.meta.dirname, '../../../fakes/house/main.ts');
  const child = spawn(process.execPath, [main, 'simulate', '--data', data], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {},
  });
  house = child;
  let code = '';
  for await (const line of createInterface(child.stdout)) {
    if (line.endsWith('\tDesk lamp')) code = line.split('\t')[0] ?? '';
    if (line.startsWith('The house runs')) break;
  }
  return code;
}

for await (const line of createInterface(process.stdin)) {
  if (line === 'pair') console.log((await mac.call('daemon.pairing_begin', {})).qr);
  if (line === 'house') console.log(await startHouse());
}
// The tests are gone.
end();
