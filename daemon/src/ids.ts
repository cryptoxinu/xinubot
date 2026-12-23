import { randomBytes } from 'node:crypto';
import type { Clock } from './ports.ts';

export type IdPrefix =
  | 'thr'
  | 'msg'
  | 'run'
  | 'stp'
  | 'act'
  | 'apr'
  | 'crd'
  | 'drf'
  | 'dev'
  | 'occ'
  | 'fct'
  | 'chk'
  | 'ent'
  | 'prp'
  | 'tmb'
  | 'sty'
  | 'tsk'
  | 'rec'
  | 'wks'
  | 'lse'
  | 'grt'
  | 'acc'
  | 'fld';

const DIGITS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RANDOM_BITS = 80n;

function encode(value: bigint, length: number): string {
  let text = '';
  for (let i = 0; i < length; i++) {
    text = (DIGITS[Number(value & 31n)] ?? '') + text;
    value >>= 5n;
  }
  return text;
}

/**
 * Ids of the form `<prefix>_<ULID>` that sort in the order they were made. Within one millisecond, or when the clock
 * steps back, the random part of the last id is raised by one.
 */
export function idMaker(
  clock: Clock,
  random: (bytes: number) => Uint8Array = randomBytes,
): (p: IdPrefix) => string {
  let time = 0n;
  let tail = 0n;
  return (prefix) => {
    const now = BigInt(clock.now());
    if (now > time) {
      time = now;
      tail = BigInt(`0x${Buffer.from(random(10)).toString('hex')}`);
    } else {
      tail += 1n;
      if (tail >> RANDOM_BITS !== 0n) {
        time += 1n;
        tail = 0n;
      }
    }
    return `${prefix}_${encode(time, 10)}${encode(tail, 16)}`;
  };
}
