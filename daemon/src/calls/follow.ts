import { pause } from '../clock.ts';
import type { LineNews } from './line.ts';
import { type CallNews, type Phone } from './line.ts';
import { asked } from './look.ts';
import type { Rates } from './money.ts';
import type { CallParts } from './parts.ts';
import type { Talk } from './talk/talk.ts';
import { writeNews } from './talk/talk.ts';

const ASK_MS = 10_000;
const POLL_MS = 1000;
/** So far ahead the cost of the voice is reckoned while a call runs. */
const AHEAD_SECONDS = 5;
/** So often in a row the voice may fail to say what it has used. */
const MOST_UNCOUNTED = 3;

/** A call that is under way in this process. */
export interface Running {
  hangUp: boolean;
  done: Promise<void>;
  talk: Talk | null;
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
  let isEnded = false;
  for (;;) {
    if (signal.aborted) return 'stopped';
    const news = await ask(() => line.ended(f.id)).catch(() => null);
    if (signal.aborted) return 'stopped';
    if (news?.is === 'not_known') break;
    if (news?.is === 'over') return news;
    if (news?.is === 'under_way' && news.connected && !isConnected) {
      isConnected = true;
      await f.connected();
    }
    if (clock.now() > f.until) break;
    const isDear = isConnected && !live.hangUp && !(await isWithin());
    if ((live.hangUp || !f.isThere() || isDear) && !isEnded)
      // It is asked again at the next round when this went wrong.
      isEnded = await ask(() => line.hangUp(f.id)).then(
        () => true,
        () => false,
      );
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
