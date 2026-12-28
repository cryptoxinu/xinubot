import { XinuError } from '../../errors.ts';
import { type Description, checkDescription } from '../describe/check.ts';
import lifx from './lifx.json' with { type: 'json' };
import { SONOS } from './sonos/index.ts';

// The makers whose documented interface was read by us and stands in the signed build. One that a bot has described needs
// the signature of the owner (R-468), and is none of these.

function read(given: unknown): Description {
  const checked = checkDescription(given);
  if ('faults' in checked) throw new XinuError('invalid_argument', checked.faults.join('; '));
  return checked.description;
}
export const MAKERS: readonly Description[] = [lifx].map(read);
/** Makers that no description can hold, each with code of its own beside this file. */
export const SPOKEN: readonly Description[] = [SONOS];
export const isSpoken = (d: Pick<Description, 'slug'>): boolean => SPOKEN.some((x) => x.slug === d.slug);
export const makerNamed = (slug: string): Description | undefined =>
  [...MAKERS, ...SPOKEN].find((d) => d.slug === slug);
