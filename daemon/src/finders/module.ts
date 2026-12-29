import { registerSystemJob } from '../engine/module.ts';
import type { DaemonModule } from '../host.ts';
import { wireDay } from '../reminders/device.ts';
import { registerFacts } from '../policy/index.ts';
import { registerBriefSection } from '../scheduler/brief.ts';
import { type Tx, openOf } from '../store/index.ts';
import { callParts } from '../tasks/teach/call-parts.ts';
import { ahead } from './ahead.ts';
import { ownerZone } from '../engine/zone.ts';
import { Finds } from './book.ts';
import { judgeBy } from './judge.ts';
import { asSection, morningLines, putEveningCard, putWeekCard, weekLines } from './look-back.ts';
import { CalendarLook } from './look-calendar.ts';
import { MailLook } from './look-mail.ts';
import { isNoticing } from './noticing.ts';
import { noticeRepeats } from './repeats.ts';
import { mountFinds } from './routes.ts';
import { registerFindParts } from './today-rows.ts';
import { findsTool } from './tool.ts';

/**
 * What the bot notices by itself (L91b): in the mail and in the calendars, with one card or one row for each thing. Code finds
 * it, a model says of a mail whether it is there, and code writes what the owner reads.
 * Whether any of it makes a sound is decided in `attention/`. Nothing here sends, pays or deletes.
 */
export function findersModule(): DaemonModule {
  return {
    name: 'finders',
    core: false,
    requires: ['toolRegistry'],
    wants: ['mail', 'calendar', 'reminders', 'replyDrafts', 'drafts', 'brief'],
    wire(h) {
      const finds = new Finds(h);
      wireDay(h, finds);
      const isOn = (): boolean => isNoticing(h.store);
      const parts = {
        ...{ clock: h.clock, store: () => h.store, log: () => h.log, finds, isOn },
        mail: () => h.optional('mail')?.connector ?? null,
      };
      const mail = new MailLook({ ...parts, judge: judgeBy(h, callParts(h, 'background'), finds) });
      const calendar = new CalendarLook({
        ...parts,
        reminders: () => h.optional('reminders'),
        calendar: () => h.optional('calendar')?.connector ?? null,
      });
      const sweep = (): void => h.store.tx((t) => finds.sweep(t));
      /** What was asked of the calendar is done right behind the transaction that asked. */
      const settle = (t: Tx): void => void openOf(t).afterCommit.push(() => void calendar.holds());

      registerSystemJob('finders.repeats', 'daily@06:00', () =>
        Promise.try(() => {
          const reminders = h.optional('reminders');
          if (isOn() && reminders !== null)
            h.store.tx((t) => noticeRepeats(t, finds, reminders, h.clock.now()));
        }),
      );
      registerSystemJob('finders.mail', 'every@15m', async () => {
        if (isOn()) await mail.run();
        sweep();
      });
      registerSystemJob('finders.calendar', 'every@30m', async () => {
        if (isOn()) {
          h.store.tx((t) => ahead(t, finds, h.clock.now(), ownerZone(t)));
          await calendar.run();
        }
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
  };
}
