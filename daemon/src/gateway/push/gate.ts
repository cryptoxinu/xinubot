import type {
  Attention,
  AttentionChannel,
  AttentionItem,
  GateAnswer,
  Lowers,
  PushGate,
  PushLevel,
} from './types.ts';
import { XinuError } from '../../errors.ts';
import { WHO_WRITES } from '../asked.ts';

/** What cannot go on without the owner. A bot has no say in this, and no tool a parameter for it. */
const NEEDS_OWNER = new Set([
  ...['approval', 'question', 'secret_form', 'draft', 'challenge', 'sign_in', 'reminder', 'files'],
  ...['screen_help', 'hand_back', 'redact_review', 'file_handoff'],
]);
/** Of those: a run stands still until it is answered. An approval always speaks, and a draft has a rule of its own. */
export const HOLDS_UP: ReadonlySet<string> = new Set(['question', 'secret_form', 'files', 'screen_help']);
/** The notice for all the questions of one routine, once there is more than one (R-707). */
export const QUESTIONS_WAIT = 'automation_questions';
/** What the owner has to know at once: something here is not as they left it. */
const SAFETY = new Set([
  // The owner has typed it for somebody and thinks that it has gone.
  'answer_not_sent',
  'approval_flood',
  'audit_broken',
  'audit_changed',
  // A door that a rule was to lock, or a stove that it was to switch off, did not say that it is done.
  'house_not_safe',
  // Somebody tried to pass for the owner, or to get into one of their apps.
  'who_tried',
  // Something was asked while their app was closed, and waits for them.
  'while_closed',
  // A rule of the owner's has opened a door or a gate because they arrived.
  'house_opened',
  // A sensor that nobody could hear for a while finds smoke, gas or water.
  'house_danger',
  'outcome_unchecked',
  'outcome_unknown',
  // Somebody waits on the line for the owner, for some twenty seconds (R-697).
  'call_wants_you',
]);
/** Of the card of a call: nothing is dialled before the owner has done their part. */
export const CALL_WAITS = 'waits';
/** Worth one quiet notice: bots stand still, or money runs out. Every other notice waits in the inbox. */
const WORTH_KNOWING = new Set([
  // Of something the bot had said last that nobody knows it yet, and it was not done, or not all of it. Whoever has
  // stopped that work themself waits for nothing of it.
  'outcome_not_done',
  ...[
    'approval_lapsed',
    'approval_ran_out',
    'budget_reached',
    'credit_low',
    'disk_low',
    'overage_on',
    'quota_full',
  ],
  // Work of hours waits for the owner, and for nothing that is in a hurry.
  'long_work_waits',
  // An order of the owner's has no answer, and one tap sends it again.
  'connection_broke',
  // Every bot stands still after a way back, and only the owner can help.
  'update_rest_waits',
  // Days before anything stops, so that there is time to make room.
  'disk_filling',
  ...['sandbox_off', 'held_summary', 'away_report'],
  // Work that the owner has ordered did not start, stopped or stands still, and they may be far from the app (R-707).
  ...['automation_failed', 'automation_missed', 'automation_budget', 'automation_changed', 'automation_held'],
  ...['silence_limit', QUESTIONS_WAIT],
  // Somebody has set a PIN or changed how the apps open. It was the owner, or they have to know.
  'lock_changed',
  // A message that waited for the owner's answer does not go after all.
  'draft_not_sent',
  // Told once, for a release that repairs a fault in safety. Any other release is a line on its page (R-568).
  'update_safety',
  // Somebody has called, and the bot has answered (R-698). Or it can answer and call nobody any more.
  ...['call_answered', 'phone_line_closed'],
]);

/** The level that a thing asks for by its kind; null: it stays a card, or a row. */
export function levelOf(
  i: Pick<AttentionItem, 'kind' | 'class' | 'isStopped' | 'isWorthIt'>,
): PushLevel | null {
  // One notice speaks for all that was asked while the app was closed, and whoever asked hears nothing of its sheets.
  if (i.kind === 'approval' && i.class === 'while_closed') return null;
  if (NEEDS_OWNER.has(i.kind) || i.kind === 'device') return 'time_sensitive';
  if (i.kind === 'answer' || i.kind === 'result') return 'active';
  // What a bot noticed by itself: only what is worth it asks to be heard, and nothing of it ever rings like an alarm.
  if (i.kind === 'find' || i.kind === 'digest') return i.isWorthIt === true ? 'active' : null;
  // A call goes on only once the owner has said where they are reached, or has signed. One that runs is followed elsewhere.
  if (i.kind === 'call') return i.class === CALL_WAITS ? 'time_sensitive' : null;
  if (i.kind !== 'notice') return null;
  // The suffix identifies one text setup or renewal so expiry updates the same card.
  if (/^text_(?:setup|renew)_[0-9a-f]{64}$/.test(i.class ?? '')) return 'active';
  if (SAFETY.has(i.class ?? '')) return 'time_sensitive';
  if (i.class === 'outcome_not_done' && i.isStopped === true) return null;
  return WORTH_KNOWING.has(i.class ?? '') ? 'active' : null;
}

export const CHANNEL: Readonly<Record<PushLevel, AttentionChannel>> = {
  ...{ time_sensitive: 'urgent', active: 'notify', passive: 'row' },
};

/** What the owner waits for, or has to know at once: no quiet hour, no cap and no automation holds it back (rule 26). */
const ALWAYS = new Set(['approval', 'challenge', 'sign_in', 'device']);
/** Somebody waits to hear from the owner whether a person writes to them, and no bot answers it (R-547, point 6). */
const isWhoWrites = (i: AttentionItem): boolean => i.kind === 'question' && i.class === WHO_WRITES;
/** News of work that is over. Nobody waits for it, whoever began that work, so nothing lets it speak at night. */
const NEVER_EXEMPT = new Set(['outcome_not_done']);
export const canBeExempt = (i: Pick<AttentionItem, 'class'>): boolean => !NEVER_EXEMPT.has(i.class ?? '');
/** By what it is alone. The bell of a safety notice rings at any hour. */
export const isExempt = (i: AttentionItem, wanted: PushLevel): boolean =>
  canBeExempt(i) &&
  (i.asked || ALWAYS.has(i.kind) || isWhoWrites(i) || (i.kind === 'notice' && wanted === 'time_sensitive'));
/** While nothing knows the hours and the limits of the owner, only that goes out (R-665). */
const HOLDS: PushGate = (item, level) => (isExempt(item, level) ? { as: 'send', level } : { as: 'hold' });

/** The function of R-437 in its first form: by kind, then whatever the gate of the owner says (`attention/rules.ts`). */
export class Gate implements Attention {
  #gate: PushGate | null = null;
  #lowers: Lowers | null = null;
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  install(gate: PushGate): void {
    if (this.#gate !== null) throw new XinuError('conflict', 'something decides already what is sent');
    this.#gate = gate;
  }

  lower(by: Lowers): void {
    if (this.#lowers !== null) throw new XinuError('conflict', 'something lowers already what is sent');
    this.#lowers = by;
  }

  /** As the sender asks it. */
  ask(item: AttentionItem): GateAnswer {
    const wanted = levelOf(item);
    const now = this.#now();
    if (wanted === null || this.#lowers?.(item, CHANNEL[wanted], now) === true) return { as: 'card' };
    return (this.#gate ?? HOLDS)(item, wanted, now);
  }

  offer(item: AttentionItem): { channel: AttentionChannel; at?: number } {
    const a = this.ask(item);
    if (a.as === 'card') return { channel: 'card' };
    if (a.as === 'hold') return { channel: 'notify', ...(a.until === undefined ? {} : { at: a.until }) };
    return { channel: CHANNEL[a.level] };
  }
}
