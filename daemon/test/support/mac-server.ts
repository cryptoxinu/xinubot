import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import { FakeHelper } from './fake-helper.ts';

/**
 * The real daemon with a Mac that says yes, for the tests of the apps: `node mac-server.ts --data <folder> --port <n>`.
 * For each line `pair` on the input it prints the text of a new QR code. With `--asks` its model asks the owner for an
 * approval with each message, on a port of its own. For a line `house` a simulated house starts beside it, and the code
 * of its desk lamp is printed, for `door` that of its front door. `door locks`, `door sticks`, `door stays` and
 * `door opens` go to that door, and are printed when they are done.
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

let words: AsyncIterator<string> | undefined;
const codes = new Map<string, string>();
/** Starts the house in the same data folder and returns once it runs. */
async function startHouse(): Promise<void> {
  const data = process.argv[process.argv.indexOf('--data') + 1] ?? '';
  const main = join(import.meta.dirname, '../../../fakes/house/main.ts');
  const child = spawn(process.execPath, [main, 'simulate', '--data', data], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: {},
  });
  house = child;
  words = createInterface(child.stdout)[Symbol.asyncIterator]();
  for (let line = await words.next(); line.done !== true; line = await words.next()) {
    if (line.value.startsWith('The house runs')) return;
    const [code = '', name = ''] = line.value.split('\t');
    codes.set(name, code);
  }
}
async function tellDoor(word: string): Promise<string> {
  house?.stdin?.write(`${word}\n`);
  const done = await words?.next();
  return done?.done === false ? done.value : 'the house is gone';
}

for await (const line of createInterface(process.stdin)) {
  if (line === 'pair') console.log((await mac.call('daemon.pairing_begin', {})).qr);
  if (line === 'house') {
    await startHouse();
    console.log(codes.get('Desk lamp'));
  }
  if (line === 'door') console.log(codes.get('Front door'));
  if (line.startsWith('door ')) console.log(await tellDoor(line.slice('door '.length)));
}
// The tests are gone.
end();
