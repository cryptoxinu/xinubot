import { randomBytes } from 'node:crypto';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { HelperDestination } from '../../src/backup/helper-destination.ts';
import { blobName } from '../../src/backup/set.ts';
import { XinuError } from '../../src/errors.ts';
import { HelperClient } from '../../src/helper/client.ts';
import { inheritedTransport } from '../../src/helper/transport.ts';
import { backupLab, openSet, setsIn } from './backup-lab.ts';
import { DAY } from './jobs-lab.ts';

/**
 * Nights of the real daemon for the tests of Xinu Host: `node clearing.ts <disk>`, with the channel as its input. It
 * prints its data folder. `daemon.backup_look` lets a night pass, and `daemon.backup_put_back` looks at the disk, each
 * with one line on the output.
 *
 * A night has a new message with a file, and a file that nobody needs lies on the disk, so that the clearing always has
 * something to do.
 */
const [disk = ''] = process.argv.slice(2);
const ends: (() => unknown)[] = [];
const t = { after: (fn: () => unknown) => void ends.push(fn) } as unknown as TestContext;
const say = (line: JsonObject): void => console.log(JSON.stringify(line));

const lab = await backupLab(t);
const transport = inheritedTransport(0);
const helper = new HelperClient({ transport, clock: lab.clock, log: lab.log });
const to = new HelperDestination({ helper, dataDir: lab.dir.root });
Object.assign(lab.parts, { destination: () => to });
lab.restart();
lab.configured();

async function night(): Promise<JsonObject> {
  await lab.clock.advance(DAY);
  await lab.say('a message', 2000);
  const stray = `${randomBytes(32).toString('hex')}.age`;
  if (readdirSync(disk).includes('blobs')) writeFileSync(join(disk, 'blobs', stray), 'x');
  try {
    const { set } = await lab.runner.run('nightly');
    return { good: lab.runner.isGood(set), reason: null };
  } catch (e) {
    const why = e instanceof XinuError ? e.details?.['reason'] : undefined;
    return { good: false, reason: why ?? String(e) };
  }
}

/** Every set that lies there is opened with the key alone, and no other file is left. */
async function disks(): Promise<JsonObject> {
  const needed = new Set<string>();
  const broken: string[] = [];
  for (const set of setsIn(disk)) {
    try {
      const { manifest } = await openSet(t, disk, lab.key, set);
      for (const b of manifest.blobs) needed.add(blobName(b.stored));
    } catch (e) {
      broken.push(`${set}: ${String(e)}`);
    }
  }
  const there = readdirSync(join(disk, 'blobs')).map((n) => `blobs/${n}`);
  return { sets: setsIn(disk).length, broken, strays: there.filter((n) => !needed.has(n)).length };
}

const answers = (work: () => Promise<JsonObject>) => (): { ok: true } => {
  void work().then(say, (e: unknown) => say({ failed: String(e) }));
  return { ok: true };
};
helper.handle('daemon.backup_look', answers(night));
helper.handle('daemon.backup_put_back', answers(disks));
helper.serve();
await helper.open();
transport.onClose(() => {
  void (async () => {
    for (const end of ends) await end();
    process.exit(0);
  })();
});
say({ data: lab.dir.root });
