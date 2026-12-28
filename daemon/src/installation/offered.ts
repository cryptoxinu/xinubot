import type { HelperMethod } from '@xinu/proto';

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
