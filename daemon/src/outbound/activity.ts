import type { ActivityAnswer, ActivityQuery, ActivityRow, DigestItem } from '@xinu/proto';
import { lineOf } from '../attention/today-parts.ts';
import { isLookedUp } from '../engine/health.ts';
import { findSpec, isOrdered, sentByEngine } from '../engine/registry.ts';
import { type Reader, actionsWhere, findRun, isBlanked } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { Visibility } from '../gateway/private.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Drafts } from '../voices/drafts.ts';
import type { Draft } from '../voices/types.ts';

// "Done for you" (R-164): what bots did outside on the word of a rule or of something signed before, and not on a tap.

const DAY_MS = 24 * 60 * 60_000;
const DAYS = 7;
const MOST = 200;
const TITLE = 160;
const TEXT = 600;
const NAMES = 3;

interface Alone {
  a: Action;
  run: NonNullable<ReturnType<typeof findRun>>;
  at: number;
}
/** What waits, is on its way or was done since then, the newest first. What the owner ordered in words was asked for. */
function doneAlone(r: Reader, since: number, isSeen: (threadId: string) => boolean): Alone[] {
  return actionsWhere(
    r,
    `(authorised_by = 'policy' OR authorised_by GLOB 'grant:*')
       AND (state IN ('dispatched', 'confirmed', 'unconfirmed') OR (state = 'approved' AND undo_until IS NOT NULL))
       AND ifnull(dispatched_at, created_at) >= ?`,
    [since],
  )
    .flatMap((a) => {
      const run = findRun(r, a.runId);
      const { order, effect } = a.facts;
      const isAsked = order !== undefined || isOrdered(a) || effect === 'read';
      if (run === null || isAsked || isBlanked(a) || !isSeen(run.threadId)) return [];
      if (!sentByEngine(a) && findSpec(a.tool, a.operation)?.about === undefined) return [];
      return [{ a, run, at: a.dispatchedAt ?? a.createdAt }];
    })
    .toSorted((x, y) => y.at - x.at)
    .slice(0, MOST);
}

const stateOf = (r: Reader, a: Action): ActivityRow['state'] => {
  if (a.state === 'approved') return 'waiting';
  if (a.state === 'confirmed') return 'confirmed';
  return a.state === 'dispatched' || isLookedUp(r, a) ? 'sent' : 'unknown';
};
function whyOf({ authorisedBy, decision }: Action): string {
  if (authorisedBy !== 'policy') return 'You signed that this may be done without asking.';
  const rule = decision.rules.findLast((x) => x.step === 5)?.ruleId ?? '';
  if (rule.startsWith('full_access.')) return 'You gave this bot full access.';
  if (rule.startsWith('mode.')) return 'This bot works without asking you first.';
  return rule.startsWith('free.') ? 'It changes only what is yours.' : 'Your rules allow it.';
}

const KINDS: Readonly<Record<string, string>> = { mail: 'Mail', text: 'Text' };
const named = ({ context }: Draft): string => {
  const all = context.recipients.map(({ name, handle }) => name ?? handle);
  const more = all.length > NAMES ? ` and ${all.length - NAMES} more` : '';
  return `${all.slice(0, NAMES).join(', ')}${more}`;
};
/** What the target calls the thing, which can be the words of somebody else. */
const thingIn = ({ target }: Action): string | null => {
  const name = [target['title'], target['name']].find((x) => typeof x === 'string' && x.trim() !== '');
  return typeof name === 'string' ? `"${insideQuotes(lineOf(name, TITLE))}"` : null;
};

export function mountActivity(o: { clock: Clock; drafts: () => Drafts }): void {
  function rowOf(r: Reader, { a, run, at }: Alone): ActivityRow {
    const { id: actionId } = a;
    const base = {
      ...{ actionId, at, threadId: run.threadId, bot: run.bot, space: run.space },
      ...{ state: stateOf(r, a), why: whyOf(a) },
    };
    const row = r.prepare('SELECT id FROM drafts WHERE action_id = ?').get([actionId]);
    if (row === undefined) {
      const about = findSpec(a.tool, a.operation)?.about;
      const thing = thingIn(a);
      return {
        ...base,
        title: about === undefined ? 'A message' : `A change to ${about}`,
        ...(thing === null ? {} : { text: thing }),
      };
    }
    const d = o.drafts().read(r, String(row['id']));
    return {
      ...base,
      title: lineOf(`${KINDS[d.channel] ?? 'Message'} to ${named(d)}`, TITLE),
      text: lineOf(o.drafts().textOf(r, d), TEXT),
      cardId: d.cardId,
      ...(a.state === 'approved' && a.undoUntil !== undefined ? { undoUntil: a.undoUntil } : {}),
    };
  }
  mount<RouteInput<null, ActivityQuery>, ActivityAnswer>('GET /activity', {
    handle(t, { query: { days = DAYS } }, c) {
      const seen = new Visibility(t, c.deviceId);
      const all = doneAlone(t, o.clock.now() - days * DAY_MS, (id) => seen.thread(id));
      return { status: 200, response: { rows: all.map((x) => rowOf(t, x)) } };
    },
  });
}

const counted = (n: number, when: string): string =>
  `${n === 1 ? 'One thing was' : `${n} things were`} done for you ${when}`;
/** For the last lines of Today: what one device may see of a day. */
export function doneTodayWords(
  r: Reader,
  day: { from: number; to: number },
  seen: Visibility,
): string | null {
  const n = doneAlone(r, day.from, (id) => seen.thread(id)).filter((x) => x.at < day.to).length;
  return n === 0 ? null : counted(n, 'without asking today');
}
/** One line with the count on the morning card. It stands in a talk that every device reads, so nothing private counts. */
export function morningLine(r: Reader, space: string, since: number): DigestItem[] {
  const isOpen = (id: string): boolean =>
    r.prepare('SELECT 1 AS n FROM threads WHERE id = ? AND private_to IS NOT NULL').get([id]) === undefined;
  const n = doneAlone(r, since, isOpen).filter((x) => x.run.space === space).length;
  if (n === 0) return [];
  return [
    {
      ...{ id: `alone:${space}`, title: counted(n, 'without asking'), summary: 'The list is in Today.' },
      ...{ source: { kind: 'done', ref: `alone:${space}` }, asksOwner: false, actions: [] },
    },
  ];
}
