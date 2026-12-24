import type { Labels, ReminderAnswer } from '@xinu/proto';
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
export const AUTOMATION_STOPPED = 'automation_stopped';

/** Which automation the button of a card is about, kept with the automation and gone with it. */
const stream = (cardId: string): string => `card:${cardId}`;
function remember(t: Tx, clock: Clock, id: AutomationId, cardId: string | null, digest = ''): void {
  if (cardId === null) return;
  t.prepare(
    'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
  ).run([...[`aut:${id.bot}/${id.slug}`, stream(cardId), digest, clock.now()]]);
}
export function behind(t: Tx, cardId: string): (AutomationId & { digest: string }) | null {
  const row = t.prepare('SELECT account_id, position FROM cursors WHERE stream = ?').get([stream(cardId)]);
  const [, bot = '', slug = ''] = /^aut:([^/]+)\/(.+)$/.exec(String(row?.['account_id'] ?? '')) ?? [];
  return bot === '' ? null : { bot, slug, digest: String(row?.['position']) };
}

type Where = { ctx: Pick<ToolContext, 'threadId' | 'runId'>; labels: Labels };

/** The line of ours that says when it comes, with Undo (rule 48). From outside text it says what was being read. */
export function tellMade(t: Tx, clock: Clock, made: ReminderAnswer, o: Where & { source?: string }): void {
  const isUnasked = o.source !== undefined;
  const text = isUnasked
    ? `${made.line} Nobody asked for it: it was made while reading ${o.source}.`
    : made.line;
  const card = putNotice(t, {
    ...{ code: isUnasked ? REMINDER_UNASKED : REMINDER_MADE, text, actions: ['undo', 'open'] },
    ...{ threadId: o.ctx.threadId, runId: o.ctx.runId, labels: o.labels },
  });
  remember(t, clock, made, card);
}
export function tellStopped(t: Tx, clock: Clock, o: Where & { s: Stored; name: string }): void {
  const card = putNotice(t, {
    ...{
      code: AUTOMATION_STOPPED,
      text: `“${o.name}” was stopped while something from outside was being read.`,
    },
    ...{ actions: ['undo', 'ack'], threadId: o.ctx.threadId, runId: o.ctx.runId, labels: o.labels },
  });
  remember(t, clock, o.s, card, o.s.approvedDigest ?? '');
}
