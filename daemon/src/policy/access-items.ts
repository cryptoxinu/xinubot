import type { Json, JsonObject } from '@xinu/proto';
import type { Trust } from './signed-items.ts';
import { RECIPIENT_KINDS } from './types.ts';

/**
 * The choice "Full access" (R-163). `full_access` is that of every bot; `<bot>.full_access` is that of one, and wins over
 * it. `send.<kind>` says for each kind of people whether a message goes out shown or unshown.
 */
export const FULL_ACCESS = 'full_access';
const ACCESS_KEY = /^(?:([\w-]{1,64})\.)?full_access$/;
export const SEND_KEY = new RegExp(`^send\\.(${RECIPIENT_KINDS.join('|')})$`);
export const isAccessKey = (key: string): boolean => ACCESS_KEY.test(key);
/** Whether an item belongs to the choice: such items are changed by themselves, and never beside another (R-536). */
export const isOfAccess = ({ kind, key }: { kind: string; key: string }): boolean =>
  kind === 'thing_setting' && (isAccessKey(key) || SEND_KEY.test(key));
/** The bot whose own choice this is; null for that of every bot. */
export const botOfAccess = (key: string): string | null => ACCESS_KEY.exec(key)?.[1] ?? null;

export const ASK_FIRST = 'ask_first';
/** `manifest`: the digest of what the owner saw. */
export type AccessValue = typeof ASK_FIRST | { choice: 'on'; manifest: string };
export function accessValue(v: unknown): AccessValue | null {
  if (v === ASK_FIRST) return v;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const { choice, manifest, ...rest } = v as JsonObject;
  if (choice !== 'on' || typeof manifest !== 'string' || !/^[0-9a-f]{64}$/.test(manifest)) return null;
  return Object.keys(rest).length === 0 ? { choice, manifest } : null;
}

export const ownKey = (bot: string): string => `${bot}.${FULL_ACCESS}`;

/** What such an item counts as with what its signature is worth now. Unsigned it can only be the narrow one. */
export function countingAccess(key: string, value: unknown, trust: Trust): Json {
  if (SEND_KEY.test(key)) return trust === 'in_force' && value === 'send' ? 'send' : 'show';
  const said = trust === 'in_force' ? accessValue(value) : null;
  return said ?? ASK_FIRST;
}
/** Whether it lets a bot do more than its narrow value. */
export const isWideAccess = (value: unknown): boolean =>
  value === 'send' || (typeof value === 'object' && value !== null);
