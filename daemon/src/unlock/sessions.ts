import type { Json, SessionProof } from '@xinu/proto';
import { canonicalJson, sha256Hex, verifySignature } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { epochOf } from '../gateway/meta.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { GivenOrder, OrderProof } from './ports.ts';

/** An order counts so long after it was signed: the phone had no network. */
const DAY_MS = 24 * 60 * 60_000;
/** Of each device: a late order names the session in which it was signed. */
const MOST_KEPT = 20;

interface SessionRow {
  id: string;
  pub: string;
  openedAt: number;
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

/**
 * The sessions of the owner's apps. A row holds the public half of a key that only the open app has. That an app is closed
 * nobody has to tell: it drops the key, and can prove nothing any more.
 */
export class Sessions {
  readonly #clock: Clock;
  /** An open app stays open through a correction of the host clock. The database still decides validity. */
  readonly #opened = new Map<string, number>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  open(t: Tx, o: { deviceId: string; id: string; pub: string }): void {
    if (!FORM.test(o.id) || !isPoint(o.pub))
      throw new XinuError('invalid_argument', 'the session needs an id and the public half of its key');
    if (
      t.prepare('SELECT 1 AS n FROM unlock_sessions WHERE id = ? OR pub = ?').get([o.id, o.pub]) !== undefined
    )
      throw new XinuError('conflict', 'this session was opened before');
    const elapsed = this.#clock.elapsed();
    for (const [id, at] of this.#opened) if (elapsed - at > DAY_MS) this.#opened.delete(id);
    this.#opened.set(o.id, elapsed);
    const now = this.#clock.now();
    t.prepare(
      'INSERT INTO unlock_sessions (id, device_id, pub, epoch, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run([o.id, o.deviceId, o.pub, epochOf(t), now]);
    t.prepare(
      `DELETE FROM unlock_sessions WHERE rowid IN
         (SELECT rowid FROM unlock_sessions WHERE device_id = ? ORDER BY rowid DESC LIMIT -1 OFFSET ${MOST_KEPT})`,
    ).run([o.deviceId]);
    t.prepare(
      `INSERT INTO unlock_devices (device_id, proves, wrong_pins, created_at) VALUES (?, 1, 0, ?)
       ON CONFLICT (device_id) DO UPDATE SET proves = 1, wrong_pins = 0, last_wrong_at = NULL`,
    ).run([o.deviceId, now]);
  }

  /** The device is out, so nothing that was signed on it counts any more, be it only on its way. */
  endAll(t: Tx, deviceId: string): void {
    t.prepare('DELETE FROM unlock_sessions WHERE device_id = ?').run([deviceId]);
  }

  /** On every device: the owner has switched the lock off. */
  endEvery(t: Tx): void {
    t.prepare('DELETE FROM unlock_sessions').run();
    this.#opened.clear();
  }

  /** Whether this proof was made with the key of the session that it names. One that names none of ours is not forged. */
  isForged(r: Reader, o: GivenOrder): boolean {
    if (o.session === undefined) return false;
    const s = this.#find(r, o.deviceId, o.session.id);
    return s !== null && !this.#holds(s, o, o.session);
  }

  proofOf(t: Tx, o: GivenOrder): OrderProof {
    // The iPhone hands on what was said to the Watch, and its own open app says nothing about who wears that (R-704).
    if (o.session === undefined || o.way === 'watch')
      return this.#proves(t, o.deviceId) ? `closed:${o.way ?? 'app'}` : null;
    const s = this.#find(t, o.deviceId, o.session.id);
    if (s === null) throw appClosed();
    if (!this.#holds(s, o, o.session))
      throw new XinuError('bad_signature', 'this order was not proved with the key of its session');
    // A phone whose clock is days off signs a wrong time. When its session was opened the daemon knows by its own.
    const isLate = [o.session.at, s.openedAt].every((at) => Math.abs(this.#clock.now() - at) > DAY_MS);
    const opened = this.#opened.get(s.id);
    if (isLate && (opened === undefined || this.#clock.elapsed() - opened > DAY_MS)) throw appClosed();
    return `session:${s.id}`;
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
      .prepare('SELECT id, pub, created_at FROM unlock_sessions WHERE id = ? AND device_id = ? AND epoch = ?')
      .get([id, deviceId, epochOf(r)]);
    return row === undefined
      ? null
      : { id: String(row['id']), pub: String(row['pub']), openedAt: Number(row['created_at']) };
  }
}
