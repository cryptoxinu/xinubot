import type { CardRecord, Labels } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import { findRow } from '../../connections/rows.ts';
import { bindingIn, reasonIn } from '../../connectors/shared/account-work.ts';
import {
  type CalendarConnector,
  type EventChanges,
  type EventDraft,
} from '../../connectors/calendar/index.ts';
import { Unreadable, isNowhere } from '../../connectors/calendar/became.ts';
import { changedNothing } from '../../connectors/shared/api-writer.ts';
import { calendarUndoId, putNotice } from '../../engine/health.ts';
import { readAction } from '../../engine/rows.ts';
import type { Action } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { type Store, type Tx, openOf } from '../../store/index.ts';
import type { Aim } from './change.ts';
import { doneText } from './card.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

/** The notice of a change that was made, with Undo. */
export const CALENDAR_CHANGED = 'calendar_changed';
/** What came of a press on it. */
export const CALENDAR_PUT_BACK = 'calendar_put_back';

/** What it takes to put one change back. It is kept beside its notice, and goes with the account. */
interface Kept {
  /** The action that did it: it is offered once, however often that is looked up. */
  action: string;
  act: 'create' | 'update' | 'delete';
  account: string;
  binding: number;
  calendarId: string;
  eventId: string;
  ref?: string;
  /** Of what the change has left. Whatever was written since is not ours to take back. */
  version: string | null;
  before: EventChanges | null;
  after: EventChanges | null;
  title: string;
  asked?: true;
}
type Ended = 'back' | 'changed' | 'gone' | 'unknown';

const stream = (cardId: string): string => `card:${cardId}`;
const TRIES = 5;
/** So long what an event held before stays here. Whoever wants it back presses sooner. */
const KEPT_MS = 7 * 24 * 60 * 60_000;
const AGAIN_MS = 20_000;

/** A creation notice can survive a crash before its receipt. Correct it without cancelling an Undo already pressed. */
export function retireCreationUndo(t: Tx, action: Action): void {
  const card = calendarUndoId(t, action);
  if (card === null || action.account === undefined) return;
  t.updateCard(card, {
    actionId: action.id,
    body: {
      code: 'outcome_done',
      text: 'The event was added to your calendar and has been deleted since.',
      actions: ['open', 'ack'],
    },
  });
  t.prepare(
    `DELETE FROM cursors WHERE account_id = ? AND stream = ? AND json_valid(position)
       AND position ->> '$.action' = ? AND position ->> '$.binding' = ? AND position ->> '$.asked' IS NULL`,
  ).run([action.account, stream(card), action.id, action.binding]);
}

/**
 * What the change has left, by the version that is its own. `eventId`: of the service, and not as a bot names it. Where nobody
 * can say which version that is, there is no Undo: it could be laid over what somebody else has written since.
 */
export interface Made {
  eventId: string;
  version: string;
}

export interface UndoParts {
  clock: Clock;
  store: () => Store;
  calendar: CalendarConnector;
  log: () => Logger;
}

/** Puts back what a bot changed in the owner's own calendar, when the owner presses Undo, and across a restart too. */
export class CalendarUndo {
  readonly #p: UndoParts;
  readonly #tries = new Map<string, number>();
  #work: Promise<void> = Promise.resolve();
  #again: { cancel(): void } | null = null;
  #stopped = false;

  constructor(p: UndoParts) {
    this.#p = p;
  }

  /** The card can commit before the receipt. Its action also identifies it when the change is looked up. */
  offer(
    t: Tx,
    aim: Aim,
    { eventId, version }: Made,
    o: { action: string; binding: number; threadId?: string; runId: string; labels: Labels; isLate?: true },
  ): boolean {
    if (!aim.canUndo || aim.act === 'respond') return false;
    // Without the version of what was there, or of what stands there now, nobody could say whose work is taken back.
    if ((aim.act === 'delete' ? aim.version : version) === '') return false;
    const previous = calendarUndoId(t, readAction(t, o.action));
    if (previous !== null) {
      const cursor = t
        .prepare('SELECT 1 FROM cursors WHERE account_id = ? AND stream = ?')
        .get([aim.account, stream(previous)]);
      if (cursor !== undefined) return true;
      // A late receipt does not start another week or bring back the contents of an expired Undo.
      expireNotice(t, previous, o.action, aim.account, o.binding);
      return false;
    }
    const text = t.clean(doneText(aim, this.#p.calendar.zone()), o.threadId ?? null);
    const card = putNotice(t, {
      ...{ code: CALENDAR_CHANGED, text, actionId: o.action },
      ...{ actions: ['undo', 'ack'], runId: o.runId, labels: o.labels },
      ...(o.threadId === undefined ? {} : { threadId: o.threadId }),
    });
    if (card === null) return false;
    const kept: Kept = {
      ...{ action: o.action, act: aim.act, account: aim.account, binding: o.binding },
      ...{ calendarId: aim.calendarId, eventId, ...(aim.ref === undefined ? {} : { ref: aim.ref }) },
      ...{ version, before: aim.before, after: aim.after, title: aim.title },
    };
    this.#keep(t, card, kept);
    return true;
  }
  #keep(t: Tx, card: string, kept: Kept): void {
    t.prepare(
      'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
    ).run([kept.account, stream(card), JSON.stringify(kept), this.#p.clock.now()]);
  }

  /** The press. The service is asked once this is kept. */
  press(t: Tx, card: CardRecord): 'final' {
    const row = t.prepare('SELECT position FROM cursors WHERE stream = ?').get([stream(card.id)]);
    if (row === undefined) throw new XinuError('not_found', 'this cannot be taken back any more');
    const kept = JSON.parse(String(row['position'])) as Kept;
    if (kept.asked === true) throw new XinuError('conflict', 'it is being taken back already');
    const a = findRow(t, kept.account);
    if (a === null || bindingIn(t, a) !== kept.binding)
      throw new XinuError('conflict', 'this calendar is that of another account since');
    this.#keep(t, card.id, { ...kept, asked: true });
    openOf(t).afterCommit.push(() => void this.resume());
    return 'final';
  }

  /** Lets go of what nobody has asked back for a week. What is being put back now is not touched. */
  sweep(): void {
    this.#p.store().tx((t) => {
      const expired = t
        .prepare(
          `DELETE FROM cursors WHERE stream GLOB 'card:crd_*' AND account_id GLOB 'acc_*' AND created_at < ?
             AND json_valid(position) AND position ->> '$.act' IS NOT NULL AND position ->> '$.asked' IS NULL
           RETURNING stream, account_id, position ->> '$.action' AS action, position ->> '$.binding' AS binding`,
        )
        .all([this.#p.clock.now() - KEPT_MS]);
      for (const row of expired) {
        if (typeof row['action'] !== 'string' || typeof row['binding'] !== 'number') continue;
        expireNotice(
          t,
          String(row['stream']).slice(5),
          row['action'],
          String(row['account_id']),
          row['binding'],
        );
      }
    });
  }

  /** Goes on with every press that nobody has answered yet. It never throws. */
  resume(): Promise<void> {
    this.#work = this.#work
      .then(() => this.#goOn())
      .catch((e: unknown) => this.#p.log().error('calendar.undo', e, {}));
    return this.#work;
  }
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#again?.cancel();
    await this.#work;
  }

  async #goOn(): Promise<void> {
    const rows = this.#p.store().readTx((r) =>
      r
        .prepare(
          "SELECT stream, position FROM cursors WHERE stream LIKE 'card:%' AND position LIKE '%\"asked\":true%'",
        )
        .all([])
        .map((x) => ({
          card: String(x['stream']).slice(5),
          kept: JSON.parse(String(x['position'])) as Kept,
        })),
    );
    for (const { card, kept } of rows) {
      if (this.#stopped) return;
      const ended = await this.#one(card, kept);
      if (ended !== null) this.#p.store().tx((t) => this.#tell(t, card, kept, ended));
    }
  }
  /** Null: it is tried again soon, or when this starts the next time. */
  async #one(card: string, kept: Kept): Promise<Ended | null> {
    const a = this.#p.store().readTx((r) => {
      const row = findRow(r, kept.account);
      return row === null || bindingIn(r, row) !== kept.binding ? null : row;
    });
    if (a === null || a.state === 'removing') return 'gone';
    try {
      const ended = await this.#putBack(a, card, kept);
      this.#tries.delete(card);
      return ended;
    } catch (e) {
      if (this.#stopped) return null;
      if (e instanceof XinuError && e.code === 'conflict') return 'changed';
      this.#p.log().error('calendar.undo', e, { card });
      const n = (this.#tries.get(card) ?? 0) + 1;
      this.#tries.set(card, n);
      // A "no" of the service stays one. What it did not answer is looked at again before anything is written.
      if (n >= TRIES || (changedNothing(e) && reasonIn(e) === null)) return 'unknown';
      this.#again?.cancel();
      this.#again = this.#p.clock.setTimer(AGAIN_MS * n, () => void this.resume());
      return null;
    }
  }

  /** Looks first, so that a second try after a crash does nothing twice. */
  async #putBack(a: Account, card: string, k: Kept): Promise<Ended> {
    const { calendar } = this.#p;
    // It was offered because nobody else saw the calendar, and says so to nobody else now.
    const under = { binding: k.binding, seen: { audience: 'own' as const, readers: [] } };
    const at = { id: k.eventId, ...(k.ref === undefined ? {} : { ref: k.ref }) };
    const found = await calendar.now(a, k.calendarId, at, under);
    // It is looked at again before anything is written over what nobody can read.
    if (found.is === 'unreadable') throw new Unreadable();
    if (found.is !== 'there' && !isNowhere(found)) return 'unknown';
    const now = found.is === 'there' ? found.event : null;
    if (k.act === 'delete') {
      const before = k.before as EventDraft;
      // The service may still show it, or somebody has brought it back in another form or place.
      if (now !== null) return calendar.isAs(now, before) ? 'back' : 'changed';
      const more = { ...under, key: `undo-${card}`, left: k.version ?? '' };
      await calendar.restore(a, k.calendarId, k.eventId, before, more);
      return 'back';
    }
    if (k.act === 'create') {
      if (found.is !== 'there') return 'back';
      if (now?.version !== k.version || found.isMoved) return 'changed';
      const at = { id: k.eventId, version: now.version };
      return (await calendar.remove(a, k.calendarId, at, under)).isSeen ? 'back' : 'unknown';
    }
    if (now === null || (found.is === 'there' && found.isMoved)) return 'changed';
    const before = k.before ?? {};
    if (now.version !== k.version) return calendar.isAs(now, before) ? 'back' : 'changed';
    const atNow = { id: k.eventId, version: now.version };
    return (await calendar.update(a, k.calendarId, atNow, before, under)).isSeen ? 'back' : 'unknown';
  }

  #tell(t: Tx, cardId: string, k: Kept, ended: Ended): void {
    t.prepare('DELETE FROM cursors WHERE stream = ?').run([stream(cardId)]);
    const card = t.prepare('SELECT thread_id, run_id, labels FROM cards WHERE id = ?').get([cardId]);
    if (card === undefined) return;
    const threadId = String(card['thread_id']);
    const name = k.title === '' ? 'The event' : `“${insideQuotes(k.title)}”`;
    const text = {
      back: `${name} is as it was before.`,
      changed: `${name} was changed since, so nothing was put back.`,
      gone: `${name} was not put back: its calendar is not connected any more.`,
      unknown: `I can’t confirm whether Undo worked for ${k.title === '' ? 'the event' : name}. Check your calendar.`,
    }[ended];
    putNotice(t, {
      ...{ code: CALENDAR_PUT_BACK, text: t.clean(text, threadId), threadId },
      ...(card['run_id'] === null ? {} : { runId: String(card['run_id']) }),
      labels: JSON.parse(String(card['labels'])) as Labels,
    });
  }
}

/** Until the receipt arrives, keep the original notice identifiable even if only its cursor named the action. */
function expireNotice(t: Tx, card: string, action: string, account: string, binding: number): void {
  const row = t
    .prepare(
      `SELECT c.body ->> '$.text' AS text FROM cards c JOIN actions a ON a.run_id = c.run_id
       WHERE c.id = ? AND c.kind = 'notice' AND c.body ->> '$.code' = 'calendar_changed'
         AND a.id = ? AND a.account = ? AND a.binding = ? AND a.tool = 'calendar'
         AND a.state IN ('dispatched', 'unconfirmed')
         AND (c.action_id IS NULL OR c.action_id = a.id)
         AND EXISTS (SELECT 1 FROM json_each(c.body, '$.actions') WHERE value = 'undo')`,
    )
    .get([card, action, account, binding]);
  if (row === undefined) return;
  t.updateCard(card, {
    actionId: action,
    body: { code: CALENDAR_CHANGED, text: String(row['text']), actions: ['ack'] },
  });
}
