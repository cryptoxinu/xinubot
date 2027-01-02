import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { PLACE } from '../../daemon/src/house/simulated-host.ts';
import { fillHome } from './home.ts';
import { LOCK_WAYS, simulatedHouse } from './house.ts';

/**
 * `pnpm house simulate --data <folder>`: a simulated house beside a development build of the daemon that has the same
 * data folder. It ends with Ctrl-C, and its devices remember who has added them. A release has nothing of this.
 * What is typed goes to the front door: `locks`, `sticks` or `stays` is what it does when it is told to lock, and
 * `opens` is somebody with a key.
 */
const { positionals, values } = parseArgs({
  options: { data: { type: 'string' } },
  allowPositionals: true,
});
if (positionals.join(' ') !== 'simulate' || values.data === undefined) {
  process.stderr.write('usage: pnpm house simulate --data <folder>\n');
  process.exit(2);
}
const dir = join(values.data, 'house');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const place = join(dir, PLACE);

const house = await simulatedHouse({ keep: join(dir, 'simulated-devices.json') });
const { door } = await fillHome(house);
// In one go, so that the daemon never reads half of it.
writeFileSync(`${place}.new`, JSON.stringify({ hub: house.hub.port }));
renameSync(`${place}.new`, place);
for (const d of house.devices) process.stdout.write(`${d.controllers > 0 ? 'added' : d.code}\t${d.name}\n`);
process.stdout.write('The house runs. Ctrl-C ends it.\n');

const end = (): void => {
  rmSync(place, { force: true });
  void house.close().then(() => process.exit(0));
};
process.once('SIGINT', end);
process.once('SIGTERM', end);

for await (const line of createInterface(process.stdin)) {
  const way = LOCK_WAYS.find((w) => w === line);
  if (way !== undefined) door.way = way;
  if (line === 'opens') await door.opens();
  if (way !== undefined || line === 'opens') process.stdout.write(`door\t${line}\n`);
}
