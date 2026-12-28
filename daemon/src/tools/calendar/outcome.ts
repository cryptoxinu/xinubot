import type { JsonObject } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { isNowhere } from '../../connectors/calendar/became.ts';
import { type CalendarConnector, type EventDraft, eventId } from '../../connectors/calendar/index.ts';
import { isLike } from '../../connectors/calendar/like.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Action, Applied, LookedUp, Unsure } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { type Aim, APART_MS, LATE_MS } from './change.ts';
import { hasGoneOut, isSpentBefore, numberNow, triesOf } from './number.ts';
import { retireCreationUndo } from './undo.ts';
import { nowText } from './words.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

/** What stands on the card while nobody knows it. The first half is the act, and the second what the owner can expect. */
const STILL = {
  create: 'I still can’t confirm this. It may already be on your calendar.',
  update: 'I still can’t confirm this change. It may already be on your calendar, or come later.',
  delete: 'I still can’t confirm this deletion. The event may be gone already, or go later.',
  respond: 'I still can’t confirm this answer. It may already have gone out.',
} as const;
const named = (all: readonly string[]): string => all.map((x) => `“${insideQuotes(x)}”`).join(', ');

export interface OutcomeParts {
  calendar: CalendarConnector;
  now: () => number;
  read: <T>(fn: (r: Reader) => T) => T;
  /** In the transaction that settles it: the owner's button for a deletion that is proved. */
  offer: NonNullable<Applied['keep']>;
}

/** The number under which this new event was asked for, and since when somebody has tried that. */
export function numberOf(
  r: Reader,
  a: Pick<Account, 'id' | 'binding'>,
  aim: Aim,
  action: { id: string; at: number },
) {
  const mark = aim.mark ?? action.id;
  const tries = triesOf(r, a, mark).filter((x) => x.mark === mark && hasGoneOut(x));
  return {
    ...{ mark, key: numberNow(r, a, mark), isSpent: isSpentBefore(r, a, mark, action) },
    since: Math.min(action.at, ...tries.map((x) => x.at)) - APART_MS,
  };
}

/** The words for the owner while nothing proves the one or the other, or when to look again before that. */
function open(p: OutcomeParts, aim: Aim, went: number, more = ''): LookedUp {
  const now = p.now();
  if (now < went + LATE_MS) return { state: 'not_yet', until: went + LATE_MS };
  const looked = ` Looked last: ${nowText(now, p.calendar.zone())}.`;
  return {
    ...{ state: 'unsure', text: `${STILL[aim.act]}${more}${looked}` },
    no: aim.act === 'create' ? 'not_there' : 'not_done',
  } satisfies Unsure;
}

/**
 * What the calendar shows of a change whose answer was lost. It is done only where that is seen, and never "not done": for
 * that nothing here is a proof. What it shows was perhaps written over since, so there is no Undo for it; only a deletion
 * that the service itself confirms can be taken back.
 */
export async function outcomeOf(
  p: OutcomeParts,
  aim: Aim,
  a: Account | null,
  action: Action,
): Promise<LookedUp> {
  const went = action.dispatchedAt ?? action.createdAt;
  if (a === null) return open(p, aim, went, ' The calendar account is not signed in as it was then.');
  try {
    const found = await (aim.act === 'create'
      ? made(p, aim, a, action, went)
      : changed(p, aim, a, action.binding));
    if (found.is === 'done') return found.applied;
    const { unsearched } = found;
    return open(p, aim, went, unsearched.length === 0 ? '' : ` I could not look in ${named(unsearched)}.`);
  } catch (e) {
    // Before that time the engine asks once more by itself, and it writes down what was wrong.
    if (p.now() < went + LATE_MS) throw e;
    return open(p, aim, went, ' I could not reach the calendar this time.');
  }
}

type Seen = { is: 'done'; applied: Applied } | { is: 'open'; unsearched: string[] };
const done = (a: Account, ref: JsonObject, keep?: Applied['keep']): Seen => ({
  is: 'done',
  applied: { state: 'applied', ref: { account: a.id, ...ref }, ...(keep === undefined ? {} : { keep }) },
});

async function made(p: OutcomeParts, aim: Aim, a: Account, action: Action, went: number): Promise<Seen> {
  const owner = { id: a.id, binding: action.binding };
  const { key, since, isSpent } = p.read((r) => numberOf(r, owner, aim, { id: action.id, at: went }));
  const gone = () => done(a, { gone: true }, (t) => retireCreationUndo(t, action));
  if (isSpent) return gone();
  const found = await p.calendar.made(a, aim.calendarId, wholeOf(aim), key, since, {
    binding: action.binding,
  });
  if (found.is === 'there') return done(a, { event: eventId(found.calendar.id, found.event.id) });
  const { is, unsearched } = found;
  if (is !== 'gone') return { is: 'open', unsearched };
  // It was made, for the service says that it is no longer where it was. That it is deleted is certain only once nobody
  // can have put it into another calendar: Google says the same of one that was moved.
  return isNowhere(found) ? gone() : done(a, {});
}

async function changed(p: OutcomeParts, aim: Aim, a: Account, binding: number): Promise<Seen> {
  const id = aim.eventId ?? '';
  const at = { id, ...(aim.ref === undefined ? {} : { ref: aim.ref }) };
  const now = await p.calendar.now(a, aim.calendarId, at, { binding });
  if (now.is !== 'there') {
    const { is, unsearched } = now;
    // It is not where it was. Only once nobody has put it anywhere else is it deleted.
    if (aim.act !== 'delete' || !isNowhere(now)) return { is: 'open', unsearched };
    // One of a series is in a file with the others at some services, and what that is by now nobody can say.
    return done(a, { event: id }, is === 'gone' && aim.scope === null ? p.offer : undefined);
  }
  const { event, calendar } = now;
  if (event.version !== aim.version && event.status !== 'cancelled') {
    if (aim.act === 'update' && isLike(event, aim.after ?? {}))
      return done(a, { event: eventId(calendar.id, event.id) });
    // The answer was given for the event as the owner saw it, wherever it lies by now.
    if (aim.act === 'respond' && event.myResponse === aim.response)
      return done(a, {
        event: id,
        ...(aim.before?.start === undefined ? {} : { start: { ...aim.before.start } }),
      });
  }
  return { is: 'open', unsearched: [] };
}

/** The whole of a new event. */
export function wholeOf(aim: Aim): EventDraft {
  const { title, start, end } = aim.after ?? {};
  if (title === undefined || start === undefined || end === undefined)
    throw new XinuError('tool_failed', 'a new event has a title and a time');
  return { attendees: [], ...aim.after, title, start, end };
}
