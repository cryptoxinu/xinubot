import type { JsonObject } from '@xinu/proto';
import type { CalendarConnector } from '../../connectors/calendar/index.ts';
import type { StoreAccess } from '../../policy/facts.ts';
import {
  type Ask,
  registerAudience,
  registerFacts,
  registerFloor,
  registerStoreAccess,
  registerSubjectRule,
  term,
} from '../../policy/index.ts';
import type { Store } from '../../store/index.ts';
import { type Aim, subjectsOf } from './change.ts';

const CHANGES = ['create', 'update', 'delete'] as const;
const aimOf = (target: JsonObject): Partial<Aim> => target as unknown as Partial<Aim>;

/** What the policy is told of the calendar, each from the target that the owner signs (rules 7 to 9 and S1). */
export function registerCalendarPolicy(
  tool: string,
  p: { store: () => Store; calendar: CalendarConnector },
): void {
  registerFacts(tool, '*', []);
  // Whoever is invited hears of it, also of what is taken away. With one that hides its guests nobody can say who does.
  const invites = ({ target }: { target: JsonObject }): Ask[] => {
    const { attendees = [], hidesPeople = false } = aimOf(target);
    return attendees.length > 0 || hidesPeople ? [term('invitation')] : [];
  };
  for (const op of CHANGES) {
    registerFloor(tool, op, null, invites);
    registerAudience(tool, op, (target) => {
      const { told = [], hidesPeople = false } = aimOf(target);
      if (told.length === 0 && !hidesPeople) return null;
      const recipients = told.map(({ account, handle }) => ({ account, handle }));
      return { recipients, group: hidesPeople, public: false };
    });
  }
  // An answer to an invitation is never given by itself, whatever the text of it asks for (rule 10).
  registerFloor(tool, 'respond', null, ({ effect }) =>
    effect === 'internal_write' ? [] : [term('invitation')],
  );
  registerSubjectRule(tool, '*', null, subjectsOf);
  registerStoreAccess(tool, async (target): Promise<StoreAccess> => {
    const { account = '', calendarId = '' } = aimOf(target);
    const a = p.store().readTx((r) => p.calendar.row(r, account));
    const { name, audience } = await p.calendar.audience(a, calendarId);
    const access = { own: 'only_owner', others: 'shared', unknown: 'unknown' } as const;
    return { ref: name, access: access[audience], version: `${a.binding} ${calendarId}` };
  });
}
