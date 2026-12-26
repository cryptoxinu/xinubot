/**
 * One backup in a process of its own, which a test kills. It gets a parent folder with `data/`, `outside/` and
 * `lab.json`; `XINU_CHILD_CALL=<before|after> <n>` kills it at the n-th change at the destination.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Home } from '../../src/bots/home-repo.ts';
import { emptyFolders } from '../../src/backup/place.ts';
import type { Destination } from '../../src/backup/destination.ts';
import { FolderDestination } from '../../src/backup/folder-destination.ts';
import type { KeyBundle } from '../../src/backup/recovery-key.ts';
import type { PurgeLine } from '../../src/backup/retention.ts';
import { BackupRunner } from '../../src/backup/service.ts';
import { identityFrom } from '../../src/helper/identity.ts';
import { idMaker } from '../../src/ids.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { FileBlobStore } from '../../src/store/blobs.ts';
import { openDataDir } from '../../src/store/datadir.ts';
import { openStore } from '../../src/store/index.ts';
import { DevAuditSink } from './dev-audit.ts';
import { FakeClock } from './fake-clock.ts';

export interface ChildLab {
  now: number;
  key: KeyBundle;
  identity: string;
  purges: PurgeLine[];
}

const [parent = ''] = process.argv.slice(2);
const lab = JSON.parse(readFileSync(join(parent, 'lab.json'), 'utf8')) as ChildLab;
const dir = openDataDir(join(parent, 'data'));
const clock = new FakeClock();
await clock.advance(lab.now - clock.now());
const redactor = new PatternRedactor();
const log = createLogger({ write: () => undefined, clock, redactor });
const store = openStore({ dir, clock, redactor, log });
const home = new Home({
  ...{ store: () => store, clock, newId: idMaker(clock) },
  ...{ root: join(dir.root, 'home'), room: () => true },
});
const blobs = new FileBlobStore({ dir: dir.blobs, store: () => store, clock });
const audit = new DevAuditSink();

const [when = '', at = '0'] = (process.env['XINU_CHILD_CALL'] ?? '').split(' ');
let calls = 0;
const die = (now: string): void => {
  if (now !== when || calls !== Number(at)) return;
  process.kill(process.pid, 'SIGKILL');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
};
const real = new FolderDestination({ root: join(parent, 'outside'), dataDir: dir.root });
async function change<T>(fn: () => Promise<T>): Promise<T> {
  calls += 1;
  die('before');
  const done = await fn();
  die('after');
  return done;
}
const to: Destination = {
  stat: () => real.stat(),
  list: (prefix) => real.list(prefix),
  get: (name, into) => real.get(name, into),
  put: (name, from) => change(() => real.put(name, from)),
  remove: (name) => change(() => real.remove(name)),
};
const runner = new BackupRunner({
  ...{ clock, log, dir, version: () => '1.0.0', store: () => store, blobs: () => blobs, home: () => home },
  ...{ identity: () => identityFrom(lab.identity), audit: () => audit, destination: () => to },
  ledger: () => ({
    purges: () => lab.purges,
    head: () => lab.purges.length,
    exchange: () => Promise.resolve(lab.purges.length),
    lacks: () => false,
  }),
  key: () => Promise.resolve(lab.key),
  superseded: () => Promise.resolve(),
});
// As every start does, before the database is opened.
emptyFolders(join(dir.root, 'backup'));
const { set } = await runner.run('nightly');
store.close();
process.stdout.write(`${JSON.stringify({ set, calls })}\n`);
