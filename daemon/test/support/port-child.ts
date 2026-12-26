import { once } from 'node:events';
import { createServer } from 'node:net';
import { freePort } from './program.ts';

/**
 * One test file of several: `port-child.ts <how many> <from> <to>`. At the word on its input it draws its ports, opens
 * each as the daemon under test would, and says them. It ends with its input.
 */
const [many = 0, from = 0, to = 0] = process.argv.slice(2).map(Number);
process.stdout.write('ready\n');
await once(process.stdin, 'data');
const ports: number[] = [];
for (let i = 0; i < many; i++) {
  const port = await freePort(from, to);
  const server = createServer().listen({ port, host: '127.0.0.1' });
  await once(server, 'listening');
  server.unref();
  ports.push(port);
}
process.stdout.write(`${JSON.stringify(ports)}\n`);
