/**
 * What the program of the Claude plan has said of an account beside its answers: how much of its allowance is used, and
 * when its sign-in is expected to end. One row of `meta` for each account, gone with its login. Nothing secret is in it.
 */
import type { PlanRoom } from '../../models/plan-door.ts';
import type { SqlDriver, Tx } from '../../store/index.ts';
import type { SdkRateLimitEvent } from './transport.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
type LimitInfo = SdkRateLimitEvent['rate_limit_info'];

export interface ClaudeKnown {
  room?: PlanRoom;
  /** `saidAt`: since when it is this date. One that moves on with every use is no end that the owner has to look after. */
  ends?: { at: number; saidAt: number };
}

const keyOf = (profile: string): string => `claude_known:${profile}`;
/** Two dates nearer than this are one, as a program can name the same one a moment later. */
const SAME_MS = 60 * 60_000;
/** A date beyond this is a mistake. */
const MOST_MS = 5 * 366 * 86_400_000;

export function knownOf(r: Reader, profile: string): ClaudeKnown {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([keyOf(profile)]);
  return row === undefined ? {} : (JSON.parse(String(row['value'])) as ClaudeKnown);
}
function keep(t: Tx, profile: string, known: ClaudeKnown, now: number): void {
  t.prepare(
    'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  ).run([keyOf(profile), JSON.stringify(known), now]);
}
export function forgetKnown(t: Tx, profile: string): void {
  t.prepare('DELETE FROM meta WHERE key = ?').run([keyOf(profile)]);
}

/**
 * How much is used, where a frame says it beyond doubt. The pages of the program name no unit: with a warning a value up
 * to 1 can only be a share of the whole, and above 1 it is always a percentage. Anything else is not read, because a
 * wrong number is worse than none. A reached limit is no matter of this row but of the breaker, which knows its end.
 */
export function usedPctIn({ status, utilization: u }: LimitInfo): number | null {
  if (status === 'rejected' || u === undefined || !Number.isFinite(u) || u <= 0 || u > 100) return null;
  const pct = u > 1 ? u : status === 'allowed_warning' ? u * 100 : null;
  // It still answers, so it is not full, whatever the number is rounded to.
  return pct === null ? null : Math.min(99, pct);
}

/** Several limits are told of one after the other. Of those the tightest counts until its own time has passed. */
export function noteRoom(t: Tx, profile: string, next: PlanRoom, now: number): void {
  const known = knownOf(t, profile);
  const { room } = known;
  const isOver = room?.fullAgainAt === undefined || room.fullAgainAt <= now;
  const isSame = room?.fullAgainAt === next.fullAgainAt;
  if (!isOver && !isSame && room.usedPct > next.usedPct) return;
  if (isSame && room?.usedPct === next.usedPct) return;
  keep(t, profile, { ...known, room: next }, now);
}

/** A time as the program writes it: a date in words or a number, in seconds or in milliseconds. Null: it is none. */
export function timeIn(v: unknown, now: number): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v !== '' ? Date.parse(v) : NaN;
  const at = typeof v === 'number' && n < 1_000_000_000_000 ? n * 1000 : n;
  return Number.isFinite(at) && at > 0 && at <= now + MOST_MS ? Math.round(at) : null;
}

/** Null: the program names no date any more. */
export function noteEnd(t: Tx, profile: string, at: number | null, now: number): void {
  const { ends, ...known } = knownOf(t, profile);
  if (at === null) {
    if (ends !== undefined) keep(t, profile, known, now);
    return;
  }
  if (ends !== undefined && Math.abs(ends.at - at) < SAME_MS) return;
  keep(t, profile, { ...known, ends: { at, saidAt: now } }, now);
}
