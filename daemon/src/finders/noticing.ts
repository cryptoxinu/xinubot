import type { Store, Tx } from '../store/index.ts';

/** The row of `owner_state`: every device of the owner has it, also with no network. */
const KEY = 'noticing';

/** One switch for all that looks by itself. Without a word of the owner it is on. */
export const isNoticing = (store: Pick<Store, 'ownerState'>): boolean =>
  (store.ownerState({ key: KEY })[0]?.value as { on?: unknown } | null | undefined)?.on !== false;
export const setNoticing = (t: Tx, on: boolean, deviceId: string): void =>
  void t.putState({ key: KEY, deviceId, value: { on } });
