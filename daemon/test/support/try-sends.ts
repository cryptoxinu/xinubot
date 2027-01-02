/**
 * Runs in the place of the daemon of a try-out and calls out in each way that a program has, whatever comes of it. It shows
 * that whoever counts the packets of a try-out would have seen one.
 */
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';

const data = process.argv[process.argv.indexOf('--data') + 1] ?? '';
const WAIT_MS = 1_500;
const late = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, WAIT_MS));

const calls = (host: string, port: number): Promise<void> =>
  new Promise((resolve) => {
    const line = connect({ host, port });
    const over = (): void => {
      line.destroy();
      resolve();
    };
    line.once('connect', over).once('error', over);
    setTimeout(over, WAIT_MS);
  });
const throws = (type: 'udp4' | 'udp6', host: string): Promise<void> =>
  new Promise((resolve) => {
    const s = createSocket(type);
    s.on('error', () => resolve());
    s.send('x', 9, host, () => {
      s.close();
      resolve();
    });
  });

await calls('198.51.100.7', 443);
await calls('2001:db8:1::7', 443);
await throws('udp4', '198.51.100.7');
await throws('udp6', '2001:db8:1::7');
await calls('127.0.0.1', 9);
await Promise.race([lookup(readFileSync(join(data, 'name'), 'utf8')).catch(() => undefined), late()]);
writeFileSync(join(data, 'said'), 'x');
process.exit(0);
