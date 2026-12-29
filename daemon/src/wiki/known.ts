import type { Labels } from '@xinu/proto';
import { bindingIn } from '../connectors/shared/account-work.ts';
import { findRow } from '../connections/rows.ts';
import { spoken } from '../memory/predicates.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import type { Redactor } from '../ports.ts';
import { unfit } from './checks.ts';
import type { Reader, Source } from './types.ts';

const MOST_KNOWN = 6;
const MOST_FACT = 300;

/**
 * What the owner's own facts say of the names of a page (rule 18), read anew each time and kept nowhere. Nothing that one
 * bot alone was told, that is sensitive or that was forgotten.
 */
export function knownOf(
  r: Reader,
  space: string,
  names: readonly string[],
  redactor: Pick<Redactor, 'redact'>,
): { text: string; labels: Labels }[] {
  return r
    .prepare(
      `SELECT f.predicate, f.value, f.labels FROM facts f WHERE f.scope IN ('owner', 'space:' || ?1)
         AND f.valid_to IS NULL AND f.sensitivity = 'normal' AND f.known_to IS NULL AND f.value <> '(none)'
         AND f.origin = 'owner' AND f.id NOT IN (${HIDDEN})
         AND lower(f.subject) IN (SELECT lower(value) FROM json_each(?2))
       ORDER BY f.valid_from DESC, f.id`,
    )
    .all([space, JSON.stringify(names)])
    .map((x) => ({
      text: `${spoken(String(x['predicate']))}: ${String(x['value'])}`,
      labels: JSON.parse(String(x['labels'])) as Labels,
    }))
    .filter((f) => unfit(redactor, f.text, MOST_FACT) === null)
    .slice(0, MOST_KNOWN);
}

/** Whether a source can still be asked for: its account is in this space, and is that of the same person (rule 20). */
export function opens(r: Reader, s: Source): boolean {
  if (s.state !== 'present') return false;
  if (s.account === null) return true;
  const a = findRow(r, s.account);
  return a?.space === s.space && a.state !== 'removing' && String(bindingIn(r, a)) === s.binding;
}
