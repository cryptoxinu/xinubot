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

/** What the runs of this person have done at a site, taken together. */
interface Pace {
  lastAt: number;
  /** How many looks today, by all of them. */
  count: number;
  /** Runs that look there now. */
  inWork: string[];
  refusals: number[];
}
function paceOf(r: Reader, origin: string, today: string): Pace | null {
  const rows = r
    .prepare('SELECT * FROM site_pace WHERE person = ? AND origin = ?')
    .all([PERSON, siteKey(origin)]);
  if (rows.length === 0) return null;
  return {
    lastAt: Math.max(...rows.map((x) => Number(x['last_at']))),
    count: rows.reduce((n, x) => n + (x['day'] === today ? Number(x['count']) : 0), 0),
    inWork: rows.flatMap((x) => (x['in_work'] === 1 ? [String(x['run_id'])] : [])),
    refusals: rows.flatMap((x) => JSON.parse(String(x['refusals'])) as number[]),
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
  const was = paceOf(t, origin, today);
  const gap = Math.max(GAP_MS, entry?.pace?.gapMs ?? 0);
  // A run that ended without a word holds nobody up.
  if (was?.inWork.some((id) => id !== runId && isAtWork(t, id)) === true)
    return { waitMs: gap, why: 'in_work' };
  if ((was?.count ?? 0) >= Math.min(PER_DAY, entry?.pace?.perDay ?? PER_DAY)) return 'day';
  const waitMs = was === null ? 0 : was.lastAt + gap - now;
  if (waitMs > 0) return { waitMs, why: 'gap' };
  t.prepare(
    `INSERT INTO site_pace (person, origin, run_id, last_at, day, count, in_work, created_at)
     VALUES (?, ?, ?, ?, ?, 1, 1, ?)
     ON CONFLICT (person, origin, run_id) DO UPDATE SET last_at = excluded.last_at, day = excluded.day,
       count = iif(day = excluded.day, count, 0) + 1, in_work = 1`,
  ).run([PERSON, siteKey(origin), runId, now, today, now]);
  return null;
}
/** The lookup is over. The next one waits from now on. */
export function endTurn(t: Tx, origin: string, o: { runId: string; now: number }): void {
  t.prepare(
    `UPDATE site_pace SET in_work = 0, last_at = max(last_at, ?)
     WHERE person = ? AND origin = ? AND run_id = ? AND in_work = 1`,
  ).run([o.now, PERSON, siteKey(origin), o.runId]);
}
/** Whether the site has sent the browser of this person away since then. */
export const wasRefused = (r: Reader, origin: string, since: number): boolean =>
  (paceOf(r, origin, '')?.refusals ?? []).some((at) => at > since);
/** After a week a row says nothing that the pace still needs: the night takes it, and with it which site was looked at. */
export const expirePace = (t: Tx, now: number): void =>
  void t.prepare('DELETE FROM site_pace WHERE last_at < ?').run([now - REFUSED_MS]);
/** The site has sent the browser away. True: so often within a week that the owner is told, once for each time. */
export function noteRefusal(t: Tx, origin: string, o: { runId: string; now: number }): boolean {
  const { runId, now } = o;
  const was = paceOf(t, origin, '');
  if (was === null) return false;
  const site = [PERSON, siteKey(origin)];
  if (was.refusals.filter((at) => at > now - REFUSED_MS).length + 1 >= MANY) {
    // It is said once, and then counted anew.
    t.prepare("UPDATE site_pace SET refusals = '[]' WHERE person = ? AND origin = ?").run(site);
    return true;
  }
  t.prepare(
    `UPDATE site_pace SET refusals = json_insert(refusals, '$[#]', ?)
     WHERE person = ? AND origin = ? AND run_id = ?`,
  ).run([now, ...site, runId]);
  return false;
}
