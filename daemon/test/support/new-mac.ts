import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { KeyBundle } from '../../src/backup/recovery-key.ts';
import { systemClock } from '../../src/clock.ts';
import { connectHelper } from '../../src/helper/host-ports.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import { placeRestore } from '../../src/restore/place.ts';
import { openDataDir } from '../../src/store/datadir.ts';
import { FakeHelper } from './fake-helper.ts';
import { tempRoot } from './temp-store.ts';

/** A Mac that takes over: an empty data folder, and what Xinu Host has done there before the daemon starts (rule 22). */
export interface NewMac {
  root: string;
  files: RestoreFiles;
  /** In its Keychain: the key that the owner typed, and a new identity. */
  secrets: Record<string, string>;
  backup: { root: string; data: string };
  /** What the one who runs this computer calls themselves, when it is not the owner's own. */
  hosted?: string;
}

export function newMac(
  t: TestContext,
  o: {
    disk: string;
    key: KeyBundle;
    set: string;
    minEpoch?: number;
    startedAt?: number;
    /** Files that the owner has let go in Xinu Host. */
    without?: string[];
  },
): NewMac {
  const root = join(tempRoot(t), 'new');
  mkdirSync(join(root, 'restore'), { recursive: true, mode: 0o700 });
  const files = new RestoreFiles(root);
  files.write({
    ...{ v: 1, kind: 'restore', set: o.set, minEpoch: o.minEpoch ?? 1, step: 'begun' },
    startedAt: o.startedAt ?? Date.now(),
    ...(o.without === undefined ? {} : { without: o.without }),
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

/** Step 3 of a start on a new Mac, as the daemon does it. */
export async function step3(
  mac: Pick<NewMac, 'root' | 'secrets' | 'backup'>,
  o: { free?: number | (() => number); version?: string } = {},
): Promise<void> {
  const helper = new FakeHelper({ fixtures: {}, secrets: mac.secrets, backup: mac.backup });
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor: new PatternRedactor() });
  const { client } = await connectHelper({ transport: helper.transport, clock: systemClock, log });
  openDataDir(mac.root);
  try {
    const { free, version = '1.0.0' } = o;
    const now = typeof free === 'number' ? () => free : free;
    await placeRestore(client, mac.root, {
      version,
      ...(now === undefined ? {} : { free: () => Promise.resolve(now()) }),
    });
  } finally {
    client.close();
  }
}
