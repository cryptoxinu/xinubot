import type { TextTarget } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';

/** The kind of the account and the id of its service. */
export const APPLE_MESSAGES = 'apple_messages';

/** One way to write a number or an address, the same as in Xinu Host (`normalHandle` in `TextStore.swift`). */
export function normal(raw: string): string {
  const given = raw.trim().normalize('NFC');
  if (given.includes('@')) return given.toLowerCase();
  return /^[+\d ()./\u00a0-]+$/.test(given) ? given.replaceAll(/[^+\d]/g, '') : given;
}
export const people = (handles: readonly string[]): string[] => [...new Set(handles.map(normal))].toSorted();

/** Who is in a chat, in one value: the same people give the same one, in whatever order and form they are written. */
export function membersDigest(members: readonly string[]): string {
  const all = [...new Set(members.map(normal))].map((m) => new TextEncoder().encode(m));
  const sorted = all.toSorted((a, b) => Buffer.compare(a, b)).map((b) => new TextDecoder().decode(b));
  return sha256Hex(new TextEncoder().encode(sorted.join('\n')));
}

const NEW = 'new:';
/** The chat with somebody to whom nobody has written on this Mac. Only the owner can begin it, in their Messages. */
export const newChat = (handle: string): string => `${NEW}${normal(handle)}`;
export const isNew = (chat: string): boolean => chat.startsWith(NEW);
export const personOfNew = (chat: string): string => chat.slice(NEW.length);

/** What Messages can write to: a number with the code of its country, or a mail address. */
export const isReachable = (handle: string): boolean =>
  /^\+[1-9]\d{6,14}$/.test(handle) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(handle);

export const isText = (t: { channel: string }): t is TextTarget => t.channel === 'text';
