import { randomBytes } from 'node:crypto';
import type { Clock } from './ports.ts';

/** The prefixes of the ids in `proto/schema/common.json`. */
export const ID_PREFIXES = [
  ...(['thr', 'msg', 'run', 'stp', 'act', 'apr', 'crd', 'drf', 'dev', 'occ', 'fct', 'chk', 'ent'] as const),
  ...(['prp', 'tmb', 'sty', 'tsk', 'rec', 'wks', 'wkp', 'wkl', 'lse', 'grt', 'acc', 'fld'] as const),
  ...([
    'trn',
    'dfl',
    'dce',
    'fjb',
    'doc',
    'itm',
    'vw',
    'wsh',
    'mnd',
    'ern',
    'fpk',
    'pic',
    'och',
    'exp',
    'mtg',
    'ofr',
    'fnd',
  ] as const),
  ...(['mpc'] as const),
  // Work in the bot's own Mac.
  ...(['dpr', 'djb'] as const),
  // The house.
  ...(['rm', 'hl', 'prt', 'grp'] as const),
] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];
export type NewId = (p: IdPrefix) => string;

/** Of our ids: no letter that looks like a digit. */
export const DIGITS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RANDOM_BITS = 80n;

function encode(value: bigint, length: number): string {
  let text = '';
  for (let i = 0; i < length; i++) {
    text = (DIGITS[Number(value & 31n)] ?? '') + text;
    value >>= 5n;
  }
  return text;
}

/** The moment that an id of `idMaker` was made at, as far as its order goes. */
export function timeOfId(id: string): number {
  let time = 0;
  for (const digit of id.slice(id.indexOf('_') + 1).slice(0, 10)) time = time * 32 + DIGITS.indexOf(digit);
  return time;
}

/**
 * Ids of the form `<prefix>_<ULID>` that sort in the order they were made. Within one millisecond, or when the clock
 * steps back, the random part of the last id is raised by one.
 */
export function idMaker(
  clock: Pick<Clock, 'now'>,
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
