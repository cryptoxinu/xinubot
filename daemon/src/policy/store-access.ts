import type { JsonObject } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { StoreAccess } from './facts.ts';
import { readsStore } from './free-list.ts';
import { readersFit } from './readers.ts';
import { storeAccessRule } from './registries.ts';
import type { StoredFacts } from './types.ts';

/** Well inside the time that a judgement has: whoever does not answer by then is not known. */
const READ_MS = 5_000;
const MAX_REF = 200;
const ACCESS: readonly unknown[] = ['only_owner', 'shared', 'unknown'];

const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

export const UNKNOWN_STORE: StoreAccess = { ref: '', access: 'unknown', version: '' };

/** The stored form of an answer. Anything that is none of ours says nothing. */
function checked(found: unknown): StoreAccess {
  const { ref, place, access, version, readers } = (found ?? {}) as Partial<
    Record<keyof StoreAccess, unknown>
  >;
  if (typeof ref !== 'string' || typeof version !== 'string' || !ACCESS.includes(access))
    return UNKNOWN_STORE;
  if (readers !== undefined && !isList(readers)) return UNKNOWN_STORE;
  if (place !== undefined && typeof place !== 'string') return UNKNOWN_STORE;
  return {
    ...{ ref: ref.slice(0, MAX_REF), access: access as StoreAccess['access'], version },
    ...(place === undefined ? {} : { place }),
    ...(readers === undefined ? {} : { readers: [...readers] }),
  };
}

/**
 * Asks the connector who has access to the place this effect writes to (R-269). Undefined where it does not matter. It
 * never throws: a reader that fails, or takes too long, has not said that the place is the owner's own.
 */
export async function readAccess(
  o: { clock: Clock; log: Logger },
  a: { tool: string; operation: string; target: JsonObject } & Pick<StoredFacts, 'effect' | 'reach'>,
): Promise<StoreAccess | undefined> {
  if (!readsStore({ ...a, effect: a.effect ?? 'external_effect' })) return undefined;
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
export function isWider(then: StoreAccess | undefined, now: StoreAccess | undefined): boolean {
  if (now === undefined || now.access === 'only_owner') return false;
  if (then?.access !== now.access) return true;
  if (then.version === now.version) return false;
  // Where each of them is known, one who can no longer read it takes nothing from what was signed.
  return then.readers === undefined || now.readers === undefined || !readersFit(now.readers, then.readers);
}
