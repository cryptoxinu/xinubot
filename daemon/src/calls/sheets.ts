import type { AnsweringSheet, OwnerSigned, PhoneLineSheet } from '@xinu/proto';
import { type Reader, epochOf } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { putNotice } from '../engine/health.ts';
import { sameJson } from '../policy/case.ts';
import type { Row, Tx } from '../store/index.ts';
import { provedCallback } from './callback.ts';

/* The two sheets that hold until the owner ends them: the phone service itself (R-697), and answering (R-698). */

interface SheetOf {
  line: PhoneLineSheet;
  answering: AnsweringSheet;
}
export type SheetKind = keyof SheetOf;
type State = 'offered' | 'on' | 'off' | 'closed';
export interface Kept<K extends SheetKind> {
  state: State;
  sheet: SheetOf[K];
  problem: string | null;
  epoch: number;
}
const keptOf = <K extends SheetKind>(r: Row): Kept<K> => ({
  state: r['state'] as State,
  sheet: JSON.parse(String(r['sheet'])) as SheetOf[K],
  problem: r['problem'] === null ? null : String(r['problem']),
  epoch: Number(r['epoch']),
});

/** The one that waits for a signature. */
const offered = <K extends SheetKind>(r: Reader, kind: K): Kept<K> | null => {
  const row = r.prepare("SELECT * FROM call_sheets WHERE kind = ? AND state = 'offered'").get([kind]);
  return row === undefined ? null : keptOf<K>(row);
};
/** The one that is in force, or the last one that was. */
export const lastSheet = <K extends SheetKind>(r: Reader, kind: K): Kept<K> | null => {
  const row = r.prepare("SELECT * FROM call_sheets WHERE kind = ? AND state <> 'offered'").get([kind]);
  return row === undefined ? null : keptOf<K>(row);
};

/** The phone service that the owner has signed for. Each call has a signature of its own, so a restore does not end it. */
export const lineOn = (r: Reader): PhoneLineSheet | null => {
  const last = lastSheet(r, 'line');
  return last?.state === 'on' ? last.sheet : null;
};
/** Nobody is answered before the owner signs again: after a restore, and once they are reached at another number. */
export const answeringOn = (r: Reader): AnsweringSheet | null => {
  const last = lastSheet(r, 'answering');
  if (last?.state !== 'on' || last.epoch !== epochOf(r)) return null;
  return isReached(last.sheet, r) ? last.sheet : null;
};
/** Whether the owner is still reached where this sheet says, by the same proof. */
export const isReached = ({ name, callback }: AnsweringSheet, r: Reader): boolean => {
  const me = provedCallback(r);
  return me?.name === name && me.number === callback.number && me.at === callback.provedAt;
};

export function offer<K extends SheetKind>(t: Tx, kind: K, sheet: SheetOf[K], now: number): void {
  t.prepare("DELETE FROM call_sheets WHERE kind = ? AND state = 'offered'").run([kind]);
  t.prepare(
    "INSERT INTO call_sheets (kind, state, sheet, epoch, created_at) VALUES (?, 'offered', ?, ?, ?)",
  ).run([kind, JSON.stringify(sheet), epochOf(t), now]);
}

/** What was signed is the sheet that was offered last, byte for byte. It takes the place of the one before. */
export function signSheet(
  t: Tx,
  kind: SheetKind,
  o: { signed: unknown; authority: OwnerSigned; now: number },
): void {
  const waits = offered(t, kind);
  if (waits === null || !sameJson(waits.sheet, o.signed))
    throw new XinuError(
      'approval_mismatch',
      'the signature is for another sheet than the one that was offered',
    );
  if (waits.epoch !== epochOf(t))
    throw new XinuError('stale_epoch', 'a backup was put back since this sheet');
  t.prepare("DELETE FROM call_sheets WHERE kind = ? AND state <> 'offered'").run([kind]);
  t.prepare(
    "UPDATE call_sheets SET state = 'on', authority = ?, signed_at = ? WHERE kind = ? AND state = 'offered'",
  ).run([JSON.stringify(o.authority), o.now, kind]);
}

/** Ends the one in force, and what waited for a signature. False: there was none in force. */
export function endSheet(
  t: Tx,
  kind: SheetKind,
  to: 'off' | 'closed',
  problem: string | null = null,
): boolean {
  t.prepare("DELETE FROM call_sheets WHERE kind = ? AND state = 'offered'").run([kind]);
  const { changes } = t
    .prepare("UPDATE call_sheets SET state = ?, problem = ? WHERE kind = ? AND state = 'on'")
    .run([to, problem, kind]);
  return Number(changes) > 0;
}

/** The notice that the phone service takes no more calls. */
export const LINE_CLOSED = 'phone_line_closed';
/**
 * The service has closed the account. Calls and answering end here, the owner is told once, and nothing else is touched:
 * with another number or account they sign a new sheet.
 */
export function lineIsClosed(t: Tx, said: string): void {
  const why = said.replace(/\s+/gu, ' ').trim().slice(0, 200);
  if (!endSheet(t, 'line', 'closed', why === '' ? null : why)) return;
  endSheet(t, 'answering', 'off');
  putNotice(t, {
    code: LINE_CLOSED,
    text: `The phone service takes no more calls of this account, so Xinu Bot calls nobody and answers nobody. ${
      why === '' ? '' : `It said: ${why}. `
    }You can connect another account or number under Calls.`.slice(0, 500),
  });
}
