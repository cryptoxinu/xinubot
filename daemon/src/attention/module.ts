import type { Reader } from '../engine/rows.ts';
import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { PART_CHANGED, ReminderTalk } from '../reminders/talk.ts';
import { REMINDER_CHANGED } from '../reminders/which.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';
import { ownersWord } from './less.ts';
import { Decisions } from './log.ts';
import { mountAttention } from './routes.ts';
import { AttentionTalk, LESS } from './talk.ts';

/** What reaches the owner without being asked for, and what they say about their reminders (L91a). */
export function attentionModule(): DaemonModule {
  return {
    name: 'attention',
    core: false,
    requires: ['reminders', 'homeRepo'],
    wire(h) {
      const talk = new ReminderTalk({
        clock: h.clock,
        store: () => h.store,
        home: () => h.port('homeRepo'),
        reminders: () => h.port('reminders'),
      });
      // Behind the tasks that are taught (5) and the model of a talk (10), before capture (30) and the house (40).
      const attention = new AttentionTalk(h.clock);
      registerTurnHandler('reminders', 20, (m, ctx) => {
        const first = attention.answer(m, ctx);
        return first === 'pass' ? talk.answer(m, ctx) : first;
      });
      onNoticeAction(REMINDER_CHANGED, talk.onUndo, { alsoSettled: true });
      onNoticeAction(PART_CHANGED, talk.onPartUndo, { alsoSettled: true });
      onNoticeAction(LESS, attention.onUndo, { alsoSettled: true });

      const read = <T>(fn: (r: Reader) => T): T => h.store.readTx(fn);
      const decisions = new Decisions({ store: () => h.store, log: () => h.log });
      h.extend('attention', (at) => at.lower(ownersWord({ read, decisions })));
      mountAttention(h.clock, attention);
    },
  };
}
