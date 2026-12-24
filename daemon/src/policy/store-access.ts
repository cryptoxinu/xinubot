import type { JsonObject } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { StoreAccess } from './facts.ts';
import { claimsOwn } from './free-list.ts';
import { storeAccessRule } from './registries.ts';
import type { StoredFacts } from './types.ts';

/** Well inside the time that a judgement has: whoever does not answer by then is not known. */
const READ_MS = 5_000;
const MAX_REF = 200;
const ACCESS: readonly unknown[] = ['only_owner', 'shared', 'unknown'];

export const UNKNOWN_STORE: StoreAccess = { ref: '', access: 'unknown', version: '' };

/** The stored form of an answer. Anything that is none of ours says nothing. */
function checked(found: unknown): StoreAccess {
  const { ref, access, version } = (found ?? {}) as Partial<Record<keyof StoreAccess, unknown>>;
  if (typeof ref !== 'string' || typeof version !== 'string' || !ACCESS.includes(access))
    return UNKNOWN_STORE;
  return { ref: ref.slice(0, MAX_REF), access: access as StoreAccess['access'], version };
}

/**
 * Asks the connector who has access to the place this effect writes to (R-269). Undefined where it does not matter. It
 * never throws: a reader that fails, or takes too long, has not said that the place is the owner's own.
 */
export async function readAccess(
  o: { clock: Clock; log: Logger },
  a: { tool: string; operation: string; target: JsonObject } & Pick<StoredFacts, 'effect' | 'reach'>,
): Promise<StoreAccess | undefined> {
  if (!claimsOwn({ ...a, effect: a.effect ?? 'external_effect' })) return undefined;
  const read = storeAccessRule(a.tool);
  if (read === undefined) return UNKNOWN_STORE;
  try {
    const found = Promise.try(() => read(structuredClone(a.target)));
    return checked(await withDeadline(o.clock, READ_MS, found, () => new XinuError('timeout', 'no answer')));
  } catch (e) {
    o.log.error('policy.store_access', e, { tool: a.tool, operation: a.operation });
    return UNKNOWN_STORE;
  }
}

/** Whether what the owner signed for no longer holds: others can read it who could not then. */
export const isWider = (then: StoreAccess | undefined, now: StoreAccess | undefined): boolean =>
  now !== undefined &&
  now.access !== 'only_owner' &&
  (then?.access !== now.access || then.version !== now.version);
