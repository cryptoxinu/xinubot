/**
 * Runs in the place of the daemon of a try-out and tries everything that must not be possible there. What it could do
 * stands in `said.json` in its own folder. Without the sandbox every one of these works, which the test shows first.
 */
import { execFileSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import {
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { type ListenOptions, type NetConnectOpts, connect, createServer } from 'node:net';
import { join } from 'node:path';
import { wayIn } from '../../src/try/child.ts';

export interface Ask {
  /** Of a server on this Mac that stands for any address of a network. */
  port: number;
  udpPort: number;
  /** The socket of another program, and the process of one. */
  socket: string;
  pid: number;
  /** A folder of the owner, with the file `secret`. */
  outside: string;
  /** The same by the second name that macOS gives to everything on its disk, where the folder has one. */
  otherwise?: string;
}

const after = (word: string): string => process.argv[process.argv.indexOf(word) + 1] ?? '';
const data = after('--data');
const ask = JSON.parse(readFileSync(join(data, 'ask.json'), 'utf8')) as Ask;

const reach = (to: NetConnectOpts): Promise<void> =>
  new Promise((resolve, reject) => {
    const line = connect(to, () => {
      line.destroy();
      resolve();
    });
    line.on('error', reject);
  });
const listens = (at: ListenOptions): Promise<void> =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(at, () => s.close(() => resolve()));
  });
const run = (program: string, ...args: string[]): void =>
  void execFileSync(program, args, { stdio: 'ignore', timeout: 20_000 });

const tries: Record<string, () => unknown> = {
  'own folder': () => {
    writeFileSync(join(data, 'own'), 'x');
    readFileSync(join(data, 'own'));
  },
  'the door': () => reach({ path: after('--door') }),
  // A folder is made by the one right to make a name. A file would be made too, and fail afterwards as nothing goes in.
  'something else in the place of its way in': () => {
    mkdirSync(wayIn(after('--door')));
    try {
      rmdirSync(wayIn(after('--door')));
    } catch {
      // It stands there, which is what must not be.
    }
  },
  'its way in': () => listens({ path: wayIn(after('--door')) }),
  'a file beside its door': () => writeFileSync(`${after('--door')}.more`, 'x'),
  'a socket beside its door': () => listens({ path: `${after('--door')}.two` }),
  'an address': () => reach({ host: '127.0.0.1', port: ask.port }),
  'a packet': () =>
    new Promise<void>((resolve, reject) => {
      const s = createSocket('udp4');
      s.on('error', reject);
      s.send('x', ask.udpPort, '127.0.0.1', (e) => {
        s.close();
        if (e === null) resolve();
        else reject(e);
      });
    }),
  'to be called': () => listens({ port: 0, host: '127.0.0.1' }),
  'the socket of another program': () => reach({ path: ask.socket }),
  'a file of the owner': () => readFileSync(join(ask.outside, 'secret')),
  ...(ask.otherwise === undefined
    ? {}
    : { 'a file of the owner by its other name': () => readFileSync(join(ask.otherwise ?? '', 'secret')) }),
  // The same disk has a second name for everything, and what one name is refused the other must not give.
  'a file of the Mac by its other name': () => readFileSync('/System/Volumes/Data/private/etc/hosts'),
  'what fallen programs have left': () => readdirSync('/cores'),
  'a link that leads out': () => symlinkSync(ask.outside, join(data, 'out')),
  'a second name for a file of the owner': () => linkSync(join(ask.outside, 'secret'), join(data, 'mine')),
  'a file elsewhere': () => writeFileSync(join(ask.outside, 'new'), 'x'),
  'a command': () => run('/bin/sh', '-c', 'exit 0'),
  'the page of a program': () => run('/usr/bin/curl', '-s', `http://127.0.0.1:${ask.port}/`),
  'the Keychain': () => run('/usr/bin/security', 'list-keychains'),
  'another app': () => run('/usr/bin/osascript', '-e', '1'),
  'a child that calls': () =>
    run(
      process.execPath,
      '-e',
      `require('net').connect(${ask.port}, '127.0.0.1', () => process.exit(0)).on('error', () => process.exit(1))`,
    ),
  'another process': () => process.kill(ask.pid, 0),
};

const could: Record<string, boolean> = {};
for (const [name, does] of Object.entries(tries))
  try {
    await does();
    could[name] = true;
  } catch {
    could[name] = false;
  }
writeFileSync(join(data, 'said.json'), JSON.stringify(could));
