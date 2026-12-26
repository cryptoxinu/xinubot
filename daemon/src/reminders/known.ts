import type { DayPartAnswer, DayPartRequest } from '@xinu/proto';
import { ownerActed } from '../gateway/owner-act.ts';
import type { KnownLine } from '../memory/known-lines.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Store } from '../store/index.ts';
import { DAYPARTS, partsOf, usualParts } from './dayparts.ts';
import { PARTS } from './form.ts';
import { putTime } from './talk.ts';

const rowOf = (store: Store) => store.ownerState({ key: DAYPARTS })[0];

/** The hours of the owner's day that are not those of the table, as lines of what the bots know (rule 64). */
export function knownParts(store: Store): KnownLine[] {
  const row = rowOf(store);
  if (row === undefined) return [];
  const [now, usual] = [partsOf(row.value).times, usualParts().times];
  return PARTS.filter((part) => now[part] !== usual[part]).map((part) => ({
    ...{ id: `daypart:${part}`, at: row.at },
    text: `“${part.replaceAll('_', ' ')}” means ${now[part]} for you.`,
    undo: { route: 'POST /reminders/dayparts', body: { part } },
  }));
}

/** One hour of the day, set or put back to the table. What is set already stays as it is. */
export function mountDayParts(o: { clock: Clock; store: () => Store }): void {
  mount<RouteInput<DayPartRequest>, DayPartAnswer>('POST /reminders/dayparts', {
    handle(t, { body }, c) {
      const { part, time = usualParts().times[part] } = body;
      putTime(t, partsOf(rowOf(o.store())?.value), { part, time }, c.deviceId);
      ownerActed(t, c.deviceId, o.clock.now());
      return { status: 200, response: { part, time } };
    },
  });
}
