import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { WHO_WRITES, isWaitingDraft } from '../gateway/asked.ts';
import type {
  AttentionChannel,
  AttentionItem,
  GateAnswer,
  PushGate,
  PushLevel,
} from '../gateway/push/types.ts';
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
}
/** What the scheduler knows of an item. */
export interface Work {
  behind(r: Reader, item: AttentionItem): Behind | null;
  /** Whether the morning card comes so soon that what was gathered waits for it. */
  isMorningNear(r: Reader): boolean;
}

/** What the owner waits for, or has to know at once: no quiet hour, no cap and no automation holds it back (rule 26). */
const ALWAYS: Readonly<Record<string, true | ((r: Reader, i: AttentionItem) => boolean)>> = {
  ...{ approval: true, challenge: true, sign_in: true, device: true },
  // Somebody waits to hear from the owner whether a person writes to them, and no bot answers it.
  question: (_, i) => i.class === WHO_WRITES,
  // The run of one that waits for their word goes on, so nothing else would tell them that it has not gone.
  draft: (r, i) =>
    isWaitingDraft(r, i.id) ||
    r
      .prepare(
        `SELECT 1 AS n FROM cards c JOIN runs r ON r.id = c.run_id
         WHERE c.id = ? AND r.state = 'needs_owner' AND r.needs = 'draft_review'`,
      )
      .get([i.id]) !== undefined,
};
/** News of work that is over. Nobody waits for it, whoever began that work, so nothing lets it speak at night. */
const NEVER_EXEMPT = new Set(['outcome_not_done']);
const CHANNEL: Readonly<Record<PushLevel, AttentionChannel>> = {
  ...{ time_sensitive: 'urgent', active: 'notify', passive: 'row' },
};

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
      const always = ALWAYS[item.kind];
      const isExempt =
        !NEVER_EXEMPT.has(item.class ?? '') &&
        // The bell of a safety notice rings at any hour. Which those are says whoever asks.
        ((item.kind === 'notice' && wanted === 'time_sensitive') ||
          behind?.isTheirs === true ||
          item.asked ||
          (typeof always === 'function' ? always(r, item) : always === true));
      if (isExempt) {
        if (before?.channel !== asked) say(asked, 'exempt');
        return send;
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
