import { putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { onQuestion } from '../../gateway/asked.ts';
import { onNoticeAction } from '../../gateway/mount.ts';
import type { NoticeAct, QuestionAct } from '../../gateway/ports.ts';
import type { Host } from '../../host.ts';
import type { Tx } from '../../store/index.ts';
import { registerFacts } from '../../policy/index.ts';
import { XinuError } from '../../errors.ts';
import { fire } from '../../scheduler/occurrences.ts';
import { type Stored, findAutomation, readStored } from '../../scheduler/rows.ts';
import { tappedOf } from '../../scheduler/tag.ts';
import type { Asked } from '../../scheduler/versions.ts';
import { whyNotNow } from '../../scheduler/view.ts';
import { NONE } from '../labels.ts';
import { type FormKept, REMINDER_FORM, SCHEDULE, type ScheduleParts, YES, scheduleTool } from './index.ts';
import {
  AUTOMATION_CHANGED_SINCE,
  AUTOMATION_MISSED,
  AUTOMATION_REPLACED,
  AUTOMATION_STARTED,
  AUTOMATION_STOPPED,
  REMINDER_MADE,
  REMINDER_UNASKED,
  type Replaced,
  behind,
  tellMade,
} from './notices.ts';

const textOf = (a: FormKept['a']): string => {
  const text = a.job?.params['text'];
  return typeof text === 'string' ? text : a.name;
};
/** Another run has asked about the same words since. Two of one run are two reminders. */
function isAskedAnew(r: Reader, q: { cardId: string; a: FormKept['a'] }): boolean {
  return r
    .prepare(
      `SELECT x.position FROM cards mine JOIN cards c ON c.thread_id = mine.thread_id AND c.rowid > mine.rowid
         AND c.run_id IS NOT mine.run_id JOIN cursors x ON x.stream = 'card:' || c.id AND x.account_id = ?
       WHERE mine.id = ? AND c.state = 'open'`,
    )
    .all([`question:${REMINDER_FORM}`, q.cardId])
    .some((x) => textOf((JSON.parse(String(x['position'])) as FormKept).a) === textOf(q.a));
}

/** The line with Undo names both the run that asked and the reminder that was set. */
function madeTogether(r: Reader, runId: string, bot: string, slug: string): boolean {
  return (
    r
      .prepare(
        `SELECT 1 FROM cursors x JOIN cards c ON x.stream = 'card:' || c.id
         WHERE x.account_id = ? AND c.run_id = ? AND c.kind = 'notice' AND c.body ->> 'code' = ?`,
      )
      .get([`aut:${bot}/${slug}`, runId, REMINDER_MADE]) !== undefined
  );
}

/** In `wire` of the scheduler: the tool, and what the buttons of its notices do. */
export function wireSchedule(h: Host, p: ScheduleParts): void {
  h.extend('toolRegistry', (r) => r.register(scheduleTool(p)));
  registerFacts(SCHEDULE, '*', []);

  const undo: NoticeAct = (t, card, action, c) => {
    if (action === 'other') {
      const words = p.words();
      if (words === null)
        throw new XinuError('unsupported', 'nothing here does this now', { reason: 'not_ready' });
      words.other(t, card.id, c.deviceId);
      return 'final';
    }
    if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
    const id = behind(t, card.id);
    if (id === null) throw new XinuError('conflict', 'this is too old to be taken back');
    const code = card.kind === 'notice' ? card.body.code : '';
    if (code === AUTOMATION_STARTED) p.versions.disable(t, id);
    else if (code === AUTOMATION_REPLACED) {
      p.versions.putBack(t, id, { ...(JSON.parse(id.kept) as Replaced), deviceId: c.deviceId });
      p.pulse();
    } else if (code !== AUTOMATION_STOPPED) p.reminders.remove(t, id, c.deviceId);
    else if (id.slug.startsWith('r-'))
      p.reminders.undo(t, id, {
        ...{ bot: id.bot, by: 'owner', labels: NONE, given: [], deviceId: c.deviceId },
      });
    else {
      p.versions.enableAgain(t, id, id.kept);
      p.pulse();
    }
  };
  for (const code of [
    ...[REMINDER_MADE, REMINDER_UNASKED],
    ...[AUTOMATION_STOPPED, AUTOMATION_REPLACED, AUTOMATION_STARTED],
  ])
    onNoticeAction(code, undo, { alsoSettled: true });

  const formAnswered: QuestionAct = (t, _, { answer, kept }, c) => {
    const { a, asked, runId, threadId } = kept as unknown as FormKept;
    const ctx = { runId, threadId };
    if (answer !== YES) {
      const text = 'Nothing was set. Say when it should come.';
      putNotice(t, { code: 'reminder_not_set', text, ...ctx, labels: asked.labels });
      return;
    }
    // The tap is the owner's word for it.
    const from: Asked = { ...asked, provenance: 'user', deviceId: c.deviceId };
    tellMade(t, p.clock, p.reminders.put(t, a, from, { by: 'free' }), { ctx, labels: asked.labels });
    p.pulse();
  };
  onQuestion(REMINDER_FORM, {
    act: formAnswered,
    inTalk: true,
    over: (r, { cardId, askedAt, kept, answer }) => {
      if (answer !== undefined && answer !== YES) return null;
      const { a, asked, runId } = kept as unknown as FormKept;
      if (a.trigger.kind === 'once' && a.trigger.at <= p.clock.now())
        return 'That time is over by now, so nothing was set. Say when it should come.';
      const id = { bot: asked.bot, slug: a.slug };
      const isSetAnew = (): boolean =>
        p.reminders
          .list(r, asked.bot, [a.delivery.space])
          .some((x) => {
            if (x.text !== textOf(a)) return false;
            const made = findAutomation(r, { ...id, slug: x.slug });
            if (made === null || made.createdAt <= askedAt) return false;
            if (a.trigger.kind === 'once' && a.trigger.at === x.nextAt) return true;
            return !madeTogether(r, runId, asked.bot, x.slug);
          });
      return findAutomation(r, id) !== null || isSetAnew() || isAskedAnew(r, { cardId, a })
        ? 'You have said that anew since, so I set no second one.'
        : null;
    },
  });

  function runNow(t: Tx, s: Stored, cardId: string): 'final' {
    const why = whyNotNow(p, t, s);
    if (why !== null) throw new XinuError('conflict', `It cannot run now. ${why}`, { reason: 'not_now' });
    fire(p, t, s, { key: `n:${cardId}`, labels: s.labels });
    p.pulse();
    return 'final';
  }
  // The version that the owner allowed, at another time than they said: this tap is their word for that.
  onNoticeAction(AUTOMATION_MISSED, (t, card, action) => {
    if (action !== 'run_now') throw new XinuError('unsupported', 'this notice has no such button');
    const id = behind(t, card.id);
    if (id === null) throw new XinuError('conflict', 'it is not there any more');
    p.versions.enableAgain(t, id, id.kept);
    return runNow(t, readStored(t, id), card.id);
  });
  // Nothing is switched on by it: whoever turned it off since has said so.
  onNoticeAction(AUTOMATION_CHANGED_SINCE, (t, card, action) => {
    if (action !== 'run_now') throw new XinuError('unsupported', 'this notice has no such button');
    const id = behind(t, card.id);
    const s = id === null ? null : findAutomation(t, id);
    if (id === null || s === null) throw new XinuError('conflict', 'it is not there any more');
    if (tappedOf(s) !== id.kept)
      throw new XinuError('conflict', 'It has changed once more. Look at it and start it there.', {
        reason: 'changed',
      });
    return runNow(t, s, card.id);
  });
}
