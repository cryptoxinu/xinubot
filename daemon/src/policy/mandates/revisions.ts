import type { MandateChangeAnswer } from '@xinu/proto';
import type { SqlValue, Tx } from '../../store/index.ts';
import type { MandateParts } from './parts.ts';
import { type Mandate, readMandate, tellMandate, termRows } from './rows.ts';
import { redrawFor } from './stage.ts';

/**
 * Rule 20: every change that takes effect makes a new revision, by whatever route it came. What was signed is not
 * touched; a sheet whose last term has gone is suspended, and all that was drawn from it is drawn again.
 */
export function raise(
  p: MandateParts,
  t: Tx,
  id: string,
  o: {
    act: string;
    set?: Readonly<Record<string, SqlValue>>;
    body?: Record<string, string | number | string[]>;
  },
): MandateChangeAnswer {
  const before = readMandate(t, id);
  const isEmpty =
    before.state === 'in_force' && o.set?.['state'] === undefined && termRows(t, id).length === 0;
  const set = { ...o.set, ...(isEmpty ? { state: 'suspended', state_reason: 'no_terms' } : {}) };
  const columns = Object.keys(set);
  t.prepare(
    `UPDATE mandates SET ${[...columns.map((c) => `${c} = ?`), 'revision = revision + 1'].join(', ')} WHERE id = ?`,
  ).run([...Object.values(set), id]);
  const m = readMandate(t, id);
  p.audit.append(t, {
    kind: 'mandate',
    body: { mandateId: id, act: o.act, revision: m.revision, state: m.state, ...o.body },
  });
  tellMandate(t, id);
  redrawFor(p, t, m);
  return answerOf(m);
}

export const answerOf = (m: Mandate): MandateChangeAnswer => ({
  ...{ mandateId: m.id, revision: m.revision, state: m.state },
});
