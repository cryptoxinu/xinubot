import type { BrowserOptions } from '../../src/browser/module.ts';
import type { Phone } from '../../src/calls/line.ts';
import type { Address } from '../../src/gateway/loopback.ts';
import { type HelperLink, connectHelper } from '../../src/helper/host-ports.ts';
import type { PushOptions } from '../../src/gateway/push/module.ts';
import type { ModuleEntry } from '../../src/host.ts';
import type { Logger } from '../../src/log.ts';
import { modules } from '../../src/modules.ts';
import type { Clock, Redactor } from '../../src/ports.ts';
import type { DataDir } from '../../src/store/datadir.ts';
import type { TryOutParts } from '../../src/try/out.ts';
import type { ProvenanceCheck } from '../../src/update/provenance.ts';
import type { WebOptions } from '../../src/web/module.ts';
import { FakeHelper } from './fake-helper.ts';
import { trashIn } from './open-folder.ts';
import { STANDS_FOR_VENDORS } from './stands-for-vendors.ts';

interface Options {
  dir: DataDir;
  redactor: Redactor;
  address?: Address;
  web?: Pick<WebOptions, 'net' | 'ca'>;
  browser?: Omit<BrowserOptions, 'folder'>;
  /** The services that the build knows, in the place of its own list. */
  connections?: { directory?: unknown; googlePicked?: boolean };
  apple?: PushOptions;
  proves?: ProvenanceCheck;
  freeForUpdate?: () => Promise<number>;
  freeForCopy?: () => Promise<number>;
  tries?: Pick<TryOutParts, 'open' | 'program' | 'laid' | 'free' | 'reserve'>;
  hookPort?: number;
  importer?: boolean;
  /** A phone line that is not real. */
  phone?: Phone;
  github?: boolean;
}

/** The list that `main.ts` starts. Without `link` it can be read, and its helper cannot be wired. */
export const shipped = (o: Options, link?: () => HelperLink): ModuleEntry[] =>
  modules({
    ...{ address: { port: 0 }, shutdown: () => undefined, parts: () => [] },
    ...{ toTrash: trashIn(o.dir.root), ...o },
    models: STANDS_FOR_VENDORS,
    link() {
      if (link === undefined) throw new Error('no Xinu Host in this test');
      return link();
    },
  });

/** The same list, with the channel to a Xinu Host open as after step `helper`. */
export async function shippedWithHost(
  o: Options & { clock: Clock; log: Logger },
): Promise<{ helper: FakeHelper; entries: ModuleEntry[] }> {
  const helper = new FakeHelper({ fixtures: {} });
  const link = await connectHelper({ transport: helper.transport, clock: o.clock, log: o.log });
  return { helper, entries: shipped(o, () => link) };
}
