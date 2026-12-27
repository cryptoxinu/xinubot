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
/** What was sent may have worked, so whatever ends it then, nobody says that nothing was typed (rule f). */
export const endedBy = (phase: Phase, why: SignInFailure): SignInFailure =>
  isOut(phase) ? 'unconfirmed' : why;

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

/** The one end. False: it had one already, and that one stands. */
export function endAttempt(t: Tx, id: string, outcome: Outcome, at: number): boolean {
  const { changes } = t
    .prepare(
      `UPDATE sign_ins SET generation = generation + 1, phase = 'over', outcome = ?, ended_at = ?
       WHERE id = ? AND phase <> 'over'`,
    )
    .run([outcome, at, id]);
  return Number(changes) > 0;
}

const read = (row: Record<string, unknown> | undefined): AttemptRow | null =>
  row === undefined
    ? null
    : {
        ...{ id: String(row['id']), account: String(row['account_id']), phase: row['phase'] as Phase },
        ...{ outcome: row['outcome'] as Outcome | null, isToKeep: row['is_to_keep'] === 1 },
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
/**
 * How the sign-in of this card went, of the last such card of a run, or the last one of a run to this account. Null: there
 * was none. One that is still open is of a process that is gone, or of one that asks too early: it ends as every other.
 */
export type SignInOf = { card: string } | { run: string } | { run: string; account: string };
export function outcomeFor(r: Reader, of: SignInOf): Outcome | null {
  if ('account' in of) {
    const last = r
      .prepare('SELECT * FROM sign_ins WHERE run_id = ? AND account_id = ? ORDER BY rowid DESC LIMIT 1')
      .get([of.run, of.account]);
    return endOfRow(read(last));
  }
  const card =
    'card' in of
      ? of.card
      : r
          .prepare("SELECT id FROM cards WHERE run_id = ? AND kind = 'sign_in' ORDER BY rowid DESC LIMIT 1")
          .get([of.run])?.['id'];
  if (typeof card !== 'string') return null;
  return endOfRow(
    read(r.prepare('SELECT * FROM sign_ins WHERE card_id = ? ORDER BY rowid DESC LIMIT 1').get([card])),
  );
}
const endOfRow = (row: AttemptRow | null): Outcome | null =>
  row === null ? null : (row.outcome ?? endedBy(row.phase, 'expired'));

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
