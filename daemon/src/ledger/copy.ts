import { damaged, isNewer } from '../backup/manifest.ts';
import { type LedgerLine, readLine } from './entries.ts';

/** The ledger at the destination: a first line with the public halves of all identity keys, then the file as it is. */
export interface Copy {
  keys: string[];
  lines: LedgerLine[];
}
const VERSION = 1;

export const writeCopy = (keys: readonly string[], file: string): string =>
  `${JSON.stringify({ v: VERSION, keys })}\n${file}`;

export function readCopy(text: string): Copy {
  const [first = '', ...rest] = text.split('\n');
  let head: { v?: unknown; keys?: unknown };
  try {
    head = JSON.parse(first) as typeof head;
  } catch {
    return damaged('ledger');
  }
  if (typeof head.v === 'number' && head.v > VERSION) return isNewer();
  const { keys } = head;
  if (head.v !== VERSION || !Array.isArray(keys) || !keys.every((k) => typeof k === 'string'))
    return damaged('ledger');
  const lines = rest.filter((l) => l !== '').map(readLine);
  if (!lines.every((l) => l !== null)) return damaged('ledger');
  return { keys, lines };
}
