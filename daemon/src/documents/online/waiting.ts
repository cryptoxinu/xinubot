import { pause } from '../../clock.ts';
import type { CloudFiles } from '../../connections/files/types.ts';
import { clockTime, ownerZone } from '../../engine/zone.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import type { ToolContext } from '../../tools/types.ts';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
/**
 * When it is looked again after an answer was lost, counted from the sending. Google ends a request of its own that takes
 * more than three minutes, so what is not there by then does not come any more.
 */
const LOOKS = [2, 6, 15, 35, 65, 120, 185].map((s) => s * SECOND);
const NEVER_COMES = 180 * SECOND;
/** A workbook that Excel for the web has changed is written into its file some seconds later. */
const WRITTEN_BY = 35 * SECOND;

/** What one look says. `there: false`: all of it is as it was before. Null: nobody could look, or it is neither. */
export type Sight<T> = { there: true; what: T } | { there: false } | null;

/**
 * Nothing is sent twice after a lost answer: it is looked until the thing is there, or until it cannot come any more.
 * Null: nobody can say it.
 */
export async function untilSure<T>(
  clock: Clock,
  sentAt: number,
  signal: AbortSignal,
  look: () => Promise<Sight<T>>,
): Promise<{ what: T } | 'never' | null> {
  for (;;) {
    const since = (): number => clock.now() - sentAt;
    const [first = 0] = LOOKS;
    if (since() < first) await pause(clock, first - since(), signal);
    if (signal.aborted) return null;
    const from = since();
    const now = await look().catch(() => null);
    if (now?.there === true) return { what: now.what };
    // A clock that was set back says nothing, and then it is asked again later.
    if (from >= NEVER_COMES && now?.there === false) return 'never';
    const next = LOOKS.find((at) => at > since());
    if (next === undefined) return null;
    await pause(clock, next - since(), signal);
  }
}

/** Looks until all of it is there or the time for that is over, and gives the last look. */
export async function untilWritten<T>(
  clock: Clock,
  signal: AbortSignal,
  look: () => Promise<T>,
  isAll: (now: T) => boolean,
): Promise<T | null> {
  const from = clock.now();
  for (;;) {
    const now = await look().catch(() => null);
    const next = LOOKS.find((at) => at > clock.now() - from && at <= WRITTEN_BY);
    if ((now !== null && isAll(now)) || next === undefined || signal.aborted) return now;
    await pause(clock, next - (clock.now() - from), signal);
  }
}

/**
 * Work at a service for a call. While a request of it waits for its turn, the owner reads on the phone that it does and
 * until when (rule 34), as an edit asks some sixteen times and an account may ask sixty times a minute.
 */
export async function tellingWaits<T>(
  cloud: CloudFiles | null,
  ctx: Pick<ToolContext, 'signal'> & Partial<Pick<ToolContext, 'progress'>>,
  store: () => Store,
  work: () => Promise<T>,
): Promise<T> {
  if (cloud === null) return work();
  // What the work leaves behind, such as the proof of an account, is no longer of this call.
  let isOver = false;
  try {
    return await cloud.telling((wait) => {
      if (isOver || ctx.signal.aborted) return;
      if (wait === null) return ctx.progress?.('It goes on with the file');
      const { service, until } = wait;
      // Never a time that is over before the wait is.
      const by = clockTime(Math.ceil(until / MINUTE) * MINUTE, store().readTx(ownerZone));
      ctx.progress?.(
        `${service} takes no more requests of this account for now. It waits until ${by} and goes on by itself`,
      );
    }, work);
  } finally {
    isOver = true;
  }
}
