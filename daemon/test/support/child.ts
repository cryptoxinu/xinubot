/** A process that a test kills. It says on stdout what it has done; the test gives it the folder and the kind of work. */
import { DEVICE } from './temp-store.ts';
import { lstatSync, readdirSync, readlinkSync, writeSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { systemClock } from '../../src/clock.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { FileBlobStore } from '../../src/store/blobs.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { openOf, openStore } from '../../src/store/index.ts';
import { takeWriterLock } from '../../src/store/lock.ts';
import { useOwnTemp } from '../../src/store/temp.ts';
import { Mortal, die } from './mortal.ts';

const [root = '', what = '', argument = ''] = process.argv.slice(2);
const dir = dataDir(root);
const say = (line: string): void => void writeSync(1, `${line}\n`);
const mortal = new Mortal(argument);
useOwnTemp(dir);

if (what === 'race') {
  say('ready');
  let mine: { release(): void } | null = null;
  for await (const line of createInterface(process.stdin)) {
    if (line === 'release') {
      mine?.release();
      mine = null;
      say('free');
      continue;
    }
    // Every racer is given the same moment, and none sleeps until then.
    while (systemClock.now() < Number(line));
    try {
      mine = takeWriterLock(dir);
      say('taken');
    } catch {
      say('refused');
    }
  }
  process.exit(0);
}
if (what === 'spill') {
  // More than SQLite keeps in memory, so that it needs a file of its own.
  const db = openDatabase(dir.database, { waitMs: 0 });
  db.exec(`PRAGMA temp.cache_size = 10; CREATE TEMP TABLE big AS
    WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) SELECT randomblob(1000) AS b FROM n`);
  // On Linux it has no name from the start, and only the process itself knows where it is.
  for (const fd of process.platform === 'linux' ? readdirSync('/proc/self/fd') : []) {
    const link = `/proc/self/fd/${fd}`;
    // The one that read this folder is closed by now.
    if (lstatSync(link, { throwIfNoEntry: false }) !== undefined) say(readlinkSync(link));
  }
  db.close();
  process.exit(0);
}
const lock = takeWriterLock(dir);
if (what === 'hold') {
  say('locked');
  await wait(60_000);
}
const redactor = new PatternRedactor();
const store = openStore({
  ...{ dir, clock: systemClock, redactor, openDriver: mortal.open },
  log: createLogger({ write: () => undefined, clock: systemClock, redactor }),
});
const threadId = store.readTx((r) => String(r.prepare('SELECT id FROM threads').get()?.['id']));

if (what === 'accept') {
  for (let i = 0; ; i++) {
    const text = `kiwi${process.pid}x${i}`;
    const op = {
      deviceId: DEVICE,
      clientOpId: text,
      route: 'POST /threads/{id}/messages',
      bodyDigest: 'd',
    } as const;
    mortal.armed = true;
    store.runOp(op, (t) => {
      const response = t.acceptOwnerMessage({
        ...op,
        threadId,
        blocks: [{ type: 'text', text, inputKind: 'typed' }],
      });
      return { status: 202, response: { ...response } };
    });
    mortal.armed = false;
    say(text);
    if (argument !== '') {
      say(`writes ${mortal.writes}`);
      break;
    }
  }
}
if (what === 'transient') {
  const op = { deviceId: DEVICE, clientOpId: 'op-1', route: 'POST /accounts/{id}/oauth/start' } as const;
  store.claimOp(op);
  if (argument === 'claimed') die();
  store.setOp(op, { status: 'waiting', accountId: argument, generation: 3 });
  die();
}
if (what === 'blob') {
  const labels = { spaces: [], private: true, untrusted: false, privateSources: [] };
  const blobs = new FileBlobStore({ dir: dir.blobs, store: () => store, clock: systemClock });
  const bytes = Buffer.from(argument);
  try {
    store.tx((t) => {
      if (argument === 'pear before rename') openOf(t).afterCommit.push(die);
      blobs.putIn(t, bytes, { mediaType: 'text/plain', origin: 'agent', labels });
      if (argument === 'pear before commit') die();
      if (argument === 'pear rolled back') throw new Error('on purpose');
    });
  } catch (e) {
    if (argument !== 'pear rolled back') throw e;
  }
}
store.close();
lock.release();
