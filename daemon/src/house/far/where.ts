import type { Reader } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import type { Known } from '../rules/presence.ts';

/** The house of the server, beside the ids of those elsewhere. */
export const OWN = 'own';
/** What the owner calls it. No other house can have this name. */
export const HOME = 'Home';

export const isHomeElsewhere = (r: Reader, id: string): boolean =>
  r.prepare('SELECT 1 AS n FROM house_homes WHERE id = ?').get([id]) !== undefined;
export const homeName = (r: Reader, id: string): string =>
  String(r.prepare('SELECT name FROM house_homes WHERE id = ?').get([id])?.['name'] ?? 'Another house');

/** The last word of a phone on one house elsewhere. An older one that comes later changes nothing. */
export const writeWhereabouts = (
  t: Tx,
  w: { device: string; home: string; state: Known; at: number },
  now: number,
): void =>
  void t
    .prepare(
      `INSERT INTO house_whereabouts (device_id, home, state, at, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (device_id, home) DO UPDATE SET state = excluded.state, at = excluded.at, created_at = excluded.created_at
         WHERE excluded.at >= at`,
    )
    .run([w.device, w.home, w.state, w.at, now]);

/** Of a phone that is the owner's now, its last word on each house, the newest first. */
const WORDS = `WITH said AS (
    SELECT device_id, '${OWN}' AS home, state, at, id FROM house_presence
      WHERE id IN (SELECT max(id) FROM house_presence GROUP BY device_id)
    UNION ALL SELECT device_id, home, state, at, 0 FROM house_whereabouts)
  SELECT s.home FROM said s JOIN devices d ON d.id = s.device_id
  WHERE d.state = 'enrolled' AND d.is_owners = 1 AND s.state = 'home' AND s.at >= ?`;

/**
 * The house in which the owner is, as far as a phone of theirs has said it: the one that asks, or else the one that came
 * last into a house. Null: nobody can say it. It is used for an order that names no house, and is told to nobody (R-485).
 */
export function houseOfOwner(r: Reader, device: string, now: number): string | null {
  const since = now - 30 * 24 * 60 * 60_000;
  const own = r.prepare(`${WORDS} AND s.device_id = ? ORDER BY s.at DESC LIMIT 1`).get([since, device]);
  const row = own ?? r.prepare(`${WORDS} ORDER BY s.at DESC LIMIT 1`).get([since]);
  return row === undefined ? null : String(row['home']);
}
