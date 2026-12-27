import type { GoneSigner, MandateBody, MandateChanged, MandateState, OwnerSigned } from '@xinu/proto';
import { parseSignedBody, sha256Hex } from '@xinu/proto/signing';
import { attendedTime } from '../../engine/periods.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { restoresIn } from '../../restore/restored.ts';
import type { Row, Tx } from '../../store/index.ts';
import { sameJson } from '../case.ts';
import { checkSigned } from '../keys.ts';

type Shown = 'bot' | 'space' | 'everyday' | 'purpose' | 'purposeBy' | 'source' | 'report';
/** A mandate as it holds now: what the owner signed, or less. */
export interface Mandate extends Pick<
  MandateBody,
  Shown | 'version' | 'reach' | 'balance' | 'awayDays' | 'notAfter'
> {
  id: string;
  revision: number;
  state: MandateState;
  why?: string;
  issuedAt: number;
  stoppedAt?: number;
  /** Only for this device. Absent: for all of them. It is no part of what was signed. */
  privateTo?: string;
  signed: OwnerSigned;
}

const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;

export function mandateOf(row: Row): Mandate {
  const [source, why, stopped] = [row['source'], row['state_reason'], row['stopped_at']];
  const privateTo = row['private_to'];
  return {
    ...{ id: String(row['id']), version: Number(row['version']), revision: Number(row['revision']) },
    ...{ bot: String(row['bot']), space: String(row['space']), everyday: row['everyday'] === 1 },
    ...{ purpose: String(row['purpose']), purposeBy: row['purpose_by'] as Mandate['purposeBy'] },
    ...(source === null ? {} : { source: String(source) }),
    ...{ reach: parsed<Mandate['reach']>(row['reach']), balance: parsed<Mandate['balance']>(row['balance']) },
    ...{ report: row['report'] as Mandate['report'], awayDays: Number(row['away_days']) },
    ...{ state: row['state'] as MandateState, issuedAt: Number(row['issued_at']) },
    ...{ notAfter: Number(row['not_after']) },
    ...(why === null ? {} : { why: String(why) }),
    ...(stopped === null ? {} : { stoppedAt: Number(stopped) }),
    ...(typeof privateTo === 'string' ? { privateTo } : {}),
    signed: {
      ...{ body: String(row['body']), keyId: String(row['key_id']), signature: String(row['signature']) },
    },
  };
}

export function findMandate(r: Reader, id: string): Mandate | null {
  const row = r.prepare('SELECT * FROM mandates WHERE id = ?').get([id]);
  return row === undefined ? null : mandateOf(row);
}
export function readMandate(r: Reader, id: string): Mandate {
  const m = findMandate(r, id);
  if (m === null) throw new XinuError('not_found', 'no such mandate');
  return m;
}
/**
 * What "From now on" adds to: the one everyday mandate of a bot in a space that has not ended. The shared talks have one,
 * and the private ones of each device have their own.
 */
export function everydayOf(
  r: Reader,
  bot: string,
  space: string,
  privateTo: string | null = null,
): Mandate | null {
  const row = r
    .prepare(
      `SELECT * FROM mandates WHERE bot = ? AND space = ? AND private_to IS ? AND everyday = 1
         AND state IN ('in_force', 'suspended')`,
    )
    .get([bot, space, privateTo]);
  return row === undefined ? null : mandateOf(row);
}

const isWithin = (now: Mandate, signed: MandateBody): boolean =>
  (['bot', 'space', 'everyday', 'purpose', 'purposeBy', 'report', 'version'] as const).every(
    (k) => now[k] === signed[k],
  ) &&
  now.id === signed.mandateId &&
  now.source === signed.source &&
  now.revision > signed.baseRevision &&
  now.awayDays <= signed.awayDays &&
  now.notAfter <= signed.notAfter &&
  now.balance.modelDayMicro <= signed.balance.modelDayMicro &&
  now.balance.modelMonthMicro <= signed.balance.modelMonthMicro &&
  sameJson(now.reach, signed.reach);

/** The signed sheet of a mandate that counts at this moment. Throws for any other, and for a row that says more. */
export function checkMandate(r: Reader, m: Mandate, at: number): MandateBody {
  if (m.state !== 'in_force') throw new XinuError('superseded', `the mandate is ${m.state}`);
  const body = parseSignedBody(m.signed.body, ['mandate']);
  checkSigned(r, m.signed, body);
  if (!isWithin(m, body)) throw new XinuError('bad_signature', 'the mandate is not as it was signed');
  if (m.notAfter <= at) throw new XinuError('approval_expired', 'the mandate has ended');
  return body;
}
/** Why it does not count, or null when it does. */
export function whyNot(r: Reader, m: Mandate, at: number): string | null {
  try {
    checkMandate(r, m, at);
    return null;
  } catch (e) {
    return e instanceof XinuError ? e.code : 'bad_signature';
  }
}
export function inForce(r: Reader, id: string, at: number): boolean {
  try {
    const m = findMandate(r, id);
    return m !== null && whyNot(r, m, at) === null;
  } catch {
    return false; // one that nobody can read allows nothing
  }
}

/**
 * Whether what an act stands on is over: the mandate of its run does not count, or the one whose term allowed it was
 * stopped or has ended. A term that alone is gone is no end: the act is judged again, and the owner is asked.
 */
export function isOver(r: Reader, a: { runId: string; authorisedBy?: string }, now: number): boolean {
  const [by, id = ''] = (a.authorisedBy ?? '').split(':', 2);
  const row = r
    .prepare(
      `SELECT (SELECT mandate FROM runs WHERE id = ?) AS run, (SELECT m.state FROM mandates m
         JOIN grants g ON g.mandate_id = m.id WHERE g.id = ?) AS term`,
    )
    .get([a.runId, by === 'grant' ? id : '']);
  const [run, term] = [row?.['run'], row?.['term']];
  if (term === 'stopped' || term === 'ended') return true;
  return typeof run === 'string' && !inForce(r, run, attendedTime(r, now));
}

/** The rows of its terms, in the order in which they stand on the sheet. */
export const termRows = (r: Reader, id: string, state = 'in_force'): Row[] =>
  r.prepare('SELECT * FROM grants WHERE mandate_id = ? AND state = ? ORDER BY rowid').all([id, state]);
export const digestOf = (row: Row): string => sha256Hex(String(row['body']));

/**
 * The device that signed this mandate, or one of these grants, and that was removed since: whoever held it may have
 * allowed what the owner never saw. Null when none was. A key that was only replaced says nothing of the kind, nor does a
 * restore, which revokes every device.
 */
export function goneSigner(r: Reader, id: string | null, grants: readonly string[]): GoneSigner | null {
  const row = r
    .prepare(
      `SELECT d.name, d.revoked_at AS at FROM (
         SELECT device_id FROM mandates WHERE id = ?1 AND state = 'suspended'
         UNION SELECT device_id FROM grants WHERE state = 'suspended' AND id IN (SELECT value FROM json_each(?2))) s
       JOIN devices d ON d.id = s.device_id
       WHERE d.state = 'revoked' AND d.revoked_at IS NOT NULL
         AND d.revoked_at NOT IN (SELECT value FROM json_each(?3)) ORDER BY at DESC LIMIT 1`,
    )
    .get([id, JSON.stringify(grants), JSON.stringify(restoresIn(r).map((x) => x.at))]);
  return row === undefined ? null : { device: String(row['name']), removedAt: Number(row['at']) };
}

/** `mandate.changed`, from the row. */
export function tellMandate(t: Tx, id: string): void {
  const m = readMandate(t, id);
  const payload: MandateChanged = {
    ...{ mandateId: id, bot: m.bot, space: m.space, revision: m.revision, state: m.state },
    notAfter: m.notAfter,
  };
  t.append({ type: 'mandate.changed', payload });
}
