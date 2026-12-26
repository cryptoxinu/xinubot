import type { SignInFailure } from '../browser/types.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/**
 * Where one sign-in with a login of the owner's stands. `released`: their signature is spent. `sent`: the password or a code
 * goes into the page, or went. `confirm`: the site shows no name, and the owner has yet to say that it is them.
 */
export type Phase = 'waiting' | 'released' | 'sent' | 'code' | 'confirm' | 'over';
export type Outcome = 'ok' | SignInFailure;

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
export const lastAttempt = (r: Reader, account: string, device: string): AttemptRow | null =>
  read(
    r
      .prepare(
        'SELECT * FROM sign_ins WHERE account_id = ? AND device_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      )
      .get([account, device]),
  );
/** How the sign-in of this card went, or of the last such card of a run. Null: code typed nothing for it. */
export function outcomeFor(r: Reader, of: { card: string } | { run: string }): Outcome | null {
  const card =
    'card' in of
      ? of.card
      : r
          .prepare(
            "SELECT id FROM cards WHERE run_id = ? AND kind = 'sign_in' ORDER BY created_at DESC, rowid DESC LIMIT 1",
          )
          .get([of.run])?.['id'];
  if (typeof card !== 'string') return null;
  const row = r
    .prepare(
      "SELECT outcome FROM sign_ins WHERE card_id = ? AND phase = 'over' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    )
    .get([card]);
  return (row?.['outcome'] ?? null) as Outcome | null;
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
