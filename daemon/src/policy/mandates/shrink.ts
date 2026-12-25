import type { MandateChangeAnswer, MandateShrinkRequest } from '@xinu/proto';
import { attendedTime } from '../../engine/periods.ts';
import { held as heldOf, ofMandate } from '../../engine/usage.ts';
import { XinuError } from '../../errors.ts';
import type { Row, SqlValue, Tx } from '../../store/index.ts';
import { tellGrant } from '../grants.ts';
import type { MandateParts } from './parts.ts';
import { noteReduced } from './restored.ts';
import { raise } from './revisions.ts';
import { readMandate, termRows } from './rows.ts';

type Less = Omit<MandateShrinkRequest, 'clientOpId'>;

const wider = (what: string): never => {
  throw new XinuError('needs_approval', `more of ${what} is a new sheet to sign`);
};

/** Rule 21: less of a mandate needs the device alone. Whatever would add or raise anything is refused. */
export function shrink(
  p: MandateParts,
  t: Tx,
  id: string,
  less: Less,
  o: { deviceId: string },
): MandateChangeAnswer {
  const m = readMandate(t, id);
  if (m.state === 'stopped' || m.state === 'ended')
    throw new XinuError('conflict', 'this mandate has ended', { state: m.state });
  if (less.baseRevision !== m.revision)
    throw new XinuError('conflict', 'the mandate has changed since this was shown', {
      ...{ reason: 'stale', revision: m.revision },
    });
  if (m.everyday && (less.modelDayMicro !== undefined || less.modelMonthMicro !== undefined))
    throw new XinuError('invalid_argument', 'it counts under the limits for all bots, and has no amount');
  const rows = new Map(
    [...termRows(t, id), ...termRows(t, id, 'suspended')].map((row) => [String(row['id']), row]),
  );
  const termOf = (grantId: string): Row => {
    const row = rows.get(grantId);
    if (row === undefined) throw new XinuError('not_found', 'the mandate has no such term');
    return row;
  };
  const lower = (what: string, to: number | undefined, from: unknown, least: number): number | undefined => {
    if (to === undefined || to === from) return undefined;
    if (typeof from !== 'number' || to > from) return wider(what);
    if (to < least) throw new XinuError('invalid_argument', `the least of ${what} is ${least}`, { least });
    return to;
  };

  const { remove = [], terms = [] } = less;
  for (const grantId of new Set(remove)) termOf(grantId);
  const numbers = terms.map(({ grantId, perDay, sameText }) => {
    const row = termOf(grantId);
    return {
      grantId,
      perDay: lower('its uses in a day', perDay, row['per_day'], 1),
      sameText: lower('the people for one text', sameText, row['same_text'], 5),
    };
  });
  // What is reserved already has gone out, or may have (R-070).
  const held = heldOf(t, ofMandate(id));
  const { modelDayMicro, modelMonthMicro } = m.balance;
  const balance = {
    modelDayMicro: lower('its balance for a day', less.modelDayMicro, modelDayMicro, held) ?? modelDayMicro,
    modelMonthMicro:
      lower('its balance for a month', less.modelMonthMicro, modelMonthMicro, held) ?? modelMonthMicro,
  };
  const now = attendedTime(t, p.clock.now());
  const set: Record<string, SqlValue | undefined> = {
    balance: JSON.stringify(balance) === JSON.stringify(m.balance) ? undefined : JSON.stringify(balance),
    away_days: lower('the days without you', less.awayDays, m.awayDays, 1),
    not_after: lower('its time', less.notAfter, m.notAfter, now),
  };
  const lowered = numbers.filter((x) => x.perDay !== undefined || x.sameText !== undefined);
  const changed = Object.fromEntries(
    Object.entries(set).flatMap(([k, v]) => (v === undefined ? [] : [[k, v]])),
  );
  if (remove.length === 0 && lowered.length === 0 && Object.keys(changed).length === 0)
    throw new XinuError('invalid_argument', 'this changes nothing');

  for (const { grantId, perDay, sameText } of lowered) {
    t.prepare(
      'UPDATE grants SET per_day = ifnull(?, per_day), same_text = ifnull(?, same_text) WHERE id = ?',
    ).run([perDay ?? null, sameText ?? null, grantId]);
    tellGrant(t, grantId);
  }
  for (const grantId of new Set(remove)) p.grants().end(t, grantId, 'revoked', 'removed');
  const answer = raise(p, t, id, {
    ...{ act: 'less', set: changed },
    body: {
      ...{ deviceId: o.deviceId, removed: [...new Set(remove)], lowered: lowered.map((x) => x.grantId) },
      numbers: Object.keys(changed),
    },
  });
  noteReduced(p, t, id, answer.revision);
  return answer;
}
