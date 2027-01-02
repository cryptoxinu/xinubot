import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { CHANNEL, canBeExempt, isExempt } from '../gateway/push/gate.ts';
import type { AttentionChannel, AttentionItem, GateAnswer, PushGate } from '../gateway/push/types.ts';
import { isWaitingDraft } from '../gateway/asked.ts';
import { type Decision, Decisions } from './log.ts';
import { quietUntil } from './quiet.ts';

/** So many of a day may speak that nobody waits for (contracts, section 11). */
export const DAILY_CAP = 8;

/** What stands behind an item, when work that began by itself made it. */
export interface Behind {
  /** How loudly it may be told of at most. */
  notify: 'push' | 'inbox' | 'log' | 'brief';
  /** The owner chose the time of it, so nothing makes it wait. */
  isTheirs: boolean;
  /** Something that the owner has set up stands still until they answer it (R-707). */
  holdsUp?: boolean;
  /** Of that: an older question of the same work is open, and one notice speaks for all that came after it. */
  isFurther?: boolean;
}
/** What the scheduler knows of an item. */
export interface Work {
  behind(r: Reader, item: AttentionItem): Behind | null;
  /** Whether the morning card comes so soon that what was gathered waits for it. */
  isMorningNear(r: Reader): boolean;
}

/**
 * A draft that its work waits for is one of those that nothing holds back (rule 26). So is one that waits for the owner's word
 * on who writes: its run goes on, so nothing else would tell them that it has not gone.
 */
const isAwaitedDraft = (r: Reader, i: AttentionItem): boolean =>
  i.kind === 'draft' &&
  (isWaitingDraft(r, i.id) ||
    r
      .prepare(
        `SELECT 1 AS n FROM cards c JOIN runs r ON r.id = c.run_id
         WHERE c.id = ? AND r.state = 'needs_owner' AND r.needs = 'draft_review'`,
      )
      .get([i.id]) !== undefined);

/** Quiet hours, the daily cap and what an automation may do at most, over everything that would speak. */
export function ownerGate(o: {
  read: <T>(fn: (r: Reader) => T) => T;
  decisions: Decisions;
  work: Work;
}): PushGate {
  return (item, wanted, now) =>
    o.read((r) => {
      const asked = CHANNEL[wanted];
      const say = (channel: AttentionChannel, reason?: Decision['reason'], until?: number): void =>
        o.decisions.add({ item, asked, channel, at: now, reason: reason ?? null, until: until ?? null });
      const send: GateAnswer = { as: 'send', level: wanted };
      const before = o.decisions.last(r, item.id);
      const behind = o.work.behind(r, item);
      if (
        isExempt(item, wanted) ||
        (canBeExempt(item) && (behind?.isTheirs === true || isAwaitedDraft(r, item)))
      ) {
        if (before?.channel !== asked) say(asked, 'exempt');
        return send;
      }
      if (behind?.holdsUp === true) {
        if (before?.reason === 'gathered') return { as: 'card' };
        if (before === null && behind.isFurther === true) {
          say('card', 'gathered');
          return { as: 'card' };
        }
        // No ceiling and no cap keeps it back, and at night only what may ring rings at once: the rest goes out in the morning.
        const until = behind.notify === 'push' ? null : quietUntil(r, now);
        if (until === null) {
          if (before?.reason !== 'exempt') say(asked, 'exempt');
          return send;
        }
        if (before === null) say(asked, 'quiet', until);
        return { as: 'hold', until };
      }
      // Asked again after a start or by another device, it is what it was.
      if (before !== null)
        return before.channel === asked ? send : { as: before.reason === 'quiet' ? 'hold' : 'card' };
      if (behind !== null && !maySpeak(behind.notify, () => o.work.isMorningNear(r))) {
        say('card', behind.notify === 'brief' ? 'brief' : 'ceiling');
        return { as: 'card' };
      }
      const until = quietUntil(r, now);
      if (until !== null) {
        // Nothing sends it later: what came in the night is told in one line at the end of it.
        say('card', 'quiet', until);
        return { as: 'hold' };
      }
      const gone = o.decisions.spoken(r, dayOf(now, ownerZone(r)));
      if (gone >= DAILY_CAP) {
        say('card', 'cap');
        return { as: 'card' };
      }
      say(asked, gone === DAILY_CAP - 1 ? 'last' : undefined);
      return send;
    });
}
const maySpeak = (notify: Behind['notify'], isMorningNear: () => boolean): boolean =>
  notify === 'push' || (notify === 'brief' && !isMorningNear());
