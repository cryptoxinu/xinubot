import { onNoticeAction } from '../../gateway/mount.ts';
import type { NoticeAct } from '../../gateway/ports.ts';
import type { Host } from '../../host.ts';
import { registerFacts } from '../../policy/index.ts';
import { XinuError } from '../../errors.ts';
import { NONE } from '../labels.ts';
import { SCHEDULE, type ScheduleParts, scheduleTool } from './index.ts';
import { AUTOMATION_STOPPED, REMINDER_MADE, REMINDER_UNASKED, behind } from './notices.ts';

/** In `wire` of the scheduler: the tool, and what the buttons of its notices do. */
export function wireSchedule(h: Host, p: ScheduleParts): void {
  h.extend('toolRegistry', (r) => r.register(scheduleTool(p)));
  registerFacts(SCHEDULE, '*', []);

  const undo: NoticeAct = (t, card, action, c) => {
    if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
    const id = behind(t, card.id);
    if (id === null) throw new XinuError('conflict', 'this is too old to be taken back');
    const code = card.kind === 'notice' ? card.body.code : '';
    if (code !== AUTOMATION_STOPPED) p.reminders.remove(t, id, c.deviceId);
    else if (id.slug.startsWith('r-'))
      p.reminders.undo(t, id, {
        ...{ bot: id.bot, by: 'owner', labels: NONE, given: [], deviceId: c.deviceId },
      });
    else {
      p.versions.enableAgain(t, id, id.digest);
      p.pulse();
    }
  };
  for (const code of [REMINDER_MADE, REMINDER_UNASKED, AUTOMATION_STOPPED])
    onNoticeAction(code, undo, { alsoSettled: true });
}
