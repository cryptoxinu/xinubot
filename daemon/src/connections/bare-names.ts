import { likeness } from '../bots/likeness.ts';
import { KIND_WORDS, isOnlyAround } from './names.ts';

/** A name, and the service that it leads to. */
export interface Taken {
  id: string;
  name: string;
}

/** Each word as the eye takes it, with a space on both sides. */
const drawn = (name: string): string =>
  ` ${name
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter((w) => w !== '')
    .map(likeness)
    .join(' ')} `;
/** Whether one can be taken for the other, or stands in it: "Google Mail" would be found by whoever wants Google. */
function passesFor(a: string, b: string): boolean {
  const [x, y] = [drawn(a), drawn(b)];
  return likeness(a) === likeness(b) || x.includes(y) || y.includes(x);
}

/**
 * By the service: the name without its host, for each connector of a bot that may be found by it. The host is what tells
 * two of one name apart, so a name that is, or looks like, that of anything else here leads to none of them.
 */
export function bareNames(own: readonly Taken[], others: () => readonly Taken[]): Map<string, string> {
  if (own.length === 0) return new Map();
  const all = [...own, ...others(), ...KIND_WORDS.map((name) => ({ id: '', name }))];
  const isFree = ({ id, name }: Taken): boolean =>
    !isOnlyAround(name) && !all.some((x) => x.id !== id && passesFor(x.name, name));
  return new Map(own.filter(isFree).map(({ id, name }) => [id, name]));
}
