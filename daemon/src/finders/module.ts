import { registerSystemJob } from '../engine/module.ts';
import type { DaemonModule } from '../host.ts';
import { registerFacts } from '../policy/index.ts';
import { type Tx, openOf } from '../store/index.ts';
import { Finds } from './book.ts';
import { CalendarLook } from './look-calendar.ts';
import { MailLook } from './look-mail.ts';
import { mountFinds } from './routes.ts';
import { registerFindParts } from './today-rows.ts';
import { findsTool } from './tool.ts';

/**
 * What the bot notices by itself (L91b): in the mail and in the calendars, by code, with one card or one row for each thing.
 * Whether any of it makes a sound is decided in `attention/`. Nothing here sends, pays or deletes.
 */
export function findersModule(): DaemonModule {
  return {
    name: 'finders',
    core: false,
    requires: ['toolRegistry'],
    wants: ['mail', 'calendar', 'reminders', 'replyDrafts', 'drafts'],
    wire(h) {
      const finds = new Finds(h);
      const parts = {
        ...{ clock: h.clock, store: () => h.store, log: () => h.log, finds },
        mail: () => h.optional('mail')?.connector ?? null,
      };
      const mail = new MailLook(parts);
      const calendar = new CalendarLook({
        ...parts,
        calendar: () => h.optional('calendar')?.connector ?? null,
      });
      const sweep = (): void => h.store.tx((t) => finds.sweep(t));
      /** What was asked of the calendar is done right behind the transaction that asked. */
      const settle = (t: Tx): void => void openOf(t).afterCommit.push(() => void calendar.holds());

      registerSystemJob('finders.mail', 'every@15m', async () => {
        await mail.run();
        sweep();
      });
      registerSystemJob('finders.calendar', 'every@30m', async () => {
        await calendar.run();
        sweep();
      });
      registerSystemJob('finders.tell', 'every@5m', () => Promise.try(sweep));
      registerFindParts(finds.able);
      mountFinds({ clock: h.clock, finds, settle });
      h.extend('toolRegistry', (r) => r.register(findsTool({ store: () => h.store, finds, settle })));
      registerFacts('finds', '*', []);
    },
  };
}
