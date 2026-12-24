/** Sends bad requests to a daemon as fast as asked: unsigned ones, wrong signatures, noise and silence. */
import { randomBytes } from 'node:crypto';
import { type Socket, connect } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';

const [port = 0, seconds = 0] = process.argv.slice(2).map(Number);
const TICK_MS = 20;
const PER_TICK = 25;
const host = `Host: 127.0.0.1:${port}\r\n`;
const greeting = '{"nonce":"AAAAAAAAAAAAAAAAAAAAAA","protocol":{"min":1,"max":1}}';
const signed = (): string =>
  [
    `X-Xinu-Device: dev_${'0'.repeat(26)}`,
    `X-Xinu-Time: ${Date.now()}`,
    `X-Xinu-Nonce: ${randomBytes(16).toString('base64url')}`,
    `X-Xinu-Body: ${'0'.repeat(64)}`,
    'X-Xinu-Epoch: 1',
    `X-Xinu-Sig: ${randomBytes(64).toString('base64url')}`,
    '',
  ].join('\r\n');
const kinds = [
  () => `GET /v1/inbox HTTP/1.1\r\n${host}\r\n`,
  () => `GET /v1/inbox HTTP/1.1\r\n${host}${signed()}\r\n`,
  () => `POST /v1/threads HTTP/1.1\r\n${host}${signed()}Content-Length: 900000\r\n\r\n{"a`,
  () => `POST /v1/hello HTTP/1.1\r\n${host}Content-Length: ${greeting.length}\r\n\r\n${greeting}`,
  () => `POST /v1/pair/complete HTTP/1.1\r\n${host}Content-Length: 4000\r\n\r\n`,
  () => `${randomBytes(200).toString('latin1')}\r\n\r\n`,
  () => '',
];

let sent = 0;
const open = new Set<Socket>();
// Told to end early, it says all the same how many it sent.
process.once('SIGTERM', () => {
  console.log(sent);
  process.exit();
});
const end = performance.now() + seconds * 1000;
for (let tick = 0; performance.now() < end || sent < seconds * 1000; tick++) {
  for (let i = 0; i < PER_TICK; i++) {
    const socket = connect({ port, host: '127.0.0.1' });
    open.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => open.delete(socket));
    socket.resume();
    const words = kinds[sent++ % kinds.length]?.() ?? '';
    if (words !== '') socket.write(words, 'latin1');
    // The oldest ones go, so that this process does not run out of files.
    if (open.size > 500) open.values().next().value?.destroy();
  }
  await wait(TICK_MS);
}
for (const socket of open) socket.destroy();
console.log(sent);
