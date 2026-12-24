import { countingTime } from '../engine/periods.ts';
import { type Reader, meta } from '../engine/rows.ts';
import { noticeThread, putNotice } from '../engine/health.ts';
import type { Run } from '../engine/types.ts';
import { everydayOf, readMandate } from '../policy/mandates/rows.ts';
import type { Tx } from '../store/index.ts';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** How long unattended work may have effects outside without a sign of the owner (R-084). */
export const SILENCE_MS = 72 * HOUR_MS;

/**
 * The newest message, card answer, `seen` report or decision from a paired device; pairing one is a sign, too. A node is
 * no device of the owner's hand. Null: nobody is paired.
 */
export function lastSign(r: Reader): number | null {
  const at = r
    .prepare(
      `SELECT max(ifnull(last_owner_act_at, created_at)) AS at FROM devices WHERE state = 'enrolled' AND kind <> 'node'`,
    )
    .get()?.['at'];
  return typeof at === 'number' ? at : null;
}

/** Work under a mandate has its own days. Other work never has more than the usual limit, whatever a sheet says. */
function limitOf(r: Reader, run: Run): number {
  if (run.mandate !== undefined) return readMandate(r, run.mandate).awayDays * DAY_MS;
  const own = everydayOf(r, run.bot, run.space)?.awayDays;
  return own === undefined ? SILENCE_MS : Math.min(SILENCE_MS, own * DAY_MS);
}

/** Whether a run that nobody attends may have an effect outside now (rule 31 of L19). */
export function mayAct(r: Reader, run: Run, now: number): boolean {
  const last = lastSign(r);
  return last !== null && countingTime(r, now) - last <= limitOf(r, run);
}

export const CODE = 'silence_limit';
const KEY = 'silence_notice';
/** One notice for each silence, which counts what it held back. */
export function noteSilence(t: Tx, run: Pick<Run, 'space'>, now: number): void {
  const since = lastSign(t) ?? 0;
  const before = JSON.parse(meta(t, KEY) ?? 'null') as { since: number; count: number; card: string } | null;
  const isSame = before?.since === since;
  const count = isSame ? before.count + 1 : 1;
  const text =
    `You have not been here for a while, so work that goes on alone does nothing outside. ` +
    `${count === 1 ? 'One thing was' : `${count} things were`} not done. It goes on once you write or answer something.`;
  let card = isSame ? before.card : null;
  if (card === null) {
    const threadId = noticeThread(t, [run.space]);
    card = threadId === null ? null : putNotice(t, { code: CODE, text, threadId });
    if (card === null) return;
  } else {
    const open = t.prepare("SELECT 1 FROM cards WHERE id = ? AND state = 'open'").get([card]);
    if (open !== undefined) t.updateCard(card, { body: { code: CODE, text, actions: ['ack'] } });
  }
  t.prepare(
    `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run([KEY, JSON.stringify({ since, count, card }), now]);
}
