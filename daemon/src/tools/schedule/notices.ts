import type { Json, Labels, ReminderAnswer, ReminderChange } from '@xinu/proto';
import { putNotice } from '../../engine/health.ts';
import type { Clock } from '../../ports.ts';
import type { AutomationId } from '../../scheduler/automation.ts';
import type { Stored } from '../../scheduler/rows.ts';
import type { Tx } from '../../store/index.ts';
import type { ToolContext } from '../types.ts';

/** A reminder that was asked for: one line in the chat, and nothing waits for the owner. */
export const REMINDER_MADE = 'reminder_made';
/** One that a bot thought of while it read something from outside. */
export const REMINDER_UNASKED = 'reminder_unasked';
/** From now on a kind of reminder is a real alarm, or is none any more. */
export const ALARM_KIND = 'alarm_kind';
export const AUTOMATION_STOPPED = 'automation_stopped';
/** A bot has put another version in force, or switched one on again, while it read something from outside. */
export const AUTOMATION_REPLACED = 'automation_replaced';
export const AUTOMATION_STARTED = 'automation_started';
/** Work for one time that did not run, or failed. */
export const AUTOMATION_MISSED = 'automation_missed';
/** Work that was started by hand, and did not run, for it has another version by now. */
export const AUTOMATION_CHANGED_SINCE = 'automation_changed_since';

/** Which automation the button of a card is about, and what the button needs. It is kept with it and gone with it. */
const stream = (cardId: string): string => `card:${cardId}`;
export function remember(t: Tx, clock: Clock, id: AutomationId, cardId: string | null, kept = ''): void {
  if (cardId === null) return;
  t.prepare(
    'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
  ).run([...[`aut:${id.bot}/${id.slug}`, stream(cardId), kept, clock.now()]]);
}
export function behind(t: Tx, cardId: string): (AutomationId & { kept: string }) | null {
  const row = t.prepare('SELECT account_id, position FROM cursors WHERE stream = ?').get([stream(cardId)]);
  const [, bot = '', slug = ''] = /^aut:([^/]+)\/(.+)$/.exec(String(row?.['account_id'] ?? '')) ?? [];
  return bot === '' ? null : { bot, slug, kept: String(row?.['position']) };
}

/** What the button `other` of a line does. `about`: the firing it is about; `undone`: only after the last act is taken back. */
export interface OtherKept {
  change: ReminderChange;
  about?: string;
  undone?: boolean;
}
const OTHER = 'other:';
export function rememberOther(
  t: Tx,
  clock: Clock,
  id: AutomationId,
  cardId: string | null,
  k: OtherKept,
): void {
  if (cardId === null) return;
  t.prepare('INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)').run([
    ...[`aut:${id.bot}/${id.slug}`, `${OTHER}${cardId}`, JSON.stringify(k), clock.now()],
  ]);
}
export function otherBehind(t: Tx, cardId: string): OtherKept | null {
  const row = t.prepare('SELECT position FROM cursors WHERE stream = ?').get([`${OTHER}${cardId}`]);
  return row === undefined ? null : (JSON.parse(String(row['position'])) as OtherKept);
}

type Where = { ctx: Pick<ToolContext, 'threadId' | 'runId'>; labels: Labels };

/**
 * The line of ours that says when it comes and what it will say, with Undo (rule 48, R-689). From outside text it says what
 * was being read. `isOrdered`: an alarm, in work that the owner ordered by a message or by signing the routine.
 */
export function tellMade(
  t: Tx,
  clock: Clock,
  made: ReminderAnswer,
  o: Where & { text: Json | undefined; source?: string; isOrdered?: boolean },
): void {
  const isUnasked = o.source !== undefined && o.isOrdered !== true;
  const line = typeof o.text === 'string' ? `${made.line} It says: “${o.text.trim()}”.` : made.line;
  const text =
    o.source === undefined
      ? line
      : isUnasked
        ? `${line} Nobody asked for it: it was made while reading ${o.source}.`
        : `${line} It was made while reading ${o.source}.`;
  const card = putNotice(t, {
    ...{ code: isUnasked ? REMINDER_UNASKED : REMINDER_MADE, text },
    ...(made.other === undefined
      ? { actions: ['undo', 'open'] }
      : { actions: ['other', 'undo', 'open'], other: { label: made.other.label } }),
    ...{ threadId: o.ctx.threadId, runId: o.ctx.runId, labels: o.labels },
  });
  remember(t, clock, made, card);
  if (made.other !== undefined) rememberOther(t, clock, made, card, { change: made.other.change });
}
/** What Undo needs of the line about a kind: the very order, to be turned round. */
export interface KindKept {
  kind: string;
  on: boolean;
  runId: string;
}
export function tellKind(
  t: Tx,
  clock: Clock,
  { kind, on, ctx, labels }: Where & Omit<KindKept, 'runId'>,
): void {
  const card = putNotice(t, {
    code: ALARM_KIND,
    text: on
      ? `From now on reminders for “${kind}” are real alarms.`
      : `Reminders for “${kind}” are usual ones again.`,
    ...{ actions: ['undo', 'ack'], threadId: ctx.threadId, runId: ctx.runId, labels },
  });
  if (card === null) return;
  const kept: KindKept = { kind, on, runId: ctx.runId };
  t.prepare('INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)').run([
    ...[ALARM_KIND, stream(card), JSON.stringify(kept), clock.now()],
  ]);
}
export function kindBehind(t: Tx, cardId: string): KindKept | null {
  const row = t
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([ALARM_KIND, stream(cardId)]);
  return row === undefined ? null : (JSON.parse(String(row['position'])) as KindKept);
}
type About = Where & { s: AutomationId; name: string };
const DONE = {
  [AUTOMATION_STOPPED]: 'was stopped',
  [AUTOMATION_REPLACED]: 'was changed',
  [AUTOMATION_STARTED]: 'was switched on again',
} as const;
const WHILE_READING = 'while something from outside was being read';
/** The owner sees it, and one tap takes it back (rule 5). What the bot had read may have told it to. */
function tell(t: Tx, clock: Clock, code: keyof typeof DONE, o: About, kept: string, text?: string): void {
  const card = putNotice(t, {
    code,
    text: text ?? `“${o.name}” ${DONE[code]} ${o.labels.untrusted ? WHILE_READING : 'by your bot'}.`,
    ...{ actions: ['undo', 'ack'], threadId: o.ctx.threadId, runId: o.ctx.runId, labels: o.labels },
  });
  remember(t, clock, o.s, card, kept);
}
export const tellStopped = (t: Tx, clock: Clock, o: About & { s: Stored }): void =>
  tell(t, clock, AUTOMATION_STOPPED, o, o.s.approvedDigest ?? '');
export const tellStarted = (t: Tx, clock: Clock, o: About): void => tell(t, clock, AUTOMATION_STARTED, o, '');
/** `digest`: of the version that is in force now. `before`: the file as it was. */
export interface Replaced {
  digest: string;
  before: string;
}
export const tellReplaced = (t: Tx, clock: Clock, o: About & Replaced): void =>
  tell(t, clock, AUTOMATION_REPLACED, o, JSON.stringify({ digest: o.digest, before: o.before }));
/** Only its time is another. `when`: the new one in words. */
export const tellMoved = (t: Tx, clock: Clock, o: About & Replaced & { when: string }): void => {
  const text = `“${o.name}” now runs ${o.when}${o.labels.untrusted ? `. It was moved ${WHILE_READING}` : ''}.`;
  tell(t, clock, AUTOMATION_REPLACED, o, JSON.stringify({ digest: o.digest, before: o.before }), text);
};
