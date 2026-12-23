/** A process that a test kills. It says on stdout what it has done; the test gives it the folder and the kind of work. */
import { DEVICE } from './temp-store.ts';
import { writeSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { systemClock } from '../../src/clock.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { FileBlobStore } from '../../src/store/blobs.ts';
import { dataDir } from '../../src/store/datadir.ts';
import type { SqlDriver } from '../../src/store/driver.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { openOf, openStore } from '../../src/store/index.ts';
import { takeWriterLock } from '../../src/store/lock.ts';

const [root = '', what = '', argument = ''] = process.argv.slice(2);
const dir = dataDir(root);
const say = (line: string): void => void writeSync(1, `${line}\n`);
const die = (): void => void process.kill(process.pid, 'SIGKILL');

/** Counts what goes to the database from the moment `armed` is set, and dies at the chosen one. */
let armed = false;
let writes = 0;
const count = <T>(fn: () => T): T => {
  if (!armed) return fn();
  if (`before ${++writes}` === argument) die();
  const result = fn();
  if (`after ${writes}` === argument) die();
  return result;
};
const pass = (): void => count(() => undefined);
const mortal: typeof openDatabase = (path, o) => {
  const db: SqlDriver = openDatabase(path, o);
  return {
    ...db,
    transaction: (fn) => {
      const result = db.transaction(() => {
        const inner = fn();
        pass(); // before COMMIT
        return inner;
      });
      pass(); // after it
      return result;
    },
    prepare: (sql) => {
      const s = db.prepare(sql);
      return { ...s, run: (p) => count(() => s.run(p)) };
    },
  };
};

const lock = takeWriterLock(dir);
if (what === 'hold') {
  say('locked');
  await wait(60_000);
}
const redactor = new PatternRedactor();
const store = openStore({
  ...{ dir, clock: systemClock, redactor, openDriver: mortal },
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
    armed = true;
    store.runOp(op, (t) => {
      const response = t.acceptOwnerMessage({
        ...op,
        threadId,
        blocks: [{ type: 'text', text, inputKind: 'typed' }],
      });
      return { status: 202, response: { ...response } };
    });
    armed = false;
    say(text);
    if (argument !== '') {
      say(`writes ${writes}`);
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
