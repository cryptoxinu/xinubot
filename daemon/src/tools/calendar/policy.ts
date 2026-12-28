import { createHash } from 'node:crypto';
import type { JsonObject } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { CalendarConnector } from '../../connectors/calendar/index.ts';
import { instantOf } from '../../connectors/calendar/time.ts';
import { XinuError } from '../../errors.ts';
import type { StoreAccess } from '../../policy/facts.ts';
import type { Invited } from '../../policy/registries.ts';
import {
  type Ask,
  type ProposedAction,
  registerAudience,
  registerCalendarSubject,
  registerFacts,
  registerFloor,
  registerInvited,
  registerStoreAccess,
  registerSubjectRule,
  signature,
  term,
} from '../../policy/index.ts';
import type { Store } from '../../store/index.ts';
import { type Aim, MOST_AT_ONCE, aimSeen, calendarSubject, subjectsOf } from './change.ts';

const CHANGES = ['create', 'update', 'delete'] as const;
const aimOf = (target: JsonObject): Partial<Aim> => target;
/** All of a series changes or goes, one is made, or an event becomes one: what is done once is there again and again. */
const isSeries = ({ scope, after }: Partial<Aim>): boolean =>
  scope === 'all' || (after?.recurrence ?? '') !== '';

/**
 * Why a change is asked about whatever the mode is (R-608). Each comes from the target that the owner signs, and who sees
 * the calendar also from what is read right before it is done. What a target leaves out counts against it.
 */
function whyAsk({ target, store, effect }: ProposedAction): Ask[] {
  // Nothing is changed yet: the owner is asked to let bots change this account.
  if (effect === 'internal_write') return [];
  const aim = aimOf(target);
  const hidesPeople = aim.hidesPeople !== false;
  const isTold = (aim.attendees ?? []).length > 0 || hidesPeople;
  const isOwners = aim.seen?.audience === 'only_owner' && store?.access === 'only_owner';
  return [
    ...(isTold ? [term('invitation')] : []),
    ...(isOwners ? [] : [term('shared_calendar')]),
    ...(isSeries(aim) ? [signature('whole_series')] : []),
    ...((aim.ahead ?? Infinity) > MOST_AT_ONCE ? [signature('many_events')] : []),
    ...((aim.rooms ?? []).length > 0 ? [signature('books_room')] : []),
    ...((aim.hidden ?? []).length > 0 ? [signature('hidden_text')] : []),
    // A permission names people, and nobody can have meant somebody whom the service does not name.
    ...(hidesPeople ? [signature('hidden_people')] : []),
    ...(aim.comesBack === true ? [] : [signature('no_way_back')]),
    ...(aim.beside === undefined ? [] : [signature('second_one')]),
  ];
}
const HOUR_MS = 60 * 60_000;
/**
 * A new event with guests, where all that would go out stands in its title, its place, its notes and its time, so that
 * code can find each of them in an order of the owner. Null for any other: a series, a second one, one that lasts longer
 * than an hour, a change of one that is there.
 */
function invitedIn(target: JsonObject): Invited | null {
  const aim = aimOf(target);
  const { act, after, attendees = [], rooms = [], hidden = [] } = aim;
  if (act !== 'create' || attendees.length === 0 || aim.hidesPeople !== false || aim.beside !== undefined)
    return null;
  if (isSeries(aim) || rooms.length > 0 || hidden.length > 0 || aim.seen?.audience !== 'only_owner')
    return null;
  const { title = '', location = '', notes = '', start, end } = after ?? {};
  if (title.trim() === '' || start?.kind !== 'timed' || end?.kind !== 'timed') return null;
  const [from, to] = [start, end].map((t) => instantOf(t.at, t.timeZone, t.second));
  if (from === undefined || to !== from + HOUR_MS) return null;
  return {
    ...{ title, more: [location, notes].filter((x) => x.trim() !== '') },
    ...{ guests: attendees, start: from },
  };
}
const digestOf = (x: unknown): string => createHash('sha256').update(JSON.stringify(x)).digest('hex');

/** What the policy is told of the calendar, each from the target that the owner signs (rules 7 to 9 and S1). */
export function registerCalendarPolicy(
  tool: string,
  p: { store: () => Store; calendar: CalendarConnector },
): void {
  registerFacts(tool, '*', []);
  for (const op of CHANGES) {
    registerFloor(tool, op, null, whyAsk);
    // Whoever is invited hears of it, also of what is taken away. Where the guests are hidden, nobody can say who does.
    registerAudience(tool, op, (target) => {
      const { told = [], hidesPeople = false } = aimOf(target);
      if (told.length === 0 && !hidesPeople) return null;
      const recipients = told.map(({ account, handle }) => ({ account, handle }));
      return { recipients, group: hidesPeople, public: false };
    });
  }
  registerInvited(tool, 'create', invitedIn);
  // The owner's word is given by the owner alone, each time, whatever the text of an invitation asks for (rule 10).
  registerFloor(tool, 'respond', null, ({ effect }) =>
    effect === 'internal_write' ? [] : [signature('answers_invitation')],
  );
  registerSubjectRule(tool, '*', null, subjectsOf);

  const accountOf = (id: string, space?: string): Account =>
    p.store().readTx((r) => p.calendar.row(r, id, space));
  registerStoreAccess(tool, async (target): Promise<StoreAccess> => {
    const { account = '', calendarId = '' } = aimOf(target);
    const a = accountOf(account);
    const { name, seen } = await p.calendar.audience(a, calendarId);
    const { audience, readers } = aimSeen(seen);
    return {
      ref: name,
      place: `calendar:${a.id}/${calendarId}`,
      access: audience,
      readers,
      version: digestOf([a.binding, calendarId, audience, readers]),
    };
  });
  registerCalendarSubject(async (space, { account, calendar }) => {
    const { name, seen } = await p.calendar.audience(accountOf(account, space), calendar);
    if (seen.audience === 'unknown')
      throw new XinuError(
        'unsupported',
        'the service does not say who sees this calendar, so no permission can stand for it: each change there asks',
      );
    return calendarSubject(account, { id: calendar, name }, aimSeen(seen));
  });
}
