import { pause } from '../clock.ts';
import type { Clock } from '../ports.ts';
import type { CallNews, LineNews, Phone } from './line.ts';
import { asked } from './look.ts';
import type { Rates } from './money.ts';
import type { CallParts } from './parts.ts';
import type { Talk } from './talk/talk.ts';
import { findTalk } from './talk/lines.ts';
import { writeNews } from './talk/talk.ts';

const ASK_MS = 10_000;
const POLL_MS = 1000;
/** So far ahead the cost of the voice is reckoned while a call runs. */
const AHEAD_SECONDS = 5;
/** So often in a row the voice may fail to say what it has used. */
const MOST_UNCOUNTED = 3;

/** So long after it was hung up it may still be there, before it is hung up once more. */
const HUNG_UP_MS = 5000;
/** So long the other side has to hear a goodbye when this process ends, and so long the call has to be over after it. */
const GOODBYE_MS = 3000;
export const LEAVES_MS = 4500;

/** For what a call was ended in its middle. */
export type Why = 'owner' | 'paused' | 'stopped' | 'dear' | 'late' | 'limit';
/** A call that is under way in this process. */
export interface Running {
  hangUp: boolean;
  /** Null: it is hung up because everything is said. */
  why: Why | null;
  /** It was hung up for that. */
  isCut: boolean;
  done: Promise<void>;
  talk: Talk | null;
}
export const running = (): Running => ({
  ...{ hangUp: false, why: null, isCut: false, done: Promise.resolve(), talk: null },
});
/** Ends it in its middle. One that is being hung up already has its own end. */
export function breakOff(live: Running, why: Why): void {
  if (!live.hangUp) live.why = why;
  live.hangUp = true;
}
/** The owner ends it. Once they speak on it themselves that is the end of a talk, and nothing is cut off. */
export function ownerEnds(live: Running): void {
  if (live.talk?.isOwnerOn === true) live.hangUp = true;
  else breakOff(live, 'owner');
}
/**
 * This process ends in good order. Whoever is on the line hears a word, and then it is hung up. What is not over in time is
 * ended by the next start.
 */
export async function leave(clock: Clock, all: Iterable<Running>): Promise<void> {
  const lives = [...new Set(all)];
  if (lives.length === 0) return;
  for (const live of lives) {
    if (live.hangUp) continue;
    if (live.talk?.leaves() === true) live.why = 'stopped';
    else breakOff(live, 'stopped');
  }
  const late = new AbortController();
  const timers = [
    clock.setTimer(GOODBYE_MS, () => lives.forEach((live) => breakOff(live, 'stopped'))),
    clock.setTimer(LEAVES_MS, () => late.abort()),
  ];
  const isLate = new Promise<void>((resolve) => {
    late.signal.addEventListener('abort', () => resolve(), { once: true });
  });
  await Promise.race([Promise.allSettled(lives.map((live) => live.done)), isLate]);
  for (const timer of timers) timer.cancel();
}
export type Over = Extract<CallNews, { is: 'over' }>;

export interface Followed {
  phone: Phone;
  /** Null: the prices are not known now, so it is ended. */
  rates: Rates | null;
  /** The service's own id of the call, and ours. */
  id: string;
  callId: string;
  /** Beyond this moment nobody knows what became of it. */
  until: number;
  /** A call that the service does not end by itself is hung up from then on, until it says that it did. */
  endsAt?: number;
  mostSeconds: number;
  mostMicro: number;
  /** What was paid before anybody answered. */
  paidMicro: number;
  isConnected: boolean;
  /** False once a purge has taken its words. */
  isThere: () => boolean;
  connected: () => Promise<void> | void;
}

/**
 * Stays with a call until the service says that it is over. It ends it when the owner wants that, when its words are gone,
 * and before it costs more than was signed, whoever speaks on it. Null: nobody can say what became of it. `stopped`: this
 * process ends, and the next start asks again.
 */
export async function follow(
  p: CallParts,
  f: Followed,
  live: Running,
  signal: AbortSignal,
): Promise<Over | null | 'stopped'> {
  const { clock } = p;
  const { line } = f.phone;
  const ask = <T>(work: () => Promise<T>): Promise<T> => asked(clock, work, { signal, ms: ASK_MS });
  const isWithin = counter(p, f, live, ask);
  let isConnected = f.isConnected;
  let hungUpAt: number | null = null;
  for (;;) {
    if (signal.aborted) return 'stopped';
    const news = await ask(() => line.ended(f.id)).catch(() => null);
    if (signal.aborted) return 'stopped';
    if (news?.is === 'not_known') {
      // For an incoming call this is a confirmed inactive control id with no duration.
      if (f.endsAt !== undefined) return null;
      break;
    }
    if (news?.is === 'over') return news;
    if (news?.is === 'under_way' && news.connected && !isConnected) {
      isConnected = true;
      await f.connected();
    }
    if (clock.now() > f.until) break;
    const isLate = clock.now() >= (f.endsAt ?? Infinity);
    if (isLate) breakOff(live, 'limit');
    if (isConnected && !live.hangUp && !(await isWithin())) breakOff(live, 'dear');
    const isAgain = hungUpAt === null || clock.now() - hungUpAt >= HUNG_UP_MS;
    if ((live.hangUp || !f.isThere()) && isAgain) {
      const isFirst = hungUpAt === null;
      const isStop = live.why === 'stopped';
      // It is asked again at the next round when this went wrong.
      const isDone = await ask(() => line.hangUp(f.id, { isStop })).then(
        () => true,
        () => false,
      );
      if (isDone) [hungUpAt, live.isCut] = [clock.now(), live.why !== null];
      if (isDone && isFirst) continue;
    }
    await pause(clock, POLL_MS, signal);
  }
  if (signal.aborted) return 'stopped';
  await ask(() => line.hangUp(f.id)).catch(() => p.log().info('calls.hang_up', { callId: f.callId }));
  return null;
}

/** Whether the call can go on for a while without passing what was signed, by what the voice has really used. */
function counter(
  p: CallParts,
  f: Followed,
  live: Running,
  ask: <T>(work: () => Promise<T>) => Promise<T>,
): () => Promise<boolean> {
  let from: number | null = null;
  let uncounted = 0;
  return async () => {
    const { rates } = f;
    if (rates === null) return false;
    from ??= p.clock.now();
    try {
      const used = await ask(() => f.phone.voice.used(f.callId));
      uncounted = 0;
      const passed = Math.ceil((p.clock.now() - from) / 1000);
      const seconds = Math.min(passed + AHEAD_SECONDS, f.mostSeconds);
      // The telephone of the owner is a second line for as long as they are on it.
      const owners = live.talk?.result().ownerSeconds ?? 0;
      const soFar = f.paidMicro + rates.line(seconds) + rates.line(owners) + rates.voiceUsed(used);
      return soFar + rates.voiceMost(AHEAD_SECONDS) <= f.mostMicro;
    } catch {
      // Nobody knows what it uses, and it is soon too much.
      uncounted += 1;
      return uncounted < MOST_UNCOUNTED;
    }
  };
}

/** What was said right before the end is written down only after it. */
export async function lastWords(
  p: CallParts,
  o: { phone: Phone; id: string | null; callId: string },
  signal: AbortSignal,
): Promise<void> {
  const { phone, id, callId } = o;
  if (id === null) return;
  const after = p.store().readTx((r) => findTalk(r, callId)?.cursor ?? 0);
  await catchUp(p, { phone, id, callId, after }, signal);
}
/** After a start: what was said while nobody here listened. The one who talked is gone, so nothing answers it. */
export async function catchUp(
  p: CallParts,
  o: { phone: Phone; id: string; callId: string; after: number },
  signal: AbortSignal,
): Promise<void> {
  const all = await asked(p.clock, (s) => o.phone.line.news(o.id, o.after, s), { signal, ms: ASK_MS }).catch(
    (): LineNews[] => [],
  );
  if (!signal.aborted) writeNews(p, o.callId, all);
}
