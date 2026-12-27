// names.mjs <file> <port>: answers every question for the address of a host with "there is none", and notes the name. So a
// program that goes round the way out that it was given is seen all the same.
import { appendFileSync } from 'node:fs';
import { createSocket } from 'node:dgram';

const [, , file, port] = process.argv;
const socket = createSocket('udp4');
socket.on('message', (q, from) => {
  const labels = [];
  for (let at = 12; q[at] > 0; at += q[at] + 1) labels.push(q.toString('latin1', at + 1, at + 1 + q[at]));
  appendFileSync(file, `${labels.join('.')}\n`);
  const a = Buffer.from(q);
  a.writeUInt16BE(0x8183, 2);
  socket.send(a, from.port, from.address);
});
socket.bind(Number(port), '127.0.0.53');
