import type { GrantSwitch, TermDraft } from '@xinu/proto';
import { attendedTime } from '../../engine/periods.ts';
import type { Reader } from '../../engine/rows.ts';
import { omit } from '../case.ts';
import { DISCLOSE, type GrantRow } from '../grants.ts';
import { type For, forRun } from './audience.ts';
import { type Want, countingTerms, termKey } from './draw.ts';
import { type Mandate, findMandate, mandateOf } from './rows.ts';

/** The mandate that the private talks of this device have made of a shared one, while it has not ended. */
export function ownOf(r: Reader, shared: string, whose: For): Mandate | null {
  if (whose === null) return null;
  const row = r
    .prepare(
      `SELECT m.* FROM mandates m WHERE m.private_to = ? AND m.everyday = 0 AND m.state IN ('in_force', 'suspended')
         AND EXISTS (SELECT 1 FROM mandate_drafts d WHERE d.mandate_id = m.id AND d.state = 'accepted'
           AND json_extract(d.draft, '$.want.from') = ?) ORDER BY m.created_at DESC, m.id DESC LIMIT 1`,
    )
    .get([whose, shared]);
  return row === undefined ? null : mandateOf(row);
}

/** Signed for one form or a number of uses, so it is copied nowhere. */
export const isForOnce = ({ body }: GrantRow): boolean =>
  body.errand !== undefined || body.maxUses !== undefined;

/**
 * What a private talk changes of a shared mandate becomes a mandate of its own, with all that the shared one allows now: the
 * shared work goes on by its own terms, and no other device reads what the change says. A second change goes on from the
 * first. Any other wish is answered as it is. What the shared one covers beside outside content begins turned off again.
 */
export function ownWant(
  r: Reader,
  want: Want,
  o: { runId?: string | undefined; untrusted: boolean; now: number },
): Want {
  const whose = o.runId === undefined ? null : forRun(r, o.runId);
  const m = want.mandateId === undefined ? null : findMandate(r, want.mandateId);
  if (whose === null || m === null || m.privateTo !== undefined || m.everyday) return want;
  // Whoever draws it refuses these.
  if (m.bot !== want.bot || m.space !== want.space || m.state === 'stopped' || m.state === 'ended')
    return want;
  const own = ownOf(r, m.id, whose);
  if (own !== null) return { ...want, mandateId: own.id };

  const { remove = [], add = [], ...rest } = omit(want, 'mandateId');
  const stays = countingTerms(r, m, attendedTime(r, o.now))
    .map(({ g }) => g)
    .filter((g) => !remove.includes(g.id) && !isForOnce(g))
    .filter((g) => !(o.untrusted && g.body.operation === DISCLOSE));
  const asked = new Map(add.map((x) => [termKey(x), x]));
  const copied = stays.map((g): TermDraft => {
    const [was, x] = [termOf(g), asked.get(termKey(g.body))];
    asked.delete(termKey(g.body));
    if (x === undefined) return was;
    return { ...was, ...x, covers: [...new Set([...(was.covers ?? []), ...(x.covers ?? [])])].sort() };
  });
  const switches = new Set<GrantSwitch>([
    ...(want.switches ?? []),
    ...(stays.some((g) => g.body.coversTainted && !isAnswer(g)) ? (['tainted'] as const) : []),
    ...(stays.some((g) => g.body.coversDisclosure) ? (['disclosure'] as const) : []),
  ]);
  return {
    ...rest,
    ...{ from: m.id, purpose: want.purpose ?? m.purpose },
    purposeBy: (want.purpose === undefined ? m.purposeBy : want.purposeBy) ?? 'owner',
    ...{ reach: want.reach ?? m.reach, balance: want.balance ?? m.balance },
    ...{ report: want.report ?? m.report, awayDays: want.awayDays ?? m.awayDays },
    ...{ notAfter: want.notAfter ?? m.notAfter, add: [...copied, ...asked.values()] },
    ...(switches.size === 0 ? {} : { switches: [...switches].sort() }),
  };
}

/** The work of such a term is to answer outside content, so it covers that from the start. */
const isAnswer = ({ body }: GrantRow): boolean => body.subject.kind === 'wrote_first';
/** A term once more, as a wish. */
export function termOf(g: GrantRow): TermDraft {
  const { tool, operation, subject, covers, codeSource, coversTainted } = g.body;
  return {
    ...{ tool, operation, subject, covers: covers ?? [] },
    ...(g.perDay === undefined ? {} : { perDay: g.perDay }),
    ...(g.sameText === undefined ? {} : { sameText: g.sameText }),
    ...(codeSource === undefined ? {} : { codeSource }),
    ...(coversTainted && isAnswer(g) ? { coversTainted: true } : {}),
  };
}
