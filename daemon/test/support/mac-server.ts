import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import type { LinkPlace } from '@xinu/proto';
import { FakeHelper } from './fake-helper.ts';
import { freePort } from './program.ts';

/**
 * The real daemon with a Mac that says yes, for the tests of the apps: `node mac-server.ts --data <folder>`, on the port
 * of `--port <n>` or on a free one. For each line `pair` on the input it prints the text of a new QR code. With `--asks`
 * its model asks the owner for an approval with each message, on a port of its own. With `--link` the word `pair` is
 * followed by the place that the code names, as JSON, and each list of who may call over the link is printed too, after
 * the word `admit`.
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
daemon.once('exit', (code) => process.exit(code ?? 1));
process.once('SIGTERM', () => daemon.kill('SIGTERM'));

for await (const line of createInterface(process.stdin)) {
  if (!line.startsWith('pair')) continue;
  const link = isLinked ? { link: JSON.parse(line.slice('pair '.length)) as LinkPlace } : {};
  console.log((await mac.call('daemon.pairing_begin', link)).qr);
}
// The tests are gone.
daemon.kill('SIGTERM');
