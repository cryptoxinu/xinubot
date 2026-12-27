import { putNotice } from '../engine/health.ts';
import { ownerZone } from '../engine/zone.ts';
import { isInTheirHand } from '../gateway/owner-act.ts';
import { timeWords } from '../model-control/labels.ts';
import type { Clock } from '../ports.ts';
import { core } from '../reminders/meaning.ts';
import { tokensOf } from '../reminders/words.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import { type ReadinessRow, readyWords } from './readiness.ts';
import { HOST_RESTART, MOST_MINUTES, SUGGESTED_MINUTES } from './restart.ts';

export const HOST_READY = 'host_ready';
const MINUTE = 60_000;

const MAC = '(?:the|my|this) (?:mac|computer|host|mac mini|macbook)';
const AGAIN = '(?:restart|reboot)';
const GOING =
  "(?:(?:i'm|i am|we're|we are) (?:going to|about to|gonna)|i(?:'ll| will| want to| need to| have to| must)|let me)";
/** The whole sentence, and nothing beside it: whatever else is asked for is for the bot. */
const RESTARTS = new RegExp(`^${GOING} ${AGAIN} ${MAC}(?: (?:now|soon|shortly))?(?: (.+))?$`);
const READY = new RegExp(
  `^(?:is ${MAC} (?:ready|okay|ok|fine) to be left alone|can i leave ${MAC} alone|can ${MAC} be left alone|is ${MAC} ready to be alone)(?: now)?$`,
);
const COUNTS: Readonly<Record<string, number>> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  five: 5,
  ten: 10,
  fifteen: 15,
};
const MORE: Readonly<Record<string, number>> = { twenty: 20, thirty: 30, 'half an': 30 };

/** Minutes from now, or a time of day as minutes after midnight. */
type Said = { inMinutes: number } | { at: number; half: 'am' | 'pm' | null };
function timeSaid(words: string): (Said & { isBack: boolean }) | null {
  const isBack =
    /^(?:and )?(?:(?:it|it'll|it will|will|should) )*be back /.test(words) || words.startsWith('back ');
  const rest = words.replace(/^.*?\bback /, '');
  const span = /^(?:in|within) (?:about )?(\d{1,3}|[a-z]+|half an) (minutes?|mins?|hours?)$/.exec(rest);
  if (span !== null) {
    const [, n = '', unit = ''] = span;
    if (n === 'half an') return unit.startsWith('hour') ? { inMinutes: 30, isBack } : null;
    const number = /^\d+$/.test(n) ? Number(n) : (COUNTS[n] ?? MORE[n]);
    return number === undefined ? null : { inMinutes: number * (unit.startsWith('h') ? 60 : 1), isBack };
  }
  const clock = /^(?:at|by|around) (\d{1,2})(?:[:.](\d{2}))? ?(am|pm|a\.m|p\.m)?$/.exec(rest);
  if (clock === null) return null;
  const [, h = '', m = '0', half] = clock;
  const [hour, minute] = [Number(h), Number(m)];
  if (hour > 23 || minute > 59 || (half !== undefined && (hour < 1 || hour > 12))) return null;
  return {
    at: hour * 60 + minute,
    half: half === undefined ? null : half.startsWith('a') ? 'am' : 'pm',
    isBack,
  };
}

/** The next moment at which a clock there shows that time. An hour up to 12 without am or pm is the nearer of the two. */
function nextAt({ at, half }: Extract<Said, { at: number }>, now: number, zone: string): number {
  const here = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone);
  const twelve = at % (12 * 60);
  const hours =
    half === 'am'
      ? [twelve]
      : half === 'pm'
        ? [twelve + 12 * 60]
        : at >= 13 * 60
          ? [at]
          : [twelve, twelve + 12 * 60];
  const times = [0, 1].flatMap((days) =>
    hours.map(
      (m) => here.add({ days }).withPlainTime({ hour: Math.floor(m / 60), minute: m % 60 }).epochMilliseconds,
    ),
  );
  return Math.min(...times.filter((t) => t > now));
}

/** When the Mac is expected back by that sentence. `undefined`: no time was said. Null: the sentence says something else. */
export function backAt(words: string, now: number, zone: string): number | null | undefined {
  const [, rest] = RESTARTS.exec(words) ?? [null];
  if (rest === undefined) return undefined;
  if (rest === null) return null;
  const said = timeSaid(rest);
  if (said === null) return null;
  const time = 'at' in said ? nextAt(said, now, zone) : now + said.inMinutes * MINUTE;
  // "At three" is when it is restarted, and "back at three" when all goes on.
  return said.isBack ? time : time + SUGGESTED_MINUTES * MINUTE;
}

/** Two sentences about this Mac, answered by code (rule 21). Neither pauses anything, and no tool of a bot does. */
export class HostTalk {
  readonly #clock: Clock;
  readonly #rows: (r: Parameters<typeof ownerZone>[0]) => ReadinessRow[];

  constructor(o: { clock: Clock; rows: (r: Parameters<typeof ownerZone>[0]) => ReadinessRow[] }) {
    this.#clock = o.clock;
    this.#rows = o.rows;
  }

  answer = (m: FirstMessage, ctx: HandlerContext): HandlerAnswer => {
    const words = core(tokensOf(m.words))
      .map((t) => t.word)
      .join(' ');
    const isReady = READY.test(words);
    if (!isReady && !RESTARTS.test(words)) return 'pass';
    return ctx.read((r): HandlerAnswer => {
      if (!isInTheirHand(r, m.id)) return 'pass';
      const where = { threadId: m.threadId, runId: m.runId };
      if (isReady) {
        const text = readyWords(this.#rows(r));
        return {
          handled: (t) =>
            void putNotice(t, {
              code: HOST_READY,
              text,
              actions: ['open', 'ack'],
              opens: { place: 'host' },
              ...where,
            }),
        };
      }
      const now = this.#clock.now();
      const zone = ownerZone(r);
      const at = backAt(words, now, zone);
      if (at === null) return 'pass';
      const isNear = at !== undefined && at <= now + MOST_MINUTES * MINUTE;
      const first =
        'Nothing is stopped yet. Open this and confirm it, and everything stops until the Mac is back.';
      const text =
        at === undefined
          ? first
          : isNear
            ? `${first} I expect it back ${timeWords(at, now, zone)}.`
            : `${first} Do that at most ${MOST_MINUTES / 60} hours before.`;
      return {
        handled: (t) =>
          void putNotice(t, {
            ...{ code: HOST_RESTART, text, actions: ['open', 'ack'], ...where },
            opens: { place: 'host_restart', ...(isNear ? { values: { expectedBackAt: at } } : {}) },
          }),
      };
    });
  };
}
