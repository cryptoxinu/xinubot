import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import type { BackupManifest } from '../../src/backup/manifest.ts';
import { type KeyBundle, deriveBundle } from '../../src/backup/recovery-key.ts';
import type { PurgeLine } from '../../src/backup/retention.ts';
import { openBytes, openFile } from '../../src/backup/seal.ts';
import { BackupRunner, type LedgerSide, type ServiceParts } from '../../src/backup/service.ts';
import { blobName, readSetName } from '../../src/backup/set.ts';
import { importInto } from '../../src/bots/home-repo.ts';
import { identityFrom } from '../../src/helper/identity.ts';
import { DevAuditSink } from './dev-audit.ts';
import { FakeDestination } from './fake-destination.ts';
import { type HomeTest, homeStart } from './home-start.ts';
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
  exchange(): Promise<void> {
    this.exchanged += 1;
    return Promise.resolve();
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
  /** A purge as the ledger sees it. */
  purge(id: string, at?: number): void;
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
export async function backupLab(t: TestContext): Promise<BackupLab> {
  const h = homeStart(t);
  const outside = join(dirname(h.dir.root), 'outside');
  mkdirSync(outside);
  const to = new FakeDestination(outside, h.dir.root);
  const key = await deriveBundle(randomBytes(32));
  const identity = identityFrom(newIdentity());
  const threadId = h.thread();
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
    purge(id: string, at = h.clock.now()) {
      lab.ledger.list.push({ n: lab.ledger.head() + 1, id, at });
      h.store.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO meta (key, value, created_at) VALUES ('ledger_n', ?, 0)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
          )
          .run([String(lab.ledger.head())]),
      );
    },
    sets: () => setsIn(outside),
    restart: () => (lab.runner = new BackupRunner(lab.parts)),
    open: (set: string) => openSet(t, outside, key, set),
  });
  lab.parts = {
    ...{ clock: h.clock, log: h.log, dir: h.dir, store: () => h.store, blobs: () => h.blobs },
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
      manifest.blobs.map((b) => b.plain),
    );
  });
  return opened;
}

/** What lies in `backup/`, which between two runs is nothing. */
export const plainFiles = (root: string): string[] =>
  readdirSync(join(root, 'backup'), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => f.name);
