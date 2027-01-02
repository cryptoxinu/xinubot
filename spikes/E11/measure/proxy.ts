import { appendFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { TestProxy } from '../../E3/src/proxy.ts';

// proxy.ts <port> <folder>: E3's stand-in for the daemon's proxy, with a credential that only e11vm is given, and a
// listener beside it on the next port that must never see anything. Both on loopback.
const port = Number(process.argv[2]);
const folder = process.argv[3] ?? '.';
const proxy = new TestProxy(new Map());
const c = proxy.issue('guest');
await proxy.start(port);
writeFileSync(`${folder}/credential`, 'Basic ' + Buffer.from(`${c.username}:${c.password}`).toString('base64'), { mode: 0o600 });
let told = 0;
setInterval(() => {
  for (; told < proxy.log.length; told++) appendFileSync(`${folder}/proxy.log`, JSON.stringify(proxy.log[told]) + '\n');
}, 500);
createServer((s) => {
  appendFileSync(`${folder}/listener.log`, `${Date.now()} reached\n`);
  s.destroy();
}).listen(port + 1, '127.0.0.1');
