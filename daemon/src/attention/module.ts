import { onNoticeAction } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { PART_CHANGED, ReminderTalk } from '../reminders/talk.ts';
import { REMINDER_CHANGED } from '../reminders/which.ts';
import { registerTurnHandler } from '../runtime/turn-handlers.ts';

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
      registerTurnHandler('reminders', 20, talk.answer);
      onNoticeAction(REMINDER_CHANGED, talk.onUndo, { alsoSettled: true });
      onNoticeAction(PART_CHANGED, talk.onPartUndo, { alsoSettled: true });
    },
  };
}
