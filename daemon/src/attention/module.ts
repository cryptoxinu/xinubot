import type { Reader } from '../engine/rows.ts';
import { onQuestion } from '../gateway/asked.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import type { DaemonModule } from '../host.ts';
import { registerKnownLines } from '../memory/known-lines.ts';
import { PART_CHANGED, ReminderActs, WHICH_ONE } from '../reminders/acts.ts';
import { knownParts, mountDayParts } from '../reminders/known.ts';
import { reminderRows } from '../reminders/rows.ts';
import { ReminderTalk } from '../reminders/talk.ts';
import { REMINDER_CHANGED } from '../reminders/which.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import { knownWords } from './known.ts';
import { ownersWord } from './less.ts';
import { Decisions } from './log.ts';
import { mountAttention } from './routes.ts';
import { AttentionTalk, LESS } from './talk.ts';

/** What reaches the owner without being asked for, and what they say about their reminders (L91a). */
export function attentionModule(): DaemonModule {
  return {
    name: 'attention',
    core: false,
    requires: ['reminders', 'homeRepo', 'brief'],
    wire(h) {
      const parts = {
        clock: h.clock,
        store: () => h.store,
        home: () => h.port('homeRepo'),
        reminders: () => h.port('reminders'),
      };
      const acts = new ReminderActs(parts);
      const talk = new ReminderTalk(parts, acts);
      h.provide('reminderWords', acts);
      // Nothing keeps one from coming here. One that comes as code had read its hour ends the row of corrections (rule 64).
      h.provide('reminderChecks', { before: acts.beforeOne });
      onQuestion(WHICH_ONE, acts.onWhich);
      // Behind the tasks that are taught (5) and the model of a talk (10), before capture (30) and the house (40).
      const attention = new AttentionTalk(h.clock);
      registerTurnHandler('reminders', 20, (m, ctx) => {
        // Whoever has a device that the owner has not called theirs yet talks to the model, with all that holds there.
        if (!ctx.read((r) => isFromOwners(r, m.id))) return 'pass';
        const first = attention.answer(m, ctx);
        return first === 'pass' ? talk.answer(m, ctx) : first;
      });
      onNoticeAction(REMINDER_CHANGED, acts.onUndo, { alsoSettled: true });
      onNoticeAction(PART_CHANGED, acts.onPartUndo, { alsoSettled: true });
      onNoticeAction(LESS, attention.onUndo, { alsoSettled: true });

      const read = <T>(fn: (r: Reader) => T): T => h.store.readTx(fn);
      const decisions = new Decisions({ store: () => h.store, log: () => h.log });
      h.extend('attention', (at) => at.lower(ownersWord({ read, decisions })));
      registerKnownLines('attention', knownWords);
      registerKnownLines('dayparts', () => knownParts(h.store));
      h.provide('reminderRows', reminderRows);
      mountDayParts({ clock: h.clock, store: () => h.store });
      mountAttention({
        ...{ clock: h.clock, talk: attention },
        brief: () => h.port('brief'),
        reminders: () => h.port('reminders'),
        log: () => h.log,
      });
    },
  };
}

const isFromOwners = (r: Reader, messageId: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM devices WHERE ${IN_HAND} AND id = (SELECT device_id FROM messages WHERE id = ?)`,
    )
    .get([messageId]) !== undefined;
