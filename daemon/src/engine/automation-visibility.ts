import type { Tx } from '../store/index.ts';
import type { Reader } from './rows.ts';

/** Removal leaves the bills and signed limits behind. Keep their audience, including the thread
 * where the automation was requested, which need not be the one in which it ran. */
export function keepAutomationAudience(t: Tx, bot: string, slug?: string): void {
  t.prepare(
    `INSERT INTO meta (key, value, created_at)
     SELECT 'automation_audience:' || a.bot || '/' || a.slug, json_group_array(DISTINCT h.private_to),
            a.created_at
     FROM automations a LEFT JOIN threads h ON h.id IN (a.origin_thread, a.thread_id)
     WHERE a.bot = ? AND (? IS NULL OR a.slug = ?) GROUP BY a.bot, a.slug
     ON CONFLICT(key) DO UPDATE SET value = (
       SELECT json_group_array(value) FROM (
         SELECT value FROM json_each(meta.value) UNION SELECT value FROM json_each(excluded.value)
       )
     )`,
  ).run([bot, slug ?? null, slug ?? null]);
}

/** Like scheduler routes, require both threads. A shared notice has no device to claim private work.
 * Before audiences were kept, only a private run can identify the owner of a removed automation. */
export function showsAutomation(r: Reader, bot: string, slug: string, deviceId: string | null): boolean {
  const audience = r
    .prepare(
      `SELECT h.private_to AS owner FROM automations a
       LEFT JOIN threads h ON h.id IN (a.origin_thread, a.thread_id)
       WHERE a.bot = ? AND a.slug = ?
       UNION SELECT j.value AS owner FROM meta m, json_each(m.value) j WHERE m.key = ?
       UNION SELECT h.private_to AS owner FROM threads h CROSS JOIN runs r ON r.thread_id = h.id
       WHERE h.private_to IS NOT NULL AND r.bot = ? AND r.automation = ?`,
    )
    .all([bot, slug, `automation_audience:${bot}/${slug}`, bot, slug]);
  return audience.length > 0 && audience.every((x) => x['owner'] === null || x['owner'] === deviceId);
}
