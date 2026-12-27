import { domainOf } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import { TRIPS, isShared, registrable } from './domains.ts';
import { liveRows, revisionsOf } from './rows.ts';
import { segmentOf } from './segments.ts';
import type { Evidence } from './types.ts';

/** The mail behind the booking of this row, the first one. */
export const mailOf = (r: Reader, id: string): Evidence | undefined =>
  revisionsOf(r, id)[0]?.evidence.find((e) => e.kind === 'mail' && e.field === undefined);

/** Whether a rental company of a booking that stands writes from this address: they get the tone for such things. */
export function isRentalDesk(r: Reader, space: string, handle: string): boolean {
  const own = registrable(domainOf(handle));
  if (own === null || isShared(own)) return false;
  return liveRows(r, { space, slug: TRIPS })
    .map(segmentOf)
    .filter((s) => s.kind === 'car' && s.status !== 'cancelled')
    .some((s) => {
      const from = mailOf(r, s.id)?.senderDomain;
      return from !== undefined && registrable(from) === own;
    });
}
