import { randomUUID } from 'node:crypto';
import type { Attempt, RequestWay } from '@xinu/proto';
import { phoneIn, regionOf } from '../connectors/contacts/phones.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { Visibility } from '../gateway/private.ts';
import { XinuError } from '../errors.ts';
import { digests } from '../memory/tombstones.ts';
import type { Host } from '../host.ts';
import { handleOf } from '../policy/case.ts';
import { insideQuotes, outsideName } from '../policy/outside-name.ts';
import type { Row, Tx } from '../store/index.ts';
import { BLOCK, UNBLOCK, short, tell } from './notices.ts';
import type { OwnerAttempts, Tried } from './ports.ts';

const HOUR_MS = 60 * 60_000;
/** So long a try stays on the page, and so many of each kind: a hundred names of one push out no wrong PIN. */
const KEPT_MS = 90 * 24 * HOUR_MS;
const MOST_ROWS = 200;
const MOST_SHOWN = 50;
const NEWEST = `SELECT *, row_number() OVER (PARTITION BY kind ORDER BY at DESC, rowid DESC) AS nth FROM owner_attempts`;

/** By which way, as it stands in a sentence. */
export const BY: Readonly<Record<RequestWay, string>> = {
  ...{
    app: 'in the app',
    siri: 'by Siri',
    watch: 'on your Watch',
    shortcut: 'by a shortcut',
    widget: 'by a widget',
  },
  ...{ share: 'by the share sheet', notice: 'by a notice', telegram: 'by Telegram', slack: 'by Slack' },
  ...{ mail: 'by mail', text: 'by text message', device: 'from another device' },
};
const WHAT: Readonly<Record<Attempt['kind'], string>> = {
  while_closed: 'asked for something while the app was closed',
  wrong_pin: 'typed a wrong PIN',
  face_failed: 'was not recognised by Face ID or Touch ID',
  new_device: 'was added as a new device',
  imitator: 'wrote as if they were you',
  look_alike: 'wrote as if they were somebody you know',
  harmful: 'sent something harmful',
  blocked: 'tried again although you blocked them',
};
/** The owner has just said "Not me", a new device has a notice of its own, and one slip of a finger is no try. */
const isTold = ({ kind, isUrgent, isQuiet }: Tried, count: number): boolean =>
  isUrgent === true ||
  (isQuiet !== true &&
    !['while_closed', 'blocked', 'new_device'].includes(kind) &&
    (!['wrong_pin', 'face_failed'].includes(kind) || count >= 3));

/** One spelling for each: a mail address as it is compared everywhere, and the digits of a number. No sign of it is lost. */
const spelt = (r: Reader, way: string, address: string): string => {
  const one = handleOf(address);
  const isNumber = /^\+?[\d\s()./-]{6,}$/.test(one);
  if (!isNumber) return Buffer.from(one).toString('hex');
  // Only a text number has a local form. A numeric chat id has no country code.
  const full = way === 'text' && !/^(?:\+|00)/.test(one) ? phoneIn(one, regionOf(ownerZone(r))) : null;
  return Buffer.from((full?.value ?? one).replace(/\D/g, '').replace(/^00/, '')).toString('hex');
};

export class Attempts implements OwnerAttempts {
  readonly #h: Host;

  constructor(h: Host) {
    this.#h = h;
  }

  note(t: Tx, tried: Tried): string {
    const now = this.#h.clock.now();
    const { kind, way, who, address = null, deviceId = null, messageId = null } = tried;
    const clean = (s: string): string => t.clean(s, null);
    const asked = tried.asked === undefined ? null : clean(tried.asked).slice(0, 4000);
    // Each request that was not theirs has a line of its own.
    const same =
      kind === 'while_closed'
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
        `INSERT INTO owner_attempts (id, way, kind, who, address, asked, device_id, message_id, done, count, at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, ?10, ?10)`,
      ).run([id, way, kind, clean(who), address, asked, deviceId, messageId, tried.done, now]);
    }
    if (isTold(tried, count)) this.#tell(t, id, { ...tried, who: clean(who) }, count);
    return id;
  }

  isBlocked(r: Reader, way: RequestWay, address: string): boolean {
    return (
      r
        .prepare('SELECT 1 AS n FROM blocked_ways WHERE way = ? AND digest = ?')
        .get([way, digests(r)(spelt(r, way, address))]) !== undefined
    );
  }

  block(t: Tx, id: string, wanted?: boolean): boolean {
    const row = t.prepare('SELECT way, address FROM owner_attempts WHERE id = ?').get([id]);
    if (row === undefined) throw new XinuError('not_found', 'there is no such try');
    const { way, address } = row;
    if (typeof address !== 'string')
      throw new XinuError('invalid_argument', 'it came from a device of yours. Remove the device instead');
    const blocked = wanted ?? !this.isBlocked(t, way as RequestWay, address);
    const digest = digests(t)(spelt(t, String(way), address));
    if (blocked)
      t.prepare(
        'INSERT INTO blocked_ways (way, digest, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      ).run([String(way), digest, this.#h.clock.now()]);
    else t.prepare('DELETE FROM blocked_ways WHERE way = ? AND digest = ?').run([String(way), digest]);
    return blocked;
  }

  list(r: Reader, deviceId: string): Attempt[] {
    const seen = new Visibility(r, deviceId);
    return r
      .prepare(`SELECT * FROM (${NEWEST}) WHERE nth <= ${MOST_SHOWN} ORDER BY at DESC, created_at DESC`)
      .all()
      .filter((row) => typeof row['message_id'] !== 'string' || seen.messageWork(row['message_id']))
      .map((row) => this.#shown(r, row));
  }

  #shown(r: Reader, row: Row): Attempt {
    const way = row['way'] as RequestWay;
    const kind = row['kind'] as Attempt['kind'];
    const { address, asked, device_id: deviceId } = row;
    const next: Attempt['next'] = [];
    if (typeof address === 'string') next.push(this.isBlocked(r, way, address) ? 'unblock' : 'block');
    const isThere =
      typeof deviceId === 'string' &&
      r.prepare("SELECT 1 AS n FROM devices WHERE id = ? AND state = 'enrolled'").get([deviceId]) !==
        undefined;
    if (isThere) next.push('revoke');
    if (kind === 'wrong_pin') next.push('change_pin');
    next.push('stop');
    const who = outsideName(String(row['who']));
    return {
      ...{ id: String(row['id']), at: Number(row['at']), way, kind, next },
      who: typeof address === 'string' && address !== who ? `${who} (${address})` : who,
      ...{ done: String(row['done']), count: Number(row['count']) },
      ...(typeof asked === 'string' ? { asked } : {}),
      ...(typeof deviceId === 'string' ? { deviceId } : {}),
    };
  }

  /** One sentence for the last, and how many there were since the owner looked. */
  #tell(
    t: Tx,
    id: string,
    { who, kind, way, asked, done, line, address, account }: Tried,
    count: number,
  ): void {
    const open = t
      .prepare(
        `SELECT created_at FROM cards WHERE kind = 'notice' AND state = 'open'
           AND json_extract(body, '$.code') = 'who_tried' ORDER BY rowid DESC LIMIT 1`,
      )
      .get();
    const since = Number(open?.['created_at'] ?? this.#h.clock.now());
    const others = Number(
      t
        .prepare(
          `SELECT count(*) AS n FROM owner_attempts WHERE id <> ? AND at >= ? AND kind NOT IN ('while_closed', 'blocked', 'new_device')`,
        )
        .get([id, since])?.['n'],
    );
    const times = count === 1 ? '' : `, ${count} times`;
    const said = asked === undefined ? '' : ` They wrote: “${insideQuotes(short(asked))}”.`;
    const more =
      others === 0 ? '' : ` ${others === 1 ? 'One other try' : `${others} other tries`} came since.`;
    const first = line ?? `${outsideName(who)} ${WHAT[kind]} ${BY[way]}${times}.${said} ${done}`;
    const text = `${first}${more} “Who tried” shows it all, and what you can do.`;
    const isIn = address === undefined || !this.isBlocked(t, way, address);
    tell(t, this.#h, 'who_tried', text, {
      from: account === undefined ? [] : [account],
      ...{ id, ...(address === undefined ? {} : { button: isIn ? BLOCK : UNBLOCK }) },
    });
  }

  #tidy(t: Tx, now: number): void {
    t.prepare('DELETE FROM owner_attempts WHERE at < ?').run([now - KEPT_MS]);
    t.prepare(
      `DELETE FROM owner_attempts WHERE id IN (SELECT id FROM (${NEWEST}) WHERE nth > ${MOST_ROWS})`,
    ).run();
  }
}
