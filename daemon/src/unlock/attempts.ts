import { randomUUID } from 'node:crypto';
import type { Attempt, RequestWay } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Row, Tx } from '../store/index.ts';
import { BLOCK, short, tell } from './notices.ts';
import type { OwnerAttempts, Tried } from './ports.ts';

const HOUR_MS = 60 * 60_000;
/** So long a try stays on the page, and so many at most. */
const KEPT_MS = 90 * 24 * HOUR_MS;
const MOST_ROWS = 1000;
const MOST_SHOWN = 200;

/** By which way, as it stands in a sentence. */
export const BY: Readonly<Record<RequestWay, string>> = {
  ...{ app: 'in the app', siri: 'by Siri', shortcut: 'by a shortcut', widget: 'by a widget' },
  ...{ share: 'by the share sheet', notice: 'by a notice', telegram: 'by Telegram', slack: 'by Slack' },
  ...{ mail: 'by mail', text: 'by text message', device: 'from another device' },
};
const WHAT: Readonly<Record<Attempt['kind'], string>> = {
  held: 'asked for something while the app was closed',
  wrong_pin: 'typed a wrong PIN',
  face_failed: 'was not recognised by Face ID or Touch ID',
  new_device: 'was added as a new device',
  imitator: 'wrote as if they were you',
  look_alike: 'wrote as if they were somebody you know',
  harmful: 'sent something harmful',
  blocked: 'tried again although you blocked them',
};
/** A held request and a new device have a notice of their own, and one slip of a finger is no try. */
const isTold = ({ kind, isUrgent, isQuiet }: Tried, count: number): boolean =>
  isUrgent === true ||
  (isQuiet !== true &&
    !['held', 'blocked', 'new_device'].includes(kind) &&
    (!['wrong_pin', 'face_failed'].includes(kind) || count >= 3));

export class Attempts implements OwnerAttempts {
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  note(t: Tx, tried: Tried): string {
    const now = this.#clock.now();
    const { kind, way, who, address = null, deviceId = null, heldId = null } = tried;
    const clean = (s: string): string => t.clean(s, null);
    const asked = tried.asked === undefined ? null : clean(tried.asked).slice(0, 4000);
    // Each request that waits has a row of its own, as the owner decides over each.
    const same =
      kind === 'held'
        ? undefined
        : t
            .prepare(
              `SELECT id, count FROM owner_attempts WHERE kind = ? AND way = ? AND who = ? AND address IS ? AND device_id IS ?
                 AND at BETWEEN ? AND ? ORDER BY at DESC LIMIT 1`,
            )
            .get([kind, way, clean(who), address, deviceId, now - HOUR_MS, now + HOUR_MS]);
    const count = Number(same?.['count'] ?? 0) + 1;
    const id = same === undefined ? `try_${randomUUID()}` : String(same['id']);
    if (same !== undefined)
      t.prepare(
        'UPDATE owner_attempts SET count = ?, at = ?, asked = coalesce(?, asked), done = ? WHERE id = ?',
      ).run([count, now, asked, tried.done, id]);
    else {
      this.#tidy(t, now);
      t.prepare(
        `INSERT INTO owner_attempts (id, way, kind, who, address, asked, device_id, held_id, done, count, at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, ?10, ?10)`,
      ).run([id, way, kind, clean(who), address, asked, deviceId, heldId, tried.done, now]);
    }
    if (isTold(tried, count)) this.#tell(t, id, { ...tried, who: clean(who) }, count);
    return id;
  }

  /** What became of a request that was held. */
  settle(t: Tx, heldId: string, done: string): void {
    t.prepare('UPDATE owner_attempts SET done = ? WHERE held_id = ?').run([done, heldId]);
  }

  isBlocked(r: Reader, way: RequestWay, address: string): boolean {
    return (
      r.prepare('SELECT 1 AS n FROM blocked_ways WHERE way = ? AND address = ?').get([way, address]) !==
      undefined
    );
  }

  block(t: Tx, id: string, wanted?: boolean): boolean {
    const row = t.prepare('SELECT way, address FROM owner_attempts WHERE id = ?').get([id]);
    if (row === undefined) throw new XinuError('not_found', 'there is no such try');
    const { way, address } = row;
    if (typeof address !== 'string')
      throw new XinuError('invalid_argument', 'it came from a device of yours. Remove the device instead');
    const blocked = wanted ?? !this.isBlocked(t, way as RequestWay, address);
    if (blocked)
      t.prepare(
        'INSERT INTO blocked_ways (way, address, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      ).run([String(way), address, this.#clock.now()]);
    else t.prepare('DELETE FROM blocked_ways WHERE way = ? AND address = ?').run([String(way), address]);
    return blocked;
  }

  list(r: Reader): Attempt[] {
    return r
      .prepare(`SELECT * FROM owner_attempts ORDER BY at DESC, rowid DESC LIMIT ${MOST_SHOWN}`)
      .all()
      .map((row) => this.#shown(r, row));
  }

  #shown(r: Reader, row: Row): Attempt {
    const way = row['way'] as RequestWay;
    const kind = row['kind'] as Attempt['kind'];
    const { address, asked, device_id: deviceId, held_id: heldId } = row;
    const next: Attempt['next'] = [];
    if (typeof address === 'string') next.push(this.isBlocked(r, way, address) ? 'unblock' : 'block');
    const isThere =
      typeof deviceId === 'string' &&
      r.prepare("SELECT 1 AS n FROM devices WHERE id = ? AND state = 'enrolled'").get([deviceId]) !==
        undefined;
    if (isThere) next.push('revoke');
    if (kind === 'wrong_pin') next.push('change_pin');
    next.push('stop');
    const who = String(row['who']);
    return {
      ...{ id: String(row['id']), at: Number(row['at']), way, kind, next },
      who: typeof address === 'string' && address !== who ? `${who} (${address})` : who,
      ...{ done: String(row['done']), count: Number(row['count']) },
      ...(typeof asked === 'string' ? { asked } : {}),
      ...(typeof deviceId === 'string' ? { deviceId } : {}),
      ...(typeof heldId === 'string' ? { heldId } : {}),
    };
  }

  /** One sentence for the last, and how many there were since the owner looked. */
  #tell(t: Tx, id: string, { who, kind, way, asked, done, line, address }: Tried, count: number): void {
    const open = t
      .prepare(
        `SELECT created_at FROM cards WHERE kind = 'notice' AND state = 'open'
           AND json_extract(body, '$.code') = 'who_tried' ORDER BY id DESC LIMIT 1`,
      )
      .get();
    const since = Number(open?.['created_at'] ?? this.#clock.now());
    const others = Number(
      t
        .prepare(
          `SELECT count(*) AS n FROM owner_attempts WHERE id <> ? AND at >= ? AND kind NOT IN ('held', 'blocked', 'new_device')`,
        )
        .get([id, since])?.['n'],
    );
    const times = count === 1 ? '' : `, ${count} times`;
    const said = asked === undefined ? '' : ` They wrote: “${short(asked)}”.`;
    const more =
      others === 0 ? '' : ` ${others === 1 ? 'One other try' : `${others} other tries`} came since.`;
    const first = line ?? `${who} ${WHAT[kind]} ${BY[way]}${times}.${said} ${done}`;
    const text = `${first}${more} “Who tried” shows it all, and what you can do.`;
    tell(t, 'who_tried', text, { id, ...(address === undefined ? {} : { button: BLOCK }) });
  }

  #tidy(t: Tx, now: number): void {
    t.prepare('DELETE FROM owner_attempts WHERE at < ?').run([now - KEPT_MS]);
    t.prepare(
      `DELETE FROM owner_attempts WHERE id IN (SELECT id FROM owner_attempts ORDER BY at DESC LIMIT -1 OFFSET ${MOST_ROWS})`,
    ).run();
  }
}
