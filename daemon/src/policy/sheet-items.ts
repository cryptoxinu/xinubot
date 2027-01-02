import { sha256Hex } from '@xinu/proto/signing';
import { addressIn } from '../connections/files/types.ts';

/**
 * What the owner has signed of one sheet online that they share: the addresses of all the people who may open it while a
 * tracker follows it. An item of the kind `thing_setting`, or not there. The id of a file may hold letters that no key has.
 */
export const SHEET_KEYS = 'sheet:';
export const sheetKey = ({ account, fileId }: { account: string; fileId: string }): string =>
  `${SHEET_KEYS}${account}:${sha256Hex(fileId)}`;

/** More people than anybody reads before they sign. */
export const MOST_READERS = 50;
/** The addresses as they are signed: each once, in small letters and in order. Null: this is no such list. */
export function readersIn(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MOST_READERS) return null;
  const people = value.filter((x): x is string => typeof x === 'string' && addressIn(x) === x);
  const isInOrder = people.every((x, i) => i === 0 || (people[i - 1] ?? '') < x);
  return people.length === value.length && isInOrder ? people : null;
}
