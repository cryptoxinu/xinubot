import { dayIn } from '../../memory/dates.ts';
import { ownerZone } from '../../engine/zone.ts';
import type { Reader } from '../../engine/rows.ts';
import { siteKey } from '../../policy/named-sites.ts';
import type { Tx } from '../../store/index.ts';
import type { SiteEntry } from './list.ts';

/** A courtesy to the site, and stated as such (R-378, point 7). An entry can only make it slower. */
export const GAP_MS = 10_000;
export const PER_DAY = 30;
const REFUSED_MS = 7 * 86_400_000;
/** After so many refusals within a week the bot says so. */
const MANY = 3;

/** Whose pace it is. One person has an installation today, whatever bots and spaces it has. */
const PERSON = 'owner';

/** Null: it is this run's turn, and it is taken. `day`: no more today. */
export type Turn = null | { waitMs: number; why: 'gap' | 'in_work' } | 'day';

interface Pace {
  lastAt: number;
  day: string;
  count: number;
  inWork: string | null;
  refusals: number[];
}
function paceOf(r: Reader, origin: string): Pace | null {
  const row = r
    .prepare('SELECT * FROM site_pace WHERE person = ? AND origin = ?')
    .get([PERSON, siteKey(origin)]);
  return row === undefined
    ? null
    : {
        ...{ lastAt: Number(row['last_at']), day: String(row['day']), count: Number(row['count']) },
        inWork: typeof row['in_work'] === 'string' ? row['in_work'] : null,
        refusals: JSON.parse(String(row['refusals'])) as number[],
      };
}
const isAtWork = (r: Reader, runId: string): boolean =>
  r.prepare('SELECT 1 FROM runs WHERE id = ? AND ended_at IS NULL').get([runId]) !== undefined;

/** Takes the turn of a run at a site, or says how long it has to wait for one. */
export function takeTurn(
  t: Tx,
  origin: string,
  o: { runId: string; now: number; entry: SiteEntry | null },
): Turn {
  const { runId, now, entry } = o;
  const today = dayIn(now, ownerZone(t));
  const was = paceOf(t, origin);
  const gap = Math.max(GAP_MS, entry?.pace?.gapMs ?? 0);
  // A run that ended without a word holds nobody up.
  if (was?.inWork != null && was.inWork !== runId && isAtWork(t, was.inWork))
    return { waitMs: gap, why: 'in_work' };
  const count = was?.day === today ? was.count : 0;
  if (count >= Math.min(PER_DAY, entry?.pace?.perDay ?? PER_DAY)) return 'day';
  const waitMs = was === null ? 0 : was.lastAt + gap - now;
  if (waitMs > 0) return { waitMs, why: 'gap' };
  t.prepare(
    `INSERT INTO site_pace (person, origin, last_at, day, count, in_work, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (person, origin) DO UPDATE SET last_at = excluded.last_at, day = excluded.day,
       count = excluded.count, in_work = excluded.in_work`,
  ).run([PERSON, siteKey(origin), now, today, count + 1, runId, now]);
  return null;
}
/** The lookup is over. The next one waits from now on. */
export function endTurn(t: Tx, origin: string, o: { runId: string; now: number }): void {
  t.prepare(
    'UPDATE site_pace SET in_work = NULL, last_at = max(last_at, ?) WHERE person = ? AND origin = ? AND in_work = ?',
  ).run([o.now, PERSON, siteKey(origin), o.runId]);
}
/** After a week a row says nothing that the pace still needs: the night takes it, and with it which site was looked at. */
export const expirePace = (t: Tx, now: number): void =>
  void t.prepare('DELETE FROM site_pace WHERE last_at < ?').run([now - REFUSED_MS]);
/** The site has sent the browser away. True: so often within a week that the owner is told, once for each time. */
export function noteRefusal(t: Tx, origin: string, now: number): boolean {
  const was = paceOf(t, origin);
  if (was === null) return false;
  const refusals = [...was.refusals.filter((at) => at > now - REFUSED_MS), now].slice(-MANY);
  const isMany = refusals.length === MANY;
  t.prepare('UPDATE site_pace SET refusals = ? WHERE person = ? AND origin = ?').run([
    // It is said once, and then counted anew.
    ...[JSON.stringify(isMany ? [] : refusals), PERSON, siteKey(origin)],
  ]);
  return isMany;
}
