import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { KeyBundle } from '../../src/backup/recovery-key.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import { tempRoot } from './temp-store.ts';

/** A Mac that takes over: an empty data folder, and what Xinu Host has done there before the daemon starts (rule 22). */
export interface NewMac {
  root: string;
  files: RestoreFiles;
  /** In its Keychain: the key that the owner typed, and a new identity. */
  secrets: Record<string, string>;
  backup: { root: string; data: string };
}

export function newMac(
  t: TestContext,
  o: { disk: string; key: KeyBundle; set: string; minEpoch?: number; startedAt?: number },
): NewMac {
  const root = join(tempRoot(t), 'new');
  mkdirSync(join(root, 'restore'), { recursive: true, mode: 0o700 });
  const files = new RestoreFiles(root);
  files.write({
    ...{ v: 1, kind: 'restore', set: o.set, minEpoch: o.minEpoch ?? 1, step: 'begun' },
    startedAt: o.startedAt ?? Date.now(),
  });
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    ...{ root, files, backup: { root: o.disk, data: root } },
    secrets: {
      'backup.key': JSON.stringify(o.key),
      'daemon.identity': privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
    },
  };
}
