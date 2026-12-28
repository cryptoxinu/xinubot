import type { HelperMethod } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type {} from './index.ts';

/** What a hosted installation does without at first (R-250). */
export type HostedOff =
  'desktop' | 'apple' | 'files' | 'host_approval' | 'node' | 'container' | 'guest' | 'local_model';

/** Every operation of these. The same list stands in Swift (`HostedProfile`), where Xinu Host refuses them once more. */
const NAMESPACES: ReadonlySet<string> = new Set(['desktop', 'apple', 'files', 'node', 'vm', 'container']);
/** These too: a search over the folders of the host. */
const OPERATIONS: ReadonlySet<string> = new Set(['system.file_find']);

/** Whether Xinu Host is not even asked. */
export const refusedInHosted = (method: HelperMethod): boolean =>
  NAMESPACES.has(method.slice(0, method.indexOf('.'))) || OPERATIONS.has(method);

/** For what the person who runs the computer does in the place of the owner (R-254). */
export function requireOwn(h: Pick<Host, 'optional'>): void {
  if (h.optional('installation')?.hosted() === true)
    throw new XinuError('unsupported', 'the person who runs this computer puts versions in place');
}

/** Whether this installation has a thing that a hosted one does without (R-250). */
export const isOffered = (h: Pick<Host, 'optional'>, feature: HostedOff): boolean =>
  h.optional('installation')?.offered(feature) !== false;
