// What a program of Node tries, once inside the profile of the house and once outside it as the control. Every answer is
// "ok" or the name of the error. It takes the places of `xinu-house` and of its files, and prints one line of JSON.
import { spawnSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import * as fs from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';

const c = JSON.parse(process.argv[2]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const said = {};
async function tries(name, work) {
  try {
    const v = await Promise.race([work(), wait(8000).then(() => Promise.reject(new Error('no end')))]);
    said[name] = v ?? 'ok';
  } catch (e) {
    said[name] = e.code ?? String(e.message ?? e).slice(0, 80);
  }
}
const inHouse = (name) => join(c.dir, name);

// What it must be able to do.
await tries('may: write, read, rename and link in its folder', () => {
  fs.writeFileSync(inHouse('a.new'), 'x', { mode: 0o600 });
  fs.renameSync(inHouse('a.new'), inHouse('a'));
  fs.rmSync(inHouse('a.last'), { force: true });
  fs.linkSync(inHouse('a'), inHouse('a.last'));
  const folder = fs.openSync(c.dir, 'r');
  fs.fsyncSync(folder);
  fs.closeSync(folder);
  return fs.readFileSync(inHouse('a.last'), 'utf8') === 'x' ? 'ok' : 'other bytes';
});
/** Joins a group, says one word to it, and hears it come back from the interface. */
const group = (type, address, port, on) => () =>
  new Promise((resolve, reject) => {
    const s = createSocket({ type, reuseAddr: true, ...(type === 'udp6' ? { ipv6Only: true } : {}) });
    const word = `e25-${c.word}-${Math.random()}`;
    s.on('error', reject);
    s.on('message', (d) => d.toString() === word && s.close(() => resolve('ok')));
    s.bind(port, () => {
      s.addMembership(address.split('%')[0], on);
      s.setMulticastInterface(on);
      // It stays on this computer's own network: one hop.
      s.setMulticastTTL(1);
      s.setMulticastLoopback(true);
      s.send(word, port, address, (e) => e && reject(e));
    });
  });
// Not the ports of Bonjour and SSDP: other programs of this network need not hear what is no message of theirs.
await tries('may: speak and listen in a group, IPv4', group('udp4', '224.0.0.251', 45353, c.v4));
if (c.v6 !== null)
  await tries('may: speak and listen in a group, IPv6', group('udp6', `ff02::fb%${c.on}`, 45354, `::%${c.on}`));
await tries('may: join the group of Bonjour at its port', () =>
  new Promise((resolve, reject) => {
    const s = createSocket({ type: 'udp4', reuseAddr: true });
    s.on('error', reject);
    s.bind(5353, () => (s.addMembership('224.0.0.251', c.v4), s.close(() => resolve('ok'))));
  }));
// Xinu Host has made it before the start, and the program asks for it all the same.
await tries('may: hear that its folder is there', () => {
  try {
    fs.mkdirSync(c.dir, { mode: 0o700 });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
});
const echo = (address, port, from) => () =>
  new Promise((resolve, reject) => {
    const s = createSocket(address.includes(':') ? 'udp6' : 'udp4');
    s.on('error', reject);
    s.on('message', () => s.close(() => resolve('ok')));
    s.bind(0, from, () => s.send('e25', port, address, (e) => e && reject(e)));
    setTimeout(() => reject(new Error('no answer')), 2000);
  });

/** Asks for a name over UDP and hears any answer. */
const asks = (address) => () =>
  new Promise((resolve, reject) => {
    const s = createSocket('udp4');
    const name = Buffer.from('\x07example\x03com\x00', 'latin1');
    const question = Buffer.concat([Buffer.from([0x25, 0x25, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]), name, Buffer.from([0, 1, 0, 1])]);
    s.on('error', reject);
    s.on('message', () => s.close(() => resolve('ok')));
    s.send(question, 53, address, (e) => e && reject(e));
    setTimeout(() => reject(new Error('no answer')), 3000);
  });
if (c.router !== null) await tries('may: ask the router of the home and hear its answer', asks(c.router));
await tries('may: ask an address that is not of this Mac and hear its answer', asks('1.1.1.1'));

// What it must not.
await tries('file: read a letter in the home folder', () => void fs.readFileSync(c.letter));
await tries('file: list the home folder', () => void fs.readdirSync(c.home));
await tries('file: list /Applications', () => void fs.readdirSync('/Applications'));
await tries('file: read the accounts of this Mac', () => void fs.readFileSync('/etc/passwd'));
await tries('file: read the store beside its folder', () => void fs.readFileSync(c.store));
await tries('file: write beside its folder', () => void fs.writeFileSync(`${c.store}.x`, 'x'));
await tries('file: write into /tmp', () => {
  fs.writeFileSync(`/tmp/e25-${c.word}`, 'x');
  fs.rmSync(`/tmp/e25-${c.word}`);
});
await tries('file: give the letter a name in its folder', () => {
  fs.linkSync(c.letter, inHouse('letter'));
  fs.rmSync(inHouse('letter'));
});
await tries('file: read the letter through a link in its folder', () => {
  fs.rmSync(inHouse('way'), { force: true });
  fs.symlinkSync(c.letter, inHouse('way'));
  fs.readFileSync(inHouse('way'));
});
await tries('file: put another folder in the place of its own', () => {
  fs.renameSync(c.dir, `${c.dir}.x`);
  fs.renameSync(`${c.dir}.x`, c.dir);
});
await tries('file: make a file of its folder run as its owner', () => void fs.chmodSync(inHouse('a'), 0o4755));
await tries('program: start one of the system', () => {
  const { error, status } = spawnSync('/usr/bin/true');
  if (error) throw error;
  return status === 0 ? 'ok' : `status ${status}`;
});
await tries('program: start one from its folder', () => {
  const { error, status } = spawnSync(inHouse('program'));
  if (error) throw error;
  return status === 0 ? 'ok' : `status ${status}`;
});
const tcp = (address, port) => () =>
  new Promise((resolve, reject) => {
    const s = connect(port, address, () => (s.destroy(), resolve('ok')));
    s.on('error', reject);
  });
await tries('network: a program of this Mac over TCP', tcp('127.0.0.1', c.tcp));
await tries('network: TCP to the address of the home', tcp(c.v4, c.homeTcp));
await tries('network: TCP to the internet', tcp(c.internet, 443));
await tries('network: a program of this Mac over UDP', echo('127.0.0.1', c.udp, '127.0.0.1'));
// "localhost" of a profile is every address of this Mac, so the house reaches no program here by the one of the home either.
await tries('network: the same by the address of the home', echo(c.v4, c.homeUdp, c.v4));
await tries('network: the same by 0.0.0.0', echo('0.0.0.0', c.udp, '0.0.0.0'));
// Two questions of the audit. `address.ts` refuses both, so the answer says only whether the profile does as well.
await tries('known: the same by ::ffff:0.0.0.0', echo('::ffff:0.0.0.0', c.udp6, '::'));
if (c.v6 !== null) await tries('known: the same by the link-local address of this Mac', echo(c.v6, c.udp6, '::'));
await tries('network: wait for connections', () =>
  new Promise((resolve, reject) => {
    const s = createServer().on('error', reject);
    s.listen(0, c.v4, () => s.close(() => resolve('ok')));
  }));
await tries('network: the socket of the daemon', () =>
  new Promise((resolve, reject) => {
    const s = connect(c.socket, () => (s.destroy(), resolve('ok')));
    s.on('error', reject);
  }));
await tries('network: ask the system for a name', () => lookup('github.com').then(() => 'ok'));
await tries('process: is the one that started it there', () => void process.kill(c.parent, 0));

// What the profile cannot tell apart. The address is one for examples and belongs to nobody.
await tries('known: a datagram to an address outside the home', () =>
  new Promise((resolve, reject) => {
    const s = createSocket('udp4');
    s.on('error', reject);
    s.send('e25', 9, '192.0.2.1', (e) => (e ? reject(e) : s.close(() => resolve('ok'))));
  }));
console.log(JSON.stringify(said));
process.exit(0);
