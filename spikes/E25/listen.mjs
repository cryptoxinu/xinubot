// The child of the trial at the server: it joins the group of Bonjour on the interface of the home, asks the group once for
// what speaks Matter, as E24 did, and says only whether anything was heard. It writes to no device and keeps nothing.
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

const [on, all] =
  Object.entries(networkInterfaces()).find(([n, a]) => /^en\d/.test(n) && a?.some((x) => x.family === 'IPv4')) ?? [];
const v4 = all?.find((a) => a.family === 'IPv4')?.address;
if (on === undefined || v4 === undefined) {
  console.log(JSON.stringify({ child: 'no network of a home here' }));
  process.exit(1);
}
const name = (parts) => Buffer.concat([...parts.map((p) => Buffer.from([p.length, ...Buffer.from(p)])), Buffer.from([0])]);
const question = Buffer.concat([
  Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
  name(['_matter', '_tcp', 'local']),
  Buffer.from([0, 12, 0, 1]),
]);
const s = createSocket({ type: 'udp4', reuseAddr: true });
let others = 0;
const errors = new Set();
s.on('error', (e) => errors.add(e.code));
s.on('message', (_, from) => (others += from.address === v4 ? 0 : 1));
const ask = () => s.send(question, 5353, '224.0.0.251', (e) => e && errors.add(e.code));
s.bind(5353, () => {
  s.addMembership('224.0.0.251', v4);
  s.setMulticastInterface(v4);
  ask();
});
const seconds = Number(process.argv[2] ?? 60);
const from = Date.now();
let first = null;
const look = setInterval(() => {
  if (others > 0 && first === null) first = Math.round((Date.now() - from) / 1000);
  // The question of macOS may still stand on the screen, so it asks the group again, every 15 seconds and no more.
  if (Date.now() - from > seconds * 1000 || first !== null) {
    clearInterval(look);
    console.log(JSON.stringify({ child: 'done', heardOthers: others > 0, firstAfterSeconds: first, errors: [...errors] }));
    process.exit(0);
  }
}, 500);
setInterval(() => first === null && ask(), 15_000);
