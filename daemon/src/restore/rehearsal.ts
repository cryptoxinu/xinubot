import { generateKeyPairSync } from 'node:crypto';
import { PROTOCOL_VERSION } from '@xinu/proto';
import { systemClock } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { HelperLink } from '../helper/host-ports.ts';
import { identityFrom } from '../helper/identity.ts';
import { rehearse } from '../host.ts';
import { createLogger } from '../log.ts';
import { modules } from '../modules.ts';
import { noTrash } from '../tools/files/trash.ts';
import { PatternRedactor } from '../redact/pattern-redactor.ts';
import { openDataDir } from '../store/datadir.ts';
import { openStore } from '../store/index.ts';
import { RestoreFiles } from './journal.ts';
import type { RestoreReport } from './report.ts';

/**
 * What a start does with a restore whose files are in place, in the copy of a data folder: the migration, the restore
 * transaction and the whole ledger, with the very parts of the daemon (rule 28). It runs in a thread of its own, so its
 * registries are not the ones of the daemon. Nothing is served and nothing works, and there is no Xinu Host and no key.
 */
export async function rehearseIn(root: string): Promise<RestoreReport> {
  const dir = openDataDir(root);
  const redactor = new PatternRedactor();
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
  const store = openStore({ dir, clock: systemClock, redactor, log });
  const none = (): never => {
    throw new XinuError('unsupported', 'a test of a backup has no daemon');
  };
  try {
    const link = noHost();
    const entries = modules({
      ...{ dir, redactor, address: { port: 0 }, link: () => link, shutdown: none, parts: () => [] },
      toTrash: noTrash,
    });
    await rehearse({ clock: systemClock, log, entries, store });
  } finally {
    store.close();
  }
  const report = new RestoreFiles(root).report<RestoreReport>();
  if (report === null) throw new XinuError('tool_failed', 'the test of the backup came to no report');
  return report;
}

/** In place of Xinu Host, with a key that nobody keeps. */
function noHost(): HelperLink {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const key = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
  return {
    client: {
      call: () => Promise.reject(new XinuError('unsupported', 'a test of a backup has no Xinu Host')),
      ...{ handle: () => undefined, serve: () => undefined },
      ...{ close: () => undefined, withhold: () => undefined },
    },
    health: {
      ...{ schemaVersion: PROTOCOL_VERSION, appVersion: '', macosBuild: '', bootTime: 0, epoch: 0 },
      ...{ namespaces: [], posture: [], dates: [], loadPerCore: 0, freeDiskBytes: 0 },
    },
    identity: identityFrom(key),
  };
}
