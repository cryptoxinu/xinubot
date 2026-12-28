import type { SignInFailure } from '../browser/types.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/**
 * Where one sign-in with a login of the owner's stands. `released`: their signature is spent. `sent`: the password or a code
 * goes into the page, or went. `confirm`: the site shows no name, and the owner has yet to say that it is them.
 */
export type Phase = 'waiting' | 'released' | 'sent' | 'code' | 'confirm' | 'over';
export type Outcome = 'ok' | SignInFailure;

/** From the first password on that went, or was about to. */
const isOut = (phase: Phase): boolean => ['sent', 'code', 'confirm'].includes(phase);
/**
 * What was sent may have worked, so whatever ends it then, nobody says that nothing was typed (rule f). Only the site's own
 * clear word says more.
 */
export const endedBy = <T extends Outcome>(phase: Phase, wanted: T): T | 'unconfirmed' =>
  isOut(phase) && wanted !== 'ok' && wanted !== 'rejected' ? 'unconfirmed' : wanted;

export interface NewAttempt {
  id: string;
  account: string;
  card: string;
  device: string;
  run: string | null;
  lease: string;
  document: string;
  binding: number;
  stage: string;
  endsAt: number;
}
export interface AttemptRow {
  id: string;
  account: string;
  phase: Phase;
  outcome: Outcome | null;
  isToKeep: boolean;
  wasKept: boolean;
  codes: number;
}

/** A row stays so long after its end: whoever sends a request again hears how it went. */
const KEPT_MS = 30 * 24 * 3_600_000;

export function insertAttempt(t: Tx, a: NewAttempt, at: number): void {
  t.prepare(
    `INSERT INTO sign_ins (id, account_id, card_id, device_id, run_id, lease_id, document, binding, generation, stages,
       codes, is_to_keep, phase, ends_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0, 0, 'waiting', ?, ?)`,
  ).run([
    ...[a.id, a.account, a.card, a.device, a.run, a.lease, a.document, a.binding],
    ...[JSON.stringify([a.stage]), a.endsAt, at],
  ]);
}

/** Each change raises the generation. What is over is changed by nothing: the table refuses it. */
export function changeAttempt(
  t: Tx,
  id: string,
  to: { phase?: Phase; endsAt?: number; isToKeep?: boolean; codes?: number; stage?: string },
): void {
  t.prepare(
    `UPDATE sign_ins SET generation = generation + 1, phase = ifnull(?, phase), ends_at = ifnull(?, ends_at),
       is_to_keep = ifnull(?, is_to_keep), codes = ifnull(?, codes),
       stages = CASE WHEN ? IS NULL THEN stages ELSE json_insert(stages, '$[#]', ?) END
     WHERE id = ?`,
  ).run([
    ...[to.phase ?? null, to.endsAt ?? null, to.isToKeep === undefined ? null : Number(to.isToKeep)],
    ...[to.codes ?? null, to.stage ?? null, to.stage ?? null, id],
  ]);
}

/** The one end, by what the row says of the phase. Gives the outcome that is written. Null: it had one already, and that one stands. */
export function endAttempt(t: Tx, id: string, wanted: Outcome, at: number): Outcome | null {
  const row = attemptOf(t, id);
  if (row === null || row.phase === 'over') return null;
  const outcome = endedBy(row.phase, wanted);
  t.prepare(
    `UPDATE sign_ins SET generation = generation + 1, phase = 'over', outcome = ?, ended_at = ? WHERE id = ?`,
  ).run([outcome, at, id]);
  return outcome;
}

/** In the transaction that brings its login into the vault. */
export function noteKept(t: Tx, id: string): void {
  t.prepare('UPDATE sign_ins SET was_kept = 1 WHERE id = ?').run([id]);
}

const read = (row: Record<string, unknown> | undefined): AttemptRow | null =>
  row === undefined
    ? null
    : {
        ...{ id: String(row['id']), account: String(row['account_id']), phase: row['phase'] as Phase },
        ...{ outcome: row['outcome'] as Outcome | null, isToKeep: row['is_to_keep'] === 1 },
        wasKept: row['was_kept'] === 1,
        codes: Number(row['codes']),
      };
export const attemptOf = (r: Reader, id: string): AttemptRow | null =>
  read(r.prepare('SELECT * FROM sign_ins WHERE id = ?').get([id]));
/** By any stage that it ever had, for the device that has it. */
export const attemptOfStage = (r: Reader, stage: string, device: string): AttemptRow | null =>
  read(
    r
      .prepare(
        `SELECT * FROM sign_ins
         WHERE device_id = ? AND EXISTS (SELECT 1 FROM json_each(stages) s WHERE s.value = ?)`,
      )
      .get([device, stage]),
  );
/** Of a card, of the last such card of a run, or of a run at this account. */
export type SignInOf = { card: string } | { run: string } | { run: string; account: string };
/**
 * How a sign-in went, for a run that goes on and for one that asks again, in the process that saw it and in a later one alike:
 * it is read from the card and from its attempts, and from nothing else.
 *
 * A card that code has settled is a sign-in that worked, by hand or by an attempt, whatever an earlier attempt had come to. Else
 * the last login that went counts, and one that was never sent takes nothing from it. `denied`: the owner gave up. Null: none of
 * this.
 */
export function outcomeFor(r: Reader, of: SignInOf): Outcome | null {
  if ('account' in of) return lastSent(r, 'run_id = ? AND account_id = ?', [of.run, of.account]);
  const card =
    'card' in of
      ? r.prepare("SELECT id, state, resolved_by FROM cards WHERE id = ? AND kind = 'sign_in'").get([of.card])
      : r
          .prepare(
            "SELECT id, state, resolved_by FROM cards WHERE run_id = ? AND kind = 'sign_in' ORDER BY rowid DESC LIMIT 1",
          )
          .get([of.run]);
  if (card === undefined) return null;
  // Only the owner's "Give up" settles it in the name of a device. "Done" is followed by a look, and that one is code's.
  const isSettled = card['state'] === 'resolved';
  if (isSettled && card['resolved_by'] === null) return 'ok';
  return lastSent(r, 'card_id = ?', [String(card['id'])]) ?? (isSettled ? 'denied' : null);
}
/** One that is still open is of a process that is gone, or of one that asks too early: it ends as every other. */
function lastSent(r: Reader, where: string, of: string[]): Outcome | null {
  const row = read(
    r
      .prepare(
        `SELECT * FROM sign_ins WHERE ${where}
           AND (outcome IN ('ok', 'rejected', 'unconfirmed') OR phase IN ('sent', 'code', 'confirm'))
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get(of),
  );
  return row === null ? null : (row.outcome ?? 'unconfirmed');
}

/**
 * At the start: nobody goes on with what the last process had under way. What was sent may have worked, and is never sent
 * again by itself; of the rest nothing was typed.
 */
export function endLeft(t: Tx, at: number): void {
  t.prepare(
    `UPDATE sign_ins SET generation = generation + 1, ended_at = ?,
       outcome = CASE WHEN phase IN ('sent', 'code', 'confirm') THEN 'unconfirmed' ELSE 'expired' END, phase = 'over'
     WHERE phase <> 'over'`,
  ).run([at]);
  t.prepare("DELETE FROM sign_ins WHERE phase = 'over' AND ended_at < ?").run([at - KEPT_MS]);
}
