import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import type { BackupManifest } from '../../src/backup/manifest.ts';
import { type KeyBundle, deriveBundle } from '../../src/backup/recovery-key.ts';
import type { PurgeLine } from '../../src/backup/retention.ts';
import { openBytes, openFile } from '../../src/backup/seal.ts';
import {
  BackupRunner,
  type LedgerSide,
  type ServiceParts,
  type Tried,
  manifestOf,
  opens,
} from '../../src/backup/service.ts';
import { putMeta } from '../../src/backup/claim.ts';
import { RUNS_AFTER_REBUILD, choosePlace, noteRemovesNothing } from '../../src/backup/known.ts';
import { blobName, readSetName } from '../../src/backup/set.ts';
import { importInto } from '../../src/bots/home-repo.ts';
import { identityFrom } from '../../src/helper/identity.ts';
import { DevAuditSink } from './dev-audit.ts';
import { FakeDestination } from './fake-destination.ts';
import { type HomeTest, homeStart } from './home-start.ts';
import { DAY } from './jobs-lab.ts';
import { DEVICE, NO_LABELS, typed } from './temp-store.ts';

/** A ledger that a test writes by hand. */
export class HandLedger implements LedgerSide {
  readonly list: PurgeLine[] = [];
  exchanged = 0;
  purges(): PurgeLine[] {
    return this.list;
  }
  head(): number {
    return this.list.at(-1)?.n ?? 0;
  }
  lacks(): boolean {
    return false;
  }
  /** The file was lost and is made again: these lines, under these numbers. */
  again(lines: PurgeLine[]): void {
    this.list.splice(0, Infinity, ...lines);
  }
  exchange(): Promise<number> {
    this.exchanged += 1;
    return Promise.resolve(this.head());
  }
}

export interface BackupLab extends HomeTest {
  key: KeyBundle;
  to: FakeDestination;
  ledger: HandLedger;
  audit: DevAuditSink;
  parts: ServiceParts;
  runner: BackupRunner;
  free: number;
  superseded: number;
  /** A message of the owner, with a file of random bytes when `file` is set. Gives the name of the file. */
  say(text: string, file?: number): Promise<string | null>;
  /** So many small files, in messages of ten. */
  many(count: number): Promise<void>;
  /** A purge as the ledger sees it. `keep`: the owner keeps the sets from before it. */
  purge(id: string, o?: { at?: number; keep?: true }): void;
  /** As the ledger does it at a start that finds its file damaged. */
  ledgerAgain(lines: PurgeLine[]): void;
  /** The owner has chosen the place. */
  configured(): void;
  /** What a test does with a set, less the rehearsal: `light` opens the files whose turn it is, `drill` all of them. */
  readBack(mode?: 'light' | 'drill', set?: string): Promise<Tried>;
  /** The names of the sets that lie there, oldest first. */
  sets(): string[];
  /** The runner of a new process. */
  restart(): BackupRunner;
  open(set: string): Promise<OpenedSet>;
}
export interface OpenedSet {
  manifest: BackupManifest;
  folder: string;
  /** Every byte of the plain files. */
  bytes: string;
  db<T>(fn: (db: DatabaseSync) => T): T;
}

export const GB = 1024 ** 3;
export const newIdentity = (): string =>
  generateKeyPairSync('ec', { namedCurve: 'P-256' })
    .privateKey.export({ format: 'der', type: 'pkcs8' })
    .toString('base64url');

/** The real store, `home/` and thread of a backup; the destination is a folder that the test holds in its hands. */
/** `space`: where its chat is. */
export async function backupLab(t: TestContext, { space = 'work' } = {}): Promise<BackupLab> {
  const h = homeStart(t);
  const outside = join(dirname(h.dir.root), 'outside');
  mkdirSync(outside);
  const to = new FakeDestination(outside, h.dir.root);
  const key = await deriveBundle(randomBytes(32));
  const identity = identityFrom(newIdentity());
  const threadId = h.thread({ space });
  let said = 0;
  const lab: BackupLab = Object.assign(h, {
    ...{ key, to, ledger: new HandLedger(), audit: new DevAuditSink(), free: 100 * GB, superseded: 0 },
    parts: null as unknown as ServiceParts,
    runner: null as unknown as BackupRunner,
    async say(text: string, file?: number) {
      const data = file === undefined ? null : randomBytes(file);
      const blob =
        data === null
          ? null
          : await h.blobs.put(
              (async function* () {
                yield await Promise.resolve(data);
              })(),
              { mediaType: 'image/png', origin: 'owner', labels: NO_LABELS, maxBytes: data.length },
            );
      const about = {
        type: 'attachment',
        mediaType: 'image/png',
        name: 'a.png',
        inputKind: 'attached',
      } as const;
      const blocks: MessageBlock[] = [
        ...typed(text),
        ...(blob === null ? [] : [{ ...about, blob: blob.sha256, size: blob.size }]),
      ];
      h.store.tx((tx) =>
        tx.acceptOwnerMessage({ threadId, clientOpId: `op-${++said}`, deviceId: DEVICE, blocks }),
      );
      return blob?.sha256 ?? null;
    },
    async many(count: number) {
      const put = async (n: number): Promise<MessageBlock> => {
        const data = Buffer.from(`file ${n} ${randomBytes(8).toString('hex')}`);
        const about = { mediaType: 'text/plain', origin: 'owner', labels: NO_LABELS, maxBytes: 100 } as const;
        const { sha256, size } = await h.blobs.put(new Blob([data]).stream(), about);
        const file = { type: 'attachment', mediaType: 'text/plain', name: `${n}.txt` } as const;
        return { ...file, inputKind: 'attached', blob: sha256, size };
      };
      for (let n = 0; n < count; n += 10) {
        const blocks = [...typed(`from ${n}`)];
        for (let i = n; i < Math.min(count, n + 10); i++) blocks.push(await put(i));
        h.store.tx((tx) =>
          tx.acceptOwnerMessage({ threadId, clientOpId: `op-${++said}`, deviceId: DEVICE, blocks }),
        );
      }
    },
    purge(id: string, o: { at?: number; keep?: true } = {}) {
      lab.ledger.list.push({ n: lab.ledger.head() + 1, id, at: h.clock.now(), ...o });
      h.store.tx((tx) => putMeta(tx, 'ledger_n', lab.ledger.head(), 0));
    },
    ledgerAgain(lines: PurgeLine[]) {
      lab.ledger.again(lines);
      h.store.tx((tx) => {
        putMeta(tx, 'ledger_n', lab.ledger.head(), 0);
        noteRemovesNothing(tx, RUNS_AFTER_REBUILD, 0);
      });
    },
    configured: () =>
      h.store.tx((tx) => choosePlace(tx, { label: 'Disk', fingerprint: key.fingerprint }, h.clock.now())),
    readBack: (mode: 'light' | 'drill' = 'drill', set = lab.sets().at(-1) ?? '') =>
      lab.runner.lend(async (trial) => {
        const { blobs } = await manifestOf(trial.place, set);
        const tried: Tried = { set, opened: [], bad: [], unread: [], broken: false };
        for (const b of mode === 'light' ? trial.choose(blobs) : blobs) {
          const to = join(trial.folder, 'file');
          rmSync(to, { force: true });
          const how = await opens(trial.place, b, to);
          if (how === 'right') tried.opened.push(b.plain);
          else tried[how === 'unread' ? 'unread' : 'bad'].push(b.stored);
        }
        await h.store.snapshotInto(join(trial.folder, 'db'));
        await trial.noted(tried, join(trial.folder, 'db'));
        return tried;
      }),
    sets: () => setsIn(outside),
    restart: () => (lab.runner = new BackupRunner(lab.parts)),
    open: (set: string) => openSet(t, outside, key, set),
  });
  lab.parts = {
    ...{
      clock: h.clock,
      log: h.log,
      dir: h.dir,
      version: () => '1.0.0',
      store: () => h.store,
      blobs: () => h.blobs,
    },
    ...{ home: () => h.home, identity: () => identity, audit: () => lab.audit, ledger: () => lab.ledger },
    ...{ destination: () => to, key: () => Promise.resolve(key), free: () => Promise.resolve(lab.free) },
    superseded: () => {
      lab.superseded += 1;
      return Promise.resolve();
    },
  };
  lab.runner = new BackupRunner(lab.parts);
  await h.edit({ path: 'bots/ada/SOUL.md', text: 'the first soul\n' });
  return lab;
}

export const setsIn = (root: string): string[] => {
  const names = readdirSync(root).includes('sets') ? readdirSync(join(root, 'sets')) : [];
  return names
    .map((n) => readSetName(n))
    .filter((s) => s !== null)
    .sort((a, b) => a.epoch - b.epoch || a.headSeq - b.headSeq || a.at - b.at)
    .map((s) => s.name);
};

/** Opens a set with nothing but the destination and the key, and checks each of its files. */
export async function openSet(t: TestContext, root: string, key: KeyBundle, set: string): Promise<OpenedSet> {
  const folder = mkdtempSync(join(dirname(root), 'opened-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const at = (name: string): string => join(root, 'sets', set, name);
  const text = Buffer.from(await openBytes(at('manifest.age'), key, 1e9)).toString();
  const manifest = JSON.parse(text.split('\n')[0] ?? '') as BackupManifest;
  const db = join(folder, 'xinu.db');
  const pack = join(folder, 'home.pack');
  for (const [name, into] of [
    ['db.age', db],
    ['home.age', pack],
  ] as const) {
    const made = await openFile(at(name), into, key);
    const said = manifest.files.find((f) => f.name === name);
    assert.deepEqual(
      [made.sha256, made.plainSha256, made.size],
      [said?.sha256, said?.plainSha256, said?.size],
    );
  }
  mkdirSync(join(folder, 'blobs'));
  for (const b of manifest.blobs) {
    const made = await openFile(join(root, blobName(b.stored)), join(folder, 'blobs', b.plain), key);
    assert.deepEqual([made.plainSha256, made.sha256, made.size], [b.plain, b.stored, b.size]);
  }
  await importInto(join(folder, 'home'), readFileSync(pack), manifest.homeCommit);
  const opened: OpenedSet = {
    ...{ manifest, folder },
    bytes: [db, ...manifest.blobs.map((b) => join(folder, 'blobs', b.plain))]
      .map((f) => readFileSync(f, 'latin1'))
      .join('\n'),
    db(fn) {
      const one = new DatabaseSync(db);
      try {
        return fn(one);
      } finally {
        one.close();
      }
    },
  };
  opened.db((one) => {
    assert.deepEqual({ ...one.prepare('PRAGMA integrity_check').get() }, { integrity_check: 'ok' });
    assert.equal(one.prepare('PRAGMA foreign_key_check').get(), undefined);
    const named = one.prepare('SELECT sha256 FROM blobs WHERE refs > 0 ORDER BY sha256').all();
    assert.deepEqual(
      named.map((r) => r['sha256']),
      [...manifest.blobs, ...(manifest.lost ?? [])].map((b) => b.plain).sort(),
    );
  });
  return opened;
}

/** Where the sealed copy of a file lies at the destination, by the newest set. */
export async function storedAt(lab: BackupLab, plain: string | null): Promise<string> {
  const { manifest } = await lab.open(lab.sets().at(-1) ?? '');
  const found = manifest.blobs.find((b) => b.plain === plain);
  assert.ok(found !== undefined, 'the set names the file');
  return join(lab.to.root, 'blobs', `${found.stored}.age`);
}
/** Six nights, each with something new. */
export async function nights(lab: BackupLab, count = 6): Promise<void> {
  for (let n = 0; n < count; n++) {
    await lab.say(`night ${n}`, 500);
    await lab.runner.run('nightly');
    await lab.clock.advance(DAY);
  }
}

/** Changes one bit of a file. `at`: from the end when it is below 0. */
export function flip(path: string, at: number): void {
  const bytes = readFileSync(path);
  bytes[at < 0 ? bytes.length + at : at] = (bytes.at(at) ?? 0) ^ 1;
  writeFileSync(path, bytes);
}

/** What lies in `backup/`, which between two runs is nothing. */
export const plainFiles = (root: string): string[] =>
  readdirSync(join(root, 'backup'), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => f.name);
