import type { HealthResult } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { XinuError } from '../errors.ts';
import type { HelperLink, HostClient } from '../helper/host-ports.ts';
import { identityFrom } from '../helper/identity.ts';
import type { Result } from '../helper/client.ts';

/** More than any part asks for: a Mac that is short of it ends the whole try-out from outside. */
const ROOM = 100 * 1024 ** 3;

/**
 * What stands in the place of Xinu Host in a try-out (R-569, the second wall). It holds no key, no permission and no
 * sign-in, and answers one question alone: how the Mac is. The key by which the try-out signs is made here and dies with it.
 */
export function noHost(o: { version: string; now: number }): HelperLink {
  const health: HealthResult = {
    ...{ schemaVersion: 1, appVersion: o.version, macosBuild: '', bootTime: o.now, epoch: 0 },
    ...{ namespaces: [], posture: [], dates: [], loadPerCore: 0, freeDiskBytes: ROOM },
  };
  const client: HostClient = {
    call: (method) =>
      method === 'system.health'
        ? Promise.resolve(health as Result<typeof method>)
        : Promise.reject(new XinuError('permission_missing', 'a try-out reaches nothing of this Mac')),
    handle: () => undefined,
    serve: () => undefined,
    close: () => undefined,
    withhold: () => undefined,
  };
  return { client, health, identity: identityFrom(newKey().privateText()) };
}
