import { registerHeldNote } from '../attention/held.ts';
import { registerSystemJob } from '../engine/module.ts';
import type { DaemonModule } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts } from '../policy/index.ts';
import { registerBriefSection } from '../scheduler/brief.ts';
import { type Tx, openOf } from '../store/index.ts';
import { callParts } from '../tasks/teach/call-parts.ts';
import { Finds } from './book.ts';
import { asSection, morningLines, putEveningCard, putWeekCard, weekLines } from './look-back.ts';
import { CalendarLook } from './look-calendar.ts';
import { MailLook } from './look-mail.ts';
import { Readings, notRead } from './readings.ts';
import { mountFinds } from './routes.ts';
import { registerFindParts } from './today-rows.ts';
import { findsTool } from './tool.ts';

/**
 * What the bot notices by itself (L91b): in the mail and in the calendars, by code, with one card or one row for each thing.
 * Whether any of it makes a sound is decided in `attention/`. Nothing here sends, pays or deletes.
 */
export function findersModule(): DaemonModule {
  const stopped = new AbortController();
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
      const readings = new Readings({
        ...{ clock: h.clock, store: () => h.store, log: () => h.log, newId: idMaker(h.clock) },
        ...{ call: callParts(h, 'background'), signal: stopped.signal },
      });
      registerHeldNote('finders.read', notRead);
      const mail = new MailLook({ ...parts, read: readings.read });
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
      // Both stand on the morning card, and the evening and a Sunday without one have a card by themselves.
      registerBriefSection('Noticed', (space, now, since) =>
        Promise.try(() => asSection(h.store.readTx((r) => morningLines(r, space, now, since)))),
      );
      registerBriefSection('The week ahead', (space, now) =>
        Promise.try(() => asSection(h.store.readTx((r) => weekLines(r, space, now)))),
      );
      registerSystemJob('finders.evening', 'daily@18:30', () =>
        Promise.try(() => h.store.tx((t) => putEveningCard(t, finds, h.clock.now()))),
      );
      registerSystemJob('finders.week', 'weekly@sun@10:30', () =>
        Promise.try(() => h.store.tx((t) => putWeekCard(t, finds, h.clock.now()))),
      );
      registerFindParts(finds.able);
      mountFinds({ clock: h.clock, finds, settle });
      h.extend('toolRegistry', (r) => r.register(findsTool({ store: () => h.store, finds, settle })));
      registerFacts('finds', '*', []);
    },
    stop: () => Promise.try(() => stopped.abort()),
  };
}
