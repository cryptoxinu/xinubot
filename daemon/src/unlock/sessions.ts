import type { Json, SessionProof } from '@xinu/proto';
import { canonicalJson, sha256Hex, verifySignature } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { epochOf } from '../gateway/meta.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { GivenOrder, OrderProof } from './ports.ts';
import { lockSettings } from './settings.ts';

const MINUTE_MS = 60_000;
/** The app tells of its use once a minute at most, and a message is on its way for a moment. */
const GRACE_MS = 2 * MINUTE_MS;
/** What was ordered in a session may arrive so long after its end: the phone had no network, or the app was closed at once. */
export const LATE_MS = 15 * MINUTE_MS;
/** A clock that is set by the network goes back by less than this. */
const STEP_MS = MINUTE_MS;

export type OpenedBy = 'face' | 'code' | 'pin' | 'face_and_pin' | 'code_and_pin';
type Why = 'closed' | 'idle' | 'revoked' | 'newer' | 'locked';

interface SessionRow {
  id: string;
  deviceId: string;
  pub: string;
  epoch: number;
  usedAt: number;
  endedAt: number | null;
  why: string | null;
}

/** The app has the owner in front of it and asks for their face, or keeps the order until they open it. */
const appClosed = (): XinuError =>
  new XinuError('needs_approval', 'Open the app with your face or finger first', { reason: 'app_closed' });

const FORM = /^[A-Za-z0-9_-]{16,64}$/;
/** The 65 bytes of a point on P-256. */
export const isPoint = (pub: string): boolean => {
  const bytes = Buffer.from(pub, 'base64url');
  return bytes.length === 65 && bytes[0] === 4 && bytes.toString('base64url') === pub;
};

/** What the app signs with the key of its session. */
export const orderText = (o: {
  at: number;
  op: string;
  session: string;
  threadId: string;
  words: unknown;
}): string =>
  canonicalJson({
    ...{ v: 1, kind: 'order', at: o.at, op: o.op, session: o.session, thread: o.threadId },
    words: sha256Hex(canonicalJson(o.words as Json)),
  });

/** The sessions of the owner's apps. A row holds the public half of a key that only the open app has. */
export class Sessions {
  readonly #clock: Clock;
  /** When each was last used, by a clock that nobody can set. It is empty after a start, and then the time of day counts. */
  readonly #used = new Map<string, number>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  open(t: Tx, o: { deviceId: string; id: string; pub: string; by: OpenedBy }): void {
    if (!FORM.test(o.id) || !isPoint(o.pub))
      throw new XinuError('invalid_argument', 'the session needs an id and the public half of its key');
    if (
      t.prepare('SELECT 1 AS n FROM unlock_sessions WHERE id = ? OR pub = ?').get([o.id, o.pub]) !== undefined
    )
      throw new XinuError('conflict', 'this session was opened before');
    this.endAll(t, o.deviceId, 'newer');
    const now = this.#clock.now();
    // They are of use for as long as a late order may name them.
    t.prepare('DELETE FROM unlock_sessions WHERE ended_at < ?').run([now - 24 * 60 * MINUTE_MS]);
    t.prepare(
      `INSERT INTO unlock_sessions (id, device_id, pub, opened_by, epoch, started_at, used_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6)`,
    ).run([o.id, o.deviceId, o.pub, o.by, epochOf(t), now]);
    this.#used.set(o.id, this.#clock.elapsed());
    t.prepare(
      `INSERT INTO unlock_devices (device_id, proves, wrong_pins, created_at) VALUES (?, 1, 0, ?)
       ON CONFLICT (device_id) DO UPDATE SET proves = 1, wrong_pins = 0, last_wrong_at = NULL`,
    ).run([o.deviceId, now]);
  }

  /** All that are open on this device end now. */
  endAll(t: Tx, deviceId: string, why: Why): void {
    t.prepare(
      'UPDATE unlock_sessions SET ended_at = ?, why = ? WHERE device_id = ? AND ended_at IS NULL',
    ).run([this.#clock.now(), why, deviceId]);
  }

  /** On every device: the owner has switched the lock off. */
  endEvery(t: Tx): void {
    t.prepare("UPDATE unlock_sessions SET ended_at = ?, why = 'closed' WHERE ended_at IS NULL").run([
      this.#clock.now(),
    ]);
  }

  /** The app closed, or was locked. Only that of the device that asks. */
  end(t: Tx, deviceId: string, id: string): void {
    t.prepare(
      "UPDATE unlock_sessions SET ended_at = ?, why = 'closed' WHERE id = ? AND device_id = ? AND ended_at IS NULL",
    ).run([this.#clock.now(), id, deviceId]);
  }

  /** The app is in use. False: the session is over, and the app has to close. */
  use(t: Tx, deviceId: string, id: string): boolean {
    const s = this.#find(t, deviceId, id);
    if (s === null || s.endedAt !== null) return false;
    if (!this.#isAlive(t, s)) {
      this.#idle(t, s);
      return false;
    }
    this.#touch(t, s.id);
    return true;
  }

  anyOpen(r: Reader): boolean {
    return r
      .prepare(
        `SELECT s.* FROM unlock_sessions s JOIN devices d ON d.id = s.device_id
         WHERE s.ended_at IS NULL AND d.state = 'enrolled'`,
      )
      .all()
      .some((row) => this.#isAlive(r, rowOf(row)));
  }

  isOpenOn(r: Reader, deviceId: string): boolean {
    return r
      .prepare('SELECT * FROM unlock_sessions WHERE device_id = ? AND ended_at IS NULL')
      .all([deviceId])
      .some((row) => this.#isAlive(r, rowOf(row)));
  }

  /** Whether this proof was made with the key of the session that it names. One that names none of ours is not forged. */
  isForged(r: Reader, o: GivenOrder): boolean {
    if (o.session === undefined) return false;
    const s = this.#find(r, o.deviceId, o.session.id);
    return s !== null && !this.#holds(s, o, o.session);
  }

  proofOf(t: Tx, o: GivenOrder): OrderProof {
    const closed: OrderProof = `closed:${o.way ?? 'app'}`;
    if (o.session === undefined) return this.#proves(t, o.deviceId) ? closed : null;
    const s = this.#find(t, o.deviceId, o.session.id);
    if (s === null) throw appClosed();
    if (!this.#holds(s, o, o.session))
      throw new XinuError('bad_signature', 'this order was not proved with the key of its session');
    if (s.endedAt === null && this.#isAlive(t, s)) {
      this.#touch(t, s.id);
      return `session:${s.id}`;
    }
    if (this.#isJustLate(t, s)) {
      if (s.endedAt === null) this.#idle(t, s);
      return `session:${s.id}`;
    }
    throw appClosed();
  }

  /** Whether this device has opened a session before, so that it can prove an order. */
  #proves(r: Reader, deviceId: string): boolean {
    const row = r.prepare('SELECT proves FROM unlock_devices WHERE device_id = ?').get([deviceId]);
    return row?.['proves'] === 1;
  }

  #holds(s: SessionRow, o: GivenOrder, p: SessionProof): boolean {
    const { op, threadId, words } = o;
    return verifySignature(orderText({ at: p.at, op, session: s.id, threadId, words }), p.signature, s.pub);
  }

  /** Of an earlier epoch, or of another device, there is none. */
  #find(r: Reader, deviceId: string, id: string): SessionRow | null {
    const row = r
      .prepare('SELECT * FROM unlock_sessions WHERE id = ? AND device_id = ? AND epoch = ?')
      .get([id, deviceId, epochOf(r)]);
    return row === undefined ? null : rowOf(row);
  }

  #limit(r: Reader): number {
    return lockSettings(r).idleMinutes * MINUTE_MS + GRACE_MS;
  }

  /** A clock that was set back makes none longer: behind the time of the last use it is over. */
  #isAlive(r: Reader, s: SessionRow): boolean {
    const limit = this.#limit(r);
    const past = this.#clock.now() - s.usedAt;
    const used = this.#used.get(s.id);
    if (used !== undefined && this.#clock.elapsed() - used > limit) return false;
    return s.epoch === epochOf(r) && past >= -STEP_MS && past <= limit;
  }

  /** It ended by itself, or by the owner, a moment ago. After "revoked" or ten wrong PINs nothing comes late. */
  #isJustLate(r: Reader, s: SessionRow): boolean {
    if (s.why === 'revoked' || s.why === 'locked') return false;
    const past = this.#clock.now() - (s.endedAt ?? s.usedAt + this.#limit(r));
    return past >= -STEP_MS && past <= LATE_MS;
  }

  /** It was over when the time without use had passed, whenever somebody notices. */
  #idle(t: Tx, s: SessionRow): void {
    t.prepare("UPDATE unlock_sessions SET ended_at = ?, why = 'idle' WHERE id = ?").run([
      ...[s.usedAt + this.#limit(t), s.id],
    ]);
  }

  #touch(t: Tx, id: string): void {
    t.prepare('UPDATE unlock_sessions SET used_at = ? WHERE id = ?').run([this.#clock.now(), id]);
    this.#used.set(id, this.#clock.elapsed());
  }
}

const rowOf = (row: Record<string, unknown>): SessionRow => ({
  ...{ id: String(row['id']), deviceId: String(row['device_id']), pub: String(row['pub']) },
  ...{ epoch: Number(row['epoch']), usedAt: Number(row['used_at']) },
  endedAt: row['ended_at'] === null ? null : Number(row['ended_at']),
  why: row['why'] as string | null,
});
