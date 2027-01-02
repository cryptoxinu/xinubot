import { audienceOfThreads, mayHear } from '../engine/automation-visibility.ts';
import { cardRecord } from '../store/index.ts';
import { type Reader, shownAt } from '../engine/rows.ts';
import { Visibility } from '../gateway/private.ts';
import type { AutomationId } from '../scheduler/automation.ts';
import type { Reminder, Reminders } from '../scheduler/reminders.ts';
import { type Stored, audienceOf, findAutomation } from '../scheduler/rows.ts';
import { REMINDER_MADE, REMINDER_UNASKED } from '../tools/schedule/notices.ts';
import type { ReminderRef } from './form.ts';
import { tokensOf } from './words.ts';

/** A reminder that the owner has changed by a sentence, or by a tap on the line about it. */
export const REMINDER_CHANGED = 'reminder_changed';
const LINES: readonly string[] = [REMINDER_MADE, REMINDER_UNASKED, REMINDER_CHANGED];
/** For so long "that" is the reminder which was made or changed here (rule 66). */
const JUST_MS = 10 * 60_000;

/** The reminder that a sentence points at. */
export interface Meant {
  s: Stored;
  reminder: Reminder;
  /** Its card stands right above and is open, so this one time is what was answered. */
  firing?: { id: string; dueAt: number };
}
interface Where {
  threadId: string;
  bot: string;
  space: string;
  deviceId: string;
  now: number;
  zone: string;
}

/** Those that can be meant, by the order of R-496. Of several the owner says which: code never picks. */
export function meant(r: Reader, reminders: Pick<Reminders, 'list'>, ref: ReminderRef, w: Where): Meant[] {
  const above = isAbove(r, w);
  if ('card' in ref) return [];
  const all = seen(r, reminders, w);
  if ('last' in ref) {
    const found = all.find(({ s }) => s.bot === above?.id.bot && s.slug === above.id.slug);
    if (above === null || found === undefined) return [];
    return [{ ...found, ...(above.firing === undefined ? {} : { firing: above.firing }) }];
  }
  // "The five o'clock one" may be a meeting when nobody speaks of reminders here.
  if ('at' in ref && above === null) return [];
  return all
    .filter((x) => isNamed(x.reminder, ref, w.zone))
    .map((x) =>
      above?.id.slug === x.s.slug && above.firing !== undefined ? { ...x, firing: above.firing } : x,
    );
}
/** Whether these words are about this one. "That" is, as somebody who has it in front of them says it. */
export function isNamed(reminder: Reminder, ref: ReminderRef, zone: string): boolean {
  if ('last' in ref) return true;
  if ('card' in ref) return false;
  return 'words' in ref ? hasAll(reminder.text, ref.words) : isAt(reminder.nextAt, ref.at, zone);
}

/** Those of this bot and space, not done, that this device may see and that may be spoken of in this talk. */
function seen(r: Reader, reminders: Pick<Reminders, 'list'>, w: Where): Meant[] {
  const visible = new Visibility(r, w.deviceId);
  const there = audienceOfThreads(r, [w.threadId]);
  const shows = (s: Stored): boolean => mayHear(there, audienceOf(r, s));
  return reminders.list(r, w.bot, [w.space], shows).flatMap((reminder) => {
    const s = findAutomation(r, { bot: w.bot, slug: reminder.slug });
    const isShown = [s?.threadId, s?.originThread].every((x) => typeof x !== 'string' || visible.thread(x));
    return s === null || !isShown ? [] : [{ s, reminder }];
  });
}

/** The reminder that the newest card of the thread is about, when no bot has spoken of anything else since. */
function isAbove(
  r: Reader,
  { threadId, now }: Where,
): { id: AutomationId; firing?: Meant['firing'] & object } | null {
  const row = r
    .prepare('SELECT * FROM cards WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1')
    .get([threadId]);
  if (row === undefined) return null;
  const at = Number(row['created_at']);
  const spoken = r
    .prepare(
      `SELECT 1 AS n FROM events e JOIN messages m ON m.id = e.payload ->> '$.message.id'
       WHERE e.thread_id = ?1 AND e.type = 'message.created' AND m.role = 'bot' AND m.run_id IS NOT ?3
         AND e.seq > ${shownAt('?1', '?2')} LIMIT 1`,
    )
    .get([threadId, String(row['id']), typeof row['run_id'] === 'string' ? row['run_id'] : '']);
  if (spoken !== undefined) return null;
  const card = cardRecord(row);
  if (card.kind === 'reminder') {
    const { bot, slug, firingId, dueAt } = card.body;
    if (card.state === 'open') return { id: { bot, slug }, firing: { id: firingId, dueAt } };
    return now - (card.resolvedAt ?? at) > JUST_MS ? null : { id: { bot, slug } };
  }
  if (card.kind !== 'notice' || !LINES.includes(card.body.code) || now - at > JUST_MS) return null;
  const kept = r.prepare('SELECT account_id FROM cursors WHERE stream = ?').get([`card:${card.id}`]);
  const [, bot, slug] = /^aut:([^/]+)\/(.+)$/.exec(String(kept?.['account_id'] ?? '')) ?? [];
  return bot === undefined || slug === undefined ? null : { id: { bot, slug } };
}

function hasAll(text: string, words: readonly string[]): boolean {
  const all = new Set(tokensOf(text).map((t) => t.word));
  return words.every((w) => all.has(w));
}
/** `2027-01-22`, `T17:00`, or `T05:00?` for either half of the day. */
function isAt(at: number | null, named: string, zone: string): boolean {
  if (at === null) return false;
  const local = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).toPlainDateTime();
  if (!named.startsWith('T')) return local.toPlainDate().toString() === named;
  const time = Temporal.PlainTime.from(named.replace('?', ''));
  const minutes = (t: { hour: number; minute: number }): number => t.hour * 60 + t.minute;
  const away = Math.abs(minutes(local) - minutes(time));
  return away === 0 || (named.endsWith('?') && away === 720);
}
