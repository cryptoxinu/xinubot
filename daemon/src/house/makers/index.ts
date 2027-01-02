import { XinuError } from '../../errors.ts';
import { type Description, checkDescription } from '../describe/check.ts';
import type { Coded } from './coded.ts';
import { HASS, HASS_AWAY } from './hass.ts';
import { HUE } from './hue.ts';
import lifx from './lifx.json' with { type: 'json' };
import { SHELLY } from './shelly.ts';
import { SMARTTHINGS } from './smartthings.ts';
import { SONOS } from './sonos/index.ts';

// The makers whose documented interface was read by us and stands in the signed build. One that a bot has described needs
// the signature of the owner (R-468), and is none of these.

function read(given: unknown): Description {
  const checked = checkDescription(given);
  if ('faults' in checked) throw new XinuError('invalid_argument', checked.faults.join('; '));
  return checked.description;
}
export const MAKERS: readonly Description[] = [lifx].map(read);
/** Sonos, whose speakers name each other and play together, so that all of them are one account. */
export const SPOKEN: readonly Description[] = [SONOS];
export const isSpoken = (d: Pick<Description, 'slug'>): boolean => SPOKEN.some((x) => x.slug === d.slug);
/** Makers that no description can hold, each with code of its own beside this file. */
export const CODED: readonly Coded[] = [HUE, SHELLY, HASS, HASS_AWAY, SMARTTHINGS];
export const codedNamed = (slug: string): Coded | undefined => CODED.find((m) => m.d.slug === slug);
/** The maker of ours that speaks to a thing at home with this key. */
export const codedFor = (key: string): Coded | undefined =>
  CODED.find((m) => m.sign !== undefined && key.startsWith(`${m.sign}:`));
export const makerNamed = (slug: string): Description | undefined =>
  [...MAKERS, ...SPOKEN, ...CODED.map((m) => m.d)].find((d) => d.slug === slug);
