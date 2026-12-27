import type { ModelRef, Prices, TokenUsage } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';

const DAY_MS = 24 * 60 * 60_000;
const DAYS = 7;

/** Five turns of the normal day (06-verification, 4.13), for what has no requests of its own yet. */
function fiveTurns(): TokenUsage {
  const total = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} };
  let cached = 0;
  let fresh = 6_600 + 1_500 + 800;
  for (let turn = 0; turn < 5; turn++) {
    fresh += 700;
    for (const [adds, writes] of [
      [100, 100],
      [3_000, 100],
      [3_000, 400],
    ] as const) {
      fresh += adds;
      total.cachedRead += cached;
      total.cacheWrite += fresh;
      total.output += writes;
      cached += fresh;
      fresh = writes;
    }
  }
  return total;
}

/** What the talks of the last days, of one thread or of one bot, would cost more for each day with the writing model. */
export function extraDay(
  r: Pick<Tx, 'prepare'>,
  p: { clock: Clock; prices: Prices },
  of: { threadId: string } | { bot: string },
  { primary, writing }: { primary: ModelRef; writing: ModelRef },
): number {
  const dearer = (u: TokenUsage): number =>
    p.prices.exact(writing, u).micro - p.prices.exact(primary, u).micro;
  const [column, id] = 'bot' in of ? ['bot', of.bot] : ['id', of.threadId];
  const rows = r
    .prepare(
      `SELECT u.input, u.cached_read, u.cache_write, u.output
       FROM usage u JOIN runs r ON r.id = u.run_id JOIN threads t ON t.id = r.thread_id
       WHERE t.${column} = ? AND u.created_at >= ? AND u.estimated = 0
         AND ((u.provider = ? AND u.model = ?) OR (u.provider = ? AND u.model = ?))`,
    )
    .all([
      ...[id, p.clock.now() - DAYS * DAY_MS, primary.provider, primary.model],
      ...[writing.provider, writing.model],
    ]);
  if (rows.length === 0) return dearer(fiveTurns());
  const sum = rows.reduce(
    (n, u) =>
      n +
      dearer({
        ...{ input: Number(u['input']), cachedRead: Number(u['cached_read']) },
        ...{ cacheWrite: Number(u['cache_write']), output: Number(u['output']), units: {} },
      }),
    0,
  );
  return Math.round(sum / DAYS);
}
