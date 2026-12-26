import { copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { newKey } from '@xinu/proto/keys';
import { putMeta } from '../../src/backup/claim.ts';
import type { SealedPlace } from '../../src/backup/place.ts';
import { loopback } from '../../src/gateway/loopback.ts';
import { gatewayModule } from '../../src/gateway/module.ts';
import type { IdentityKey } from '../../src/gateway/ports.ts';
import type { Host, PortMap } from '../../src/host.ts';
import type { LedgerLine } from '../../src/ledger/entries.ts';
import type { Ledger } from '../../src/ledger/ledger.ts';
import { ledgerModule } from '../../src/ledger/module.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import { openOf } from '../../src/store/index.ts';
import { rest } from './engine-start.ts';
import { FakePairingHost, identityOf } from './fake-gateway.ts';
import { FakePurger } from './fake-purger.ts';
import { fakeModule } from './fake-start.ts';
import { FakeLabels, type PolicyTest, policyStart } from './policy-start.ts';

/** What the backup is asked for. */
export class FakeBackups {
  readonly told: string[] = [];
  /** In place of the way to the destination. */
  copy: () => Promise<void> = () => Promise.resolve();

  halt(): Promise<void> {
    this.told.push('halt');
    return Promise.resolve();
  }
  async copyLedger(): Promise<void> {
    this.told.push('copy');
    await this.copy();
  }
}

/** The one file of the ledger at a destination, with its seal left out. */
export class LedgerPlace {
  text: string | null = null;
  puts = 0;

  /** As a run and a copy of the ledger call it. */
  get place(): SealedPlace {
    return {
      getText: () => Promise.resolve(this.text),
      putText: (_: string, text: string) => {
        this.text = text;
        this.puts += 1;
        return Promise.resolve();
      },
    } as unknown as SealedPlace;
  }
}

export interface LedgerLab {
  p: PolicyTest;
  /** Of the start that runs now. */
  readonly ledger: Ledger;
  readonly purger: FakePurger;
  readonly backups: FakeBackups;
  path: string;
  /** The lines as they stand on the disk. */
  lines(): LedgerLine[];
  meta(key: string): string | null;
  /** The owner's message, whose text is in the database until it is removed. */
  message(text: string): string;
  blocks(id: string): string;
  shown(id: string): boolean;
  keyState(keyId: string): string;
  deviceState(id: string): string;
  /** What the next start has as its key. */
  setIdentity(key: IdentityKey): void;
  /** Puts a copy of the database aside, and starts later from it: all else is as it is then. */
  snapshot(): Promise<() => Promise<void>>;
}

let copies = 0;

/** The real store, policy, engine, gateway and ledger; memory (L12) and the backup are stand-ins. */
export async function ledgerLab(
  t: TestContext,
  o: { dir?: DataDir; identity?: IdentityKey } = {},
): Promise<LedgerLab> {
  const identity = { now: o.identity ?? identityOf(newKey()) };
  let now!: { purger: FakePurger; backups: FakeBackups };
  const beside = fakeModule('beside', {
    core: true,
    wire(h: Host) {
      now = {
        purger: new FakePurger({ store: () => h.store, ledger: () => h.optional('revocationLedger') }),
        backups: new FakeBackups(),
      };
      h.provide('purger', now.purger as unknown as PortMap['purger']);
      h.provide('backupService', now.backups as unknown as PortMap['backupService']);
      h.provide('identity', identity.now);
      // A thing of its own that the owner can stop, kept in `meta`.
      h.extend('revocationLedger', (l) =>
        l.onStopped('lamp', (t, id) => putMeta(t, `fake_lamp:${id}`, 'stopped', h.clock.now())),
      );
      h.provide('pairingHost', new FakePairingHost(() => h));
    },
  });
  const labels = new FakeLabels();
  const p = await policyStart(t, {
    signed: 'by the gateway',
    ...(o.dir === undefined ? {} : { dir: o.dir }),
    wire: (h) => h.provide('labels', labels),
    tools: (dir) => [
      beside,
      ledgerModule({ dir }),
      gatewayModule({ listener: loopback({ port: 0 }), release: false }),
    ],
  });
  // What is on its way after a commit ends before the process does: a kill in between has a test of its own.
  const crashWith = p.crashWith.bind(p);
  p.crashWith = async (files) => {
    await rest();
    await crashWith(files);
  };
  const path = join(p.f.dir.root, 'ledger', 'revocations.jsonl');
  const one = (sql: string, id: string): string =>
    String(p.read((r) => r.prepare(sql).get([id]))?.['v'] ?? 'none');
  return {
    ...{ p, path },
    get ledger() {
      return p.port('revocationLedger') as Ledger;
    },
    get purger() {
      return now.purger;
    },
    get backups() {
      return now.backups;
    },
    lines: () =>
      existsSync(path)
        ? readFileSync(path, 'utf8')
            .split('\n')
            .filter((l) => l !== '')
            .map((l) => JSON.parse(l) as LedgerLine)
        : [],
    meta: (key) => {
      const v = one('SELECT value AS v FROM meta WHERE key = ?', key);
      return v === 'none' ? null : v;
    },
    message(text) {
      const id = p.newId('msg');
      const thread = p.thread();
      p.tx((t) =>
        openOf(t)
          .db.prepare(
            `INSERT INTO messages (id, thread_id, role, source, blocks, origin, created_at)
             VALUES (?, ?, 'owner', 'owner', ?, 'owner', 0)`,
          )
          .run([id, thread, JSON.stringify([{ type: 'text', text }])]),
      );
      return id;
    },
    blocks: (id) => one('SELECT blocks AS v FROM messages WHERE id = ?', id),
    shown: (id) => one('SELECT value AS v FROM meta WHERE key = ?', `fake_shown:${id}`) !== '0',
    keyState: (id) => one('SELECT state AS v FROM approval_keys WHERE key_id = ?', id),
    deviceState: (id) => one('SELECT state AS v FROM devices WHERE id = ?', id),
    setIdentity: (key) => void (identity.now = key),
    async snapshot() {
      const { database } = p.f.dir;
      const aside = `${database}.${++copies}`;
      await p.f.store?.snapshotInto(aside);
      return () =>
        p.crashWith(() => {
          for (const tail of ['-wal', '-shm']) rmSync(`${database}${tail}`, { force: true });
          copyFileSync(aside, database);
        });
    },
  };
}
