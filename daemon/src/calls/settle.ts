import type { Call } from './types.ts';
import type { CallParts } from './parts.ts';
import { hold, usageOf } from './money.ts';
import type { UnitName } from '../models/types.ts';

export interface Spent {
  micro: number;
  units: Partial<Record<UnitName, number>>;
  estimated?: boolean;
}
/** The step of the usage under which the signed sum of a call stands. */
export const stepIdOf = (callId: string): string => `call:${callId}`;

/**
 * Puts what a call has cost in the place of the sum that is held for it. After a crash the engine has counted that sum in
 * full. Once it is known what became of the call, only this is counted.
 */
export function settleCall(
  p: CallParts,
  c: Pick<Call, 'id' | 'runId' | 'reservationId'>,
  spent: Spent,
): void {
  if (c.reservationId === undefined) return;
  const id = c.reservationId;
  const read = () =>
    p.store().readTx((r) =>
      r
        .prepare(
          `SELECT r.state, r.amount_micro, r.provider, r.model, r.price_version, u.cost_micro
           FROM reservations r LEFT JOIN usage u ON u.reservation_id = r.id WHERE r.id = ?`,
        )
        .get([id]),
    );
  const row = read();
  if (row === undefined) return;
  const rates = {
    ...{ provider: String(row['provider']), model: String(row['model']) },
    version: Number(row['price_version']),
  };
  const b = p.budget().beside();
  const usage = usageOf(rates, spent.micro, spent.units, spent.estimated);
  if (row['state'] === 'held') {
    b.settle(id, spent.micro === 0 ? null : usage);
    return;
  }
  const isLeft = row['state'] === 'settled' && row['cost_micro'] === row['amount_micro'];
  if (!isLeft || spent.micro === row['amount_micro']) return;
  b.settle(id, null);
  if (read()?.['state'] !== 'released' || spent.micro === 0) return;
  const again = hold(b, {
    ...{ runId: c.runId, stepId: `${stepIdOf(c.id)}:after`, amountMicro: spent.micro, rates },
  });
  b.settle(again, usage);
}

/** Of a signature that was never taken: the sum was held for it, and then the process ended. */
export function releaseOrphans(p: CallParts): void {
  const ids = p.store().readTx((r) =>
    r
      .prepare(
        `SELECT r.id FROM reservations r WHERE r.step_id GLOB 'call:act_*' AND r.step_id NOT GLOB '*:after'
           AND r.state <> 'released' AND NOT EXISTS (SELECT 1 FROM calls c WHERE c.reservation_id = r.id)
           AND NOT EXISTS (SELECT 1 FROM call_ins i WHERE i.reservation_id = r.id)`,
      )
      .all([])
      .map((x) => String(x['id'])),
  );
  for (const id of ids) p.budget().beside().settle(id, null);
}
