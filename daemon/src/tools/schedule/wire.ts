import { NOT_SENT } from '../../engine/again.ts';
import { RAN_OUT } from '../../engine/expiry.ts';
import { putNotice } from '../../engine/health.ts';
import { beganAll } from '../../engine/links.ts';
import { type Reader, readRun, shownAt } from '../../engine/rows.ts';
import { onQuestion } from '../../gateway/asked.ts';
import { onNoticeAction } from '../../gateway/mount.ts';
import type { NoticeAct, QuestionAct } from '../../gateway/ports.ts';
import type { Host } from '../../host.ts';
import type { Tx } from '../../store/index.ts';
import { registerFacts } from '../../policy/index.ts';
import { XinuError } from '../../errors.ts';
import { fire } from '../../scheduler/occurrences.ts';
import type { Reminder } from '../../scheduler/reminders.ts';
import { type Stored, findAutomation, readStored } from '../../scheduler/rows.ts';
import { tappedOf } from '../../scheduler/tag.ts';
import type { Asked } from '../../scheduler/versions.ts';
import { whyNotNow } from '../../scheduler/view.ts';
import { NONE } from '../labels.ts';
import { type FormKept, REMINDER_FORM, SCHEDULE, type ScheduleParts, YES, scheduleTool } from './index.ts';
import {
  ALARM_KIND,
  AUTOMATION_CHANGED_SINCE,
  AUTOMATION_MISSED,
  AUTOMATION_REPLACED,
  AUTOMATION_STARTED,
  AUTOMATION_STOPPED,
  REMINDER_MADE,
  REMINDER_UNASKED,
  type Replaced,
  behind,
  kindBehind,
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
function replacesForm(r: Reader, cardId: string, q: FormKept, x: Reminder): boolean {
  if (x.text !== textOf(q.a)) return false;
  const notice = r
    .prepare(
      `SELECT c.rowid > mine.rowid AS newer, c.run_id FROM cards mine
       JOIN cursors k ON k.account_id = ? AND k.stream GLOB 'card:*' JOIN cards c ON c.id = substr(k.stream, 6)
       WHERE mine.id = ? AND c.kind = 'notice' AND c.body ->> 'code' = ?
       ORDER BY c.rowid DESC LIMIT 1`,
    )
    .get([`aut:${q.asked.bot}/${x.slug}`, cardId, REMINDER_MADE]);
  const sameTime = q.a.trigger.kind === 'once' && q.a.trigger.at === x.nextAt;
  if (notice?.['newer'] === 1) return notice['run_id'] !== q.runId || sameTime;

  // An app creation has no notice. An edit keeps the old notice, but can move the reminder
  // onto the very time being confirmed. Holds announce the same version again.
  const id = { bot: q.asked.bot, slug: x.slug };
  const version = sameTime && x.every === undefined ? readStored(r, id).approvedVersion : null;
  if (notice !== undefined && (version === null || version <= 1)) return false;
  return (
    r
      .prepare(
        `SELECT min(e.seq) > nullif(${shownAt('?1', '?2')}, 0) AS newer FROM events e
         WHERE e.type = 'automation.changed' AND e.payload ->> '$.bot' = ?3 AND e.payload ->> '$.slug' = ?4
           AND (?5 IS NULL OR e.payload ->> '$.approvedVersion' = ?5)`,
      )
      .get([q.threadId, cardId, q.asked.bot, x.slug, version])?.['newer'] === 1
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
  onNoticeAction(
    ALARM_KIND,
    (t, card, action) => {
      if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
      const kept = kindBehind(t, card.id);
      if (kept === null) throw new XinuError('conflict', 'this is too old to be taken back');
      p.alarms.kind(t, kept.kind, !kept.on, { runId: kept.runId });
      p.pulse();
    },
    { alsoSettled: true },
  );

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
    const said = { ctx, labels: asked.labels, text: a.job?.params['text'] };
    tellMade(t, p.clock, p.reminders.put(t, a, from, { by: 'free' }), said);
    p.pulse();
  };
  onQuestion(REMINDER_FORM, {
    act: formAnswered,
    inTalk: true,
    over: (r, { cardId, kept, answer }) => {
      if (answer !== undefined && answer !== YES) return null;
      const q = kept as unknown as FormKept;
      const { a, asked } = q;
      if (a.trigger.kind === 'once' && a.trigger.at <= p.clock.now())
        return 'That time is over by now, so nothing was set. Say when it should come.';
      const id = { bot: asked.bot, slug: a.slug };
      const isSetAnew = (): boolean =>
        p.reminders.list(r, asked.bot, [a.delivery.space]).some((x) => replacesForm(r, cardId, q, x));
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
  // The work that a yes came too late for, once more: a routine at a time of its own, an order as it was given.
  onNoticeAction(RAN_OUT, (t, card, action) => {
    if (action !== 'run_now') throw new XinuError('unsupported', 'this notice has no such button');
    const began = beganAll(t, readRun(t, card.runId ?? ''));
    if (began.automation === undefined) {
      const next = h.port('signals').goOn(t, began.id);
      if ('runId' in next) return 'final';
      throw new XinuError('conflict', NOT_SENT[next.not].trim(), { reason: next.not });
    }
    const s = findAutomation(t, { bot: began.bot, slug: began.automation });
    if (s === null) throw new XinuError('conflict', 'it is not there any more');
    return runNow(t, s, card.id);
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
