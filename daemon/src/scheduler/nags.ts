import { quietUntil } from '../attention/quiet.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Automation, AutomationId, TimeTrigger } from './automation.ts';
import { endsAt, nextFiring } from './missed.ts';
import { type Chain, type Nag, isExtra, nagIn, nagKey, nextNag } from './reminder-form.ts';
import { type Occurrence, occurrencesWhere } from './rows.ts';

/** The key of the firing that this one says again, or its own. */
export const rootOf = (key: string): string => nagIn(key)?.root ?? key;

/** A firing and those that said it again, the oldest first. */
export function chainOf(r: Reader, id: AutomationId, root: string): Occurrence[] {
  const again = `g:${root}:`;
  return occurrencesWhere(
    r,
    'bot = ? AND automation = ? AND (trigger_key = ? OR substr(trigger_key, 1, ?) = ?)',
    [id.bot, id.slug, root, again.length, again],
  );
}

/**
 * The times at which a firing is said again, one after the other, from the last of `came` on. A device works with the same
 * ones while the Mac cannot be reached, so nothing here knows more than the reminder, its firing and the owner's clock.
 */
export function* nagsAfter(
  r: Reader,
  a: Pick<Automation, 'trigger' | 'expiresAt'>,
  nag: Nag,
  o: { root: string; came: readonly number[]; n: number; after?: number },
): Generator<{ at: number; key: string }> {
  const zone = ownerZone(r);
  const came = [...o.came];
  const [first] = came;
  if (first === undefined) return;
  // The next one of the clock takes its place.
  const next = nextFiring(a.trigger as TimeTrigger, zone, first, isExtra(o.root) ? null : o.root);
  const chain: Chain = { first, came, end: Math.min(next?.at ?? Infinity, endsAt(a, zone) ?? Infinity) };
  const where = { zone, quiet: (at: number) => quietUntil(r, at) };
  let at = nextNag(nag, chain, o.after ?? came.at(-1) ?? first, where);
  for (let n = o.n + 1; at !== null; n++) {
    yield { at, key: nagKey(o.root, n) };
    came.push(at);
    at = nextNag(nag, chain, at, where);
  }
}
