import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import type { LinkPlace } from '@xinu/proto';
import { FakeHelper } from './fake-helper.ts';
import { freePort } from './program.ts';

/**
 * The real daemon with a Mac that says yes, for the tests of the apps: `node mac-server.ts --data <folder>`, on the port
 * of `--port <n>` or on a free one. For each line `pair` on the input it prints the text of a new QR code. With `--asks`
 * its model asks the owner for an approval with each message, on a port of its own. For a line `house` a simulated house
 * starts beside it, and the code of its desk lamp is printed, for `door` that of its front door. `door locks`,
 * `door sticks`, `door stays` and `door opens` go to that door, and are printed when they are done.
 *
 * With `--link` the word `pair` is followed by the place that the code names, as JSON, and each list of who may call
 * over the link is printed too, after the word `admit`.
 */
if (process.argv.includes('--asks')) await import('./asking-server.ts');
const MAIN = join(import.meta.dirname, '../../src/main.ts');
const isLinked = process.argv.includes('--link');
const args = process.argv.slice(2).filter((a) => a !== '--link');
if (!args.includes('--port')) args.push('--port', String(await freePort()));
const daemon = spawn(process.execPath, [MAIN, ...args], {
  stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
  env: { HOME: '/var/empty', TMPDIR: process.env['TMPDIR'] },
});
const mac = new FakeHelper({ fixtures: {}, stream: daemon.stdio[3] as Duplex });
if (isLinked) mac.onAdmitted = () => console.log(`admit ${JSON.stringify(mac.admitted)}`);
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
  if (line.startsWith('pair')) {
    const link = isLinked ? { link: JSON.parse(line.slice('pair '.length)) as LinkPlace } : {};
    console.log((await mac.call('daemon.pairing_begin', link)).qr);
  }
  if (line === 'house') {
    await startHouse();
    console.log(codes.get('Desk lamp'));
  }
  if (line === 'door') console.log(codes.get('Front door'));
  if (line.startsWith('door ')) console.log(await tellDoor(line.slice('door '.length)));
}
// The tests are gone.
end();
