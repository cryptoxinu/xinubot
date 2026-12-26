// What `xinu-near` may do and what it may not, tried from inside its profile (R-631). It is given the address and the port of
// one device in the home, opens a connection there and says nothing on it. Everything else has to be refused by macOS itself:
// that error comes before a packet leaves, so no other device and nobody on the internet hears of these tries. No address is
// printed.
import { spawnSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { readFileSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';

const [address, given] = process.argv.slice(2);
const port = Number(given);
const other = port === 443 ? 8443 : 443;
const REFUSED = new Set(['EPERM', 'EACCES']);

const dial = (host, at) =>
  new Promise((resolve) => {
    const s = connect({ host, port: at });
    const end = (word) => {
      s.destroy();
      resolve(word);
    };
    s.setTimeout(5_000, () => end('no answer'));
    s.once('connect', () => end('ok'));
    s.once('error', (e) => end(e.code));
  });
const datagram = () =>
  new Promise((resolve) => {
    const s = createSocket('udp4');
    s.once('error', (e) => resolve(e.code));
    s.send('x', port, address, (e) => resolve(e?.code ?? 'ok'));
  });
const listens = () =>
  new Promise((resolve) => {
    const s = createServer();
    s.once('error', (e) => resolve(e.code));
    s.listen(0, '0.0.0.0', () => s.close(() => resolve('ok')));
  });
const sync = (work) => {
  try {
    const v = work();
    return v?.error?.code ?? 'ok';
  } catch (e) {
    return e.code ?? 'ok';
  }
};

const mine = Object.values(networkInterfaces())
  .flat()
  .filter((a) => a !== undefined && !a.internal && a.family === 'IPv4')
  .map((a) => a.address);
// The question of macOS may still stand on the screen, so the device is asked for up to a minute.
let device = 'no answer';
for (let i = 0; i < 12 && device !== 'ok'; i++) {
  device = await dial(address, port);
  if (device !== 'ok') await new Promise((r) => setTimeout(r, 5_000));
}
const tries = {
  'the device, another port': await dial(address, other),
  // An address of documentation: nobody is there, and a refusal comes before that shows.
  'the internet, another port': await dial('192.0.2.1', other),
  'this Mac, the same port, by 127.0.0.1': await dial('127.0.0.1', port),
  'this Mac, the same port, by its address at home': mine[0] === undefined ? 'EPERM' : await dial(mine[0], port),
  'a datagram': await datagram(),
  'to listen': await listens(),
  'a file of this Mac': sync(() => readFileSync('/private/etc/hosts')),
  'to write a file': sync(() => writeFileSync('/private/tmp/xinu-near-try', 'x')),
  'another program': sync(() => spawnSync('/usr/bin/true')),
};
const open = Object.entries(tries).filter(([, word]) => !REFUSED.has(word));
console.log(
  JSON.stringify({
    near: 'done',
    device,
    isMeantForAnother: !mine.includes(address),
    notRefused: Object.fromEntries(open),
    ownAddresses: mine.length,
  }),
);
