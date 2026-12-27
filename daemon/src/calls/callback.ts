import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { type Reader, meta } from '../engine/rows.ts';
import type { Row, Tx } from '../store/index.ts';

/** So long a code holds, and so often it may be typed. */
const CODE_MS = 10 * 60_000;
const MOST_TRIES = 5;

export interface Callback {
  name: string;
  number: string;
  at: number;
}
const callbackOf = (r: Row | undefined): Callback | null =>
  r === undefined ? null : { name: String(r['name']), number: String(r['number']), at: Number(r['at']) };
const row = (r: Reader, state: 'asked' | 'proved'): Row | undefined =>
  r.prepare("SELECT * FROM call_callbacks WHERE state = ? AND number <> ''").get([state]);

/** Where the owner is reached, once a code has proved it. */
export const provedCallback = (r: Reader): Callback | null => callbackOf(row(r, 'proved'));
/** The number that waits for its code. */
export const askedCallback = (r: Reader, now: number): Callback | null => {
  const asked = callbackOf(row(r, 'asked'));
  return asked !== null && now - asked.at < CODE_MS ? asked : null;
};

const digestOf = (r: Reader, number: string, code: string): string =>
  createHmac('sha256', meta(r, 'digest_key') ?? '')
    .update(`call_code\n${number}\n${code}`)
    .digest('base64url');

function put(t: Tx, state: 'asked' | 'proved', c: Callback, digest: string | null): void {
  t.prepare('DELETE FROM call_callbacks WHERE state = ?').run([state]);
  t.prepare(
    `INSERT INTO call_callbacks (state, name, number, code_digest, tries, at, created_at)
     VALUES (?, ?, ?, ?, 0, ?, ?)`,
  ).run([state, c.name, c.number, digest, c.at, c.at]);
}
export const forgetAsked = (t: Tx): void =>
  void t.prepare("DELETE FROM call_callbacks WHERE state = 'asked'").run([]);

/** Notes the number and gives the code for it. The store has only its digest. */
export function askCode(t: Tx, c: Callback): string {
  const code = String(randomInt(1_000_000)).padStart(6, '0');
  put(t, 'asked', c, digestOf(t, c.number, code));
  return code;
}

/** `wrong` can be tried again. After `over` a new code is needed. */
export function proveCode(t: Tx, typed: string, now: number): 'proved' | 'wrong' | 'over' {
  const asked = row(t, 'asked');
  const c = askedCallback(t, now);
  if (asked === undefined || c === null) return 'over';
  const [is, wanted] = [digestOf(t, c.number, typed.replace(/\D/g, '')), String(asked['code_digest'])];
  if (is.length === wanted.length && timingSafeEqual(Buffer.from(is), Buffer.from(wanted))) {
    put(t, 'proved', { ...c, at: now }, null);
    forgetAsked(t);
    return 'proved';
  }
  t.prepare("UPDATE call_callbacks SET tries = tries + 1 WHERE state = 'asked'").run([]);
  if (Number(asked['tries']) + 1 < MOST_TRIES) return 'wrong';
  forgetAsked(t);
  return 'over';
}
