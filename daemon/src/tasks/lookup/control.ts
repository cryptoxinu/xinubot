import type { Judged } from '../../browser/page/tab.ts';
import { XinuError } from '../../errors.ts';
import { siteKey } from '../../policy/named-sites.ts';

/** A planned search acts only on controls of its own site that look something up (R-378, rules 52 to 54). */
export function requireSearch(
  now: Pick<Judged, 'origin' | 'class'>,
  { name, origin, label }: { name: string; origin: string; label: string },
): void {
  if (siteKey(now.origin) !== siteKey(origin))
    throw new XinuError('policy_blocked', `this control is of ${now.origin} and not of ${label}`);
  if (now.class !== 'read')
    throw new XinuError(
      'policy_blocked',
      `"${name}" is no part of a planned search. If it only looks something up, press it with the tool browser in this tab`,
      { class: now.class },
    );
}
