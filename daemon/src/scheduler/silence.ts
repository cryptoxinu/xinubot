import { countingTime } from '../engine/periods.ts';
import { type Reader, meta } from '../engine/rows.ts';
import { beganAll } from '../engine/links.ts';
import { noticeThread, putNotice } from '../engine/health.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import type { Run } from '../engine/types.ts';
import { forRun } from '../policy/mandates/audience.ts';
import { everydayOf, readMandate } from '../policy/mandates/rows.ts';
import { doubtOf, isBegunByOwner } from '../policy/steps.ts';
import type { Tx } from '../store/index.ts';
import { findAutomation } from './rows.ts';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/**
 * How long unattended work that no word of the owner's stands behind may have effects outside without a sign of them (R-084).
 * What they have ordered, or put in force themself, goes on (R-707).
 */
export const SILENCE_MS = 72 * HOUR_MS;

/**
 * The newest message, card answer, `seen` report or decision from a device in the hand of the owner; pairing one is a
 * sign, too. Null: nobody is paired.
 */
export function lastSign(r: Reader): number | null {
  const at = r
    .prepare(`SELECT max(ifnull(last_owner_act_at, created_at)) AS at FROM devices WHERE ${IN_HAND}`)
    .get()?.['at'];
  return typeof at === 'number' ? at : null;
}

/** Work under a mandate has its own days. Other work never has more than the usual limit, whatever a sheet says. */
function limitOf(r: Reader, run: Run): number {
  if (run.mandate !== undefined) return readMandate(r, run.mandate).awayDays * DAY_MS;
  const sheets = [null, forRun(r, run.id)].map((whose) => everydayOf(r, run.bot, run.space, whose));
  return Math.min(SILENCE_MS, ...sheets.flatMap((m) => (m === null ? [] : [m.awayDays * DAY_MS])));
}

/**
 * Whether the owner's own order stands behind it: a message of theirs that began it, or a routine that they have put in
 * force. A word that only joined work which began by itself orders none of it.
 */
function isOrdered(r: Reader, root: Run): boolean {
  if (root.automation === undefined) return isBegunByOwner(r, root) && doubtOf(r, root) === null;
  const by = findAutomation(r, { bot: root.bot, slug: root.automation })?.authority?.by;
  return by === 'signed' || by === 'full_access';
}

/** Whether a run that nobody attends may have an effect outside now (rule 31 of L19). */
export function mayAct(r: Reader, run: Run, now: number): boolean {
  const last = lastSign(r);
  if (last === null) return false;
  const root = beganAll(r, run);
  const away = countingTime(r, now) - last;
  if (root.mandate !== undefined && away > limitOf(r, root)) return false;
  if (run.mandate !== undefined) return away <= limitOf(r, run);
  return root.mandate !== undefined || isOrdered(r, root) || away <= limitOf(r, run);
}

export const CODE = 'silence_limit';
const KEY = 'silence_notice';
/** So many of the acts that it held back are known again. */
const MOST_ACTS = 200;
interface Told {
  since: number;
  count: number;
  card: string;
  acts: string[];
}
/** One notice for each silence, which counts what it held back. An act that is judged again is still one. */
export function noteSilence(t: Tx, run: Pick<Run, 'space'>, act: string, now: number): void {
  const since = lastSign(t) ?? 0;
  const before = JSON.parse(meta(t, KEY) ?? 'null') as Told | null;
  const isSame = before?.since === since;
  const key = act.slice(0, 16);
  if (isSame && before.acts.includes(key)) return;
  const acts = [...(isSame ? before.acts : []), key].slice(-MOST_ACTS);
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
  ).run([KEY, JSON.stringify({ since, count, card, acts } satisfies Told), now]);
}
