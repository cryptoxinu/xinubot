import { isSpace } from '../bots/names.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { MAC_KEPT_PLACES, MAC_KEYS, MAC_LICENCE, macEnabledKey, spaceOfMacKey } from '../policy/mac-items.ts';
import { type ChangedItem, onPolicyChange, onPolicyConfirm } from '../policy/registries.ts';
import { signedItem } from '../policy/signed-items.ts';
import { openOf } from '../store/index.ts';
import { placesIn } from './kept-places.ts';

export interface MacWord {
  /** When the owner confirmed the sentence of Apple's terms (D72). Null: not yet. */
  licenceAt: number | null;
  isEnabled: boolean;
}

/** The date and the sentence that was shown. */
function licenceIn(v: unknown): { at: number; text: string } | null {
  if (typeof v !== 'object' || v === null) return null;
  const { at, text } = v as { at?: unknown; text?: unknown };
  return typeof at === 'number' && Number.isSafeInteger(at) && typeof text === 'string' && text.trim() !== ''
    ? { at, text }
    : null;
}

/** What the owner's signature says now. Anything that is not in force, or cannot be read, is a no. */
export const macWord = (r: Reader, space: string): MacWord => ({
  licenceAt: licenceIn(signedItem(r, 'thing_setting', MAC_LICENCE))?.at ?? null,
  isEnabled: signedItem(r, 'thing_setting', macEnabledKey(space)) === true,
});

function check({ key, value }: ChangedItem): void {
  if (key === MAC_LICENCE) {
    if (licenceIn(value) === null)
      throw new XinuError('invalid_argument', 'the licence needs its date and the sentence that was shown');
    return;
  }
  if (key === MAC_KEPT_PLACES) {
    if (value !== null && placesIn(value) === null)
      throw new XinuError('invalid_argument', 'it is a list of names of sites, such as bank.example');
    return;
  }
  if (!isSpace(spaceOfMacKey(key))) throw new XinuError('invalid_argument', 'there is no such setting');
  if (typeof value !== 'boolean') throw new XinuError('invalid_argument', 'it is on or off');
}

/** In `wire`. `onOff`: the owner has switched a Mac off, and what runs of it ends. */
export function registerMacSettings(onOff: () => void): void {
  onPolicyChange(
    'thing_setting',
    {
      check: (_, item) => check(item),
      after(t, items) {
        if (items.some((i) => spaceOfMacKey(i.key) !== null && i.value === false))
          openOf(t).afterCommit.push(onOff);
      },
    },
    MAC_KEYS,
  );
  // What is stored is all there is to it: it is read at each start.
  onPolicyConfirm('thing_setting', MAC_KEYS, () => undefined);
}
