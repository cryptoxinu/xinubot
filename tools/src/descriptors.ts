import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { systemClock } from '../../daemon/src/clock.ts';
import { readDirectory } from '../../daemon/src/connections/directory.ts';
import { faultsOf } from '../../daemon/src/connections/registry.ts';
import { HelperClient } from '../../daemon/src/helper/client.ts';
import type { HelperLink } from '../../daemon/src/helper/host-ports.ts';
import { streamTransport } from '../../daemon/src/helper/transport.ts';
import { type ModuleEntry, start } from '../../daemon/src/host.ts';
import { createLogger } from '../../daemon/src/log.ts';
import { modules } from '../../daemon/src/modules.ts';
import { PatternRedactor } from '../../daemon/src/redact/pattern-redactor.ts';
import { dataDir, openDataDir } from '../../daemon/src/store/datadir.ts';
import { openStore } from '../../daemon/src/store/index.ts';
import { noTrash } from '../../daemon/src/tools/files/trash.ts';

const nothing = (): void => undefined;

/**
 * What is wrong with the connections that this tree brings, one sentence each. The daemon is put together as it is at a
 * start, in an empty folder, and ended before any module begins to work.
 */
export async function descriptorFaults(
  more: readonly ModuleEntry[] = [],
  /** The list of services in the place of the one that ships. */
  directory?: unknown,
): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), 'xinu-descriptors-'));
  const dir = dataDir(root);
  const redactor = new PatternRedactor();
  const log = createLogger({ write: nothing, clock: systemClock, redactor });
  let found: string[] | null = null;
  // The first module is the first to reconcile, which is right after the last one was wired.
  const look: ModuleEntry = {
    module: {
      ...{ name: 'descriptors', core: true, requires: [], wire: nothing },
      reconcile() {
        const { orphans, faults } = faultsOf();
        // A start drops an entry that is wrong and goes on, so it has to be noticed here.
        found = [...orphans, ...faults, ...readDirectory(directory).faults];
        throw new Error('it has seen what it came for');
      },
    },
  };
  // A channel that is never opened: no module asks the helper anything while it is wired.
  const transport = streamTransport(() => {
    throw new Error('nothing is asked here');
  });
  const client = new HelperClient({ transport, clock: systemClock, log });
  const link = { client, identity: {}, health: null } as unknown as HelperLink;
  const all = modules({
    ...{ dir, redactor, address: { port: 1 }, link: () => link, shutdown: nothing, parts: () => [] },
    toTrash: noTrash,
  });
  try {
    await start({
      ...{ clock: systemClock, log, entries: [look, ...all, ...more] },
      steps: {
        guard: () => void openDataDir(root),
        helper: nothing,
        restore: nothing,
        store: () => openStore({ dir, clock: systemClock, redactor, log }),
        serve: nothing,
      },
    });
  } catch (e) {
    if (found === null) return [e instanceof Error ? e.message : 'the daemon could not be put together'];
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return found ?? [];
}
