import type { Reader } from '../../engine/rows.ts';
import { digests, putTombstone } from '../../memory/tombstones.ts';
import type { Tx } from '../../store/index.ts';
import type { Finding } from './collect.ts';

/** So long a "No" holds (rules 22 and 35). */
export const REFUSED_MS = 90 * 86_400_000;
const PROPOSED = 'skill_proposal';
const OFFERED = 'learn_offer';

interface Refused {
  keys: ReadonlySet<string>;
  refs: ReadonlySet<string>;
}

/** What the owner did not want in the last 90 days, as digests. */
export function refusedOnes(r: Reader, now: number): Refused {
  const rows = r
    .prepare("SELECT match FROM tombstones WHERE kind = ? AND mode = 'suppress' AND created_at > ?")
    .all([PROPOSED, now - REFUSED_MS])
    .map((x) => JSON.parse(String(x['match'])) as { keyDigests: string[]; valueDigests: string[] });
  return {
    keys: new Set(rows.flatMap((m) => m.keyDigests)),
    refs: new Set(rows.flatMap((m) => m.valueDigests)),
  };
}
/** The same finding with one more case is still the same one. */
export function isRefused(r: Reader, f: Pick<Finding, 'key' | 'refs'>, { keys, refs }: Refused): boolean {
  if (keys.has(f.key)) return true;
  const digest = digests(r);
  const known = f.refs.filter((id) => refs.has(digest(id))).length;
  return known > 0 && known * 2 >= f.refs.length;
}

/**
 * The owner said no to a change that a bot proposed. The ids of its cases stand there as digests: as ids they would
 * hide those messages from every search.
 */
export function refuseProposal(
  t: Tx,
  o: {
    id: string;
    evidence: readonly string[];
    findings: readonly Pick<Finding, 'key' | 'refs'>[];
    at: number;
  },
): void {
  const digest = digests(t);
  const cited = new Set(o.evidence);
  putTombstone(t, {
    ...{ id: o.id, kind: PROPOSED, reason: '', mode: 'suppress', at: o.at },
    match: {
      refs: [],
      keyDigests: o.findings.filter((f) => f.refs.filter((id) => cited.has(id)).length > 1).map((f) => f.key),
      valueDigests: [...cited].map(digest),
    },
  });
}

const offerKey = (r: Reader, bot: string): string => digests(r)(`learn\n${bot}`);
export function refuseOffer(t: Tx, o: { id: string; bot: string; at: number }): void {
  putTombstone(t, {
    ...{ id: o.id, kind: OFFERED, reason: '', mode: 'suppress', at: o.at },
    match: { refs: [], keyDigests: [offerKey(t, o.bot)], valueDigests: [] },
  });
}
export const isOfferRefused = (r: Reader, bot: string, now: number): boolean =>
  r
    .prepare(
      `SELECT 1 FROM tombstones t WHERE t.kind = ? AND t.created_at > ? AND EXISTS (
         SELECT 1 FROM json_each(t.match, '$.keyDigests') WHERE value = ?) LIMIT 1`,
    )
    .get([OFFERED, now - REFUSED_MS, offerKey(r, bot)]) !== undefined;
