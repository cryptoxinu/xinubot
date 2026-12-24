import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import { FakeHelper } from './fake-helper.ts';

/**
 * The real daemon with a Mac that says yes, for the tests of the apps: `node mac-server.ts --data <folder> --port <n>`.
 * For each line `pair` on the input it prints the text of a new QR code. With `--asks` its model asks the owner for an
 * approval with each message, on a port of its own.
 */
if (process.argv.includes('--asks')) await import('./asking-server.ts');
const MAIN = join(import.meta.dirname, '../../src/main.ts');
const daemon = spawn(process.execPath, [MAIN, ...process.argv.slice(2)], {
  stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
  env: { HOME: '/var/empty', TMPDIR: process.env['TMPDIR'] },
});
const mac = new FakeHelper({ fixtures: {}, stream: daemon.stdio[3] as Duplex });
daemon.once('exit', (code) => process.exit(code ?? 1));
process.once('SIGTERM', () => daemon.kill('SIGTERM'));

for await (const line of createInterface(process.stdin)) {
  if (line === 'pair') console.log((await mac.call('daemon.pairing_begin', {})).qr);
}
// The tests are gone.
daemon.kill('SIGTERM');
