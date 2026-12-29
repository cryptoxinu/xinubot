import type { Behind, Work } from '../attention/gate.ts';
import { forgetOld } from '../attention/log.ts';
import { putNotice } from '../engine/health.ts';
import { beganAll } from '../engine/links.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import { HOLDS_UP, QUESTIONS_WAIT } from '../gateway/push/gate.ts';
import type { AttentionItem } from '../gateway/push/types.ts';
import type { Tx } from '../store/index.ts';
import type { Automation, AutomationId } from './automation.ts';
import { inForce } from './holds.ts';
import type { Parts } from './parts.ts';
import { isFurther } from './questions.ts';
import { isAnyHour, isOnTime, recheck } from './registries.ts';
import { judge } from './right.ts';
import { type Stored, audienceOf, automationsWhere, findAutomation, occurrencesWhere } from './rows.ts';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** The morning card that would be sent if its time came now, or null. */
export function morningCard(p: Parts, r: Reader): Stored | null {
  // Only one that every device sees is switched on, and it is the primary bot's.
  for (const s of automationsWhere(r, "enabled = 1 AND holds = '[]' AND next_due_at IS NOT NULL")) {
    if (audienceOf(r, s) !== 'space') continue;
    const j = judge(p, r, s);
    if (j.ok && j.a.brief === true) return s;
  }
  return null;
}
/** Whether it comes within the hour, so that what was gathered waits for it (rule 45). */
export function isMorningNear(p: Parts, r: Reader): boolean {
  const next = morningCard(p, r)?.nextDueAt;
  return typeof next === 'number' && next <= p.clock.now() + HOUR_MS;
}

/** The automation whose work an item tells of, and its firing: by its run, or by the card that code wrote for it. */
export function automationOf(
  r: Reader,
  { subject }: Pick<AttentionItem, 'subject'>,
): (AutomationId & { occurrence: string | null }) | null {
  const [what, id = ''] = subject.split(':');
  const row =
    what === 'run'
      ? r
          .prepare(
            `SELECT a.bot, a.automation AS slug, a.occurrence_id AS occ FROM runs r JOIN runs a ON a.id = r.root_id
             WHERE r.id = ? AND a.automation IS NOT NULL`,
          )
          .get([id])
      : what === 'card'
        ? r
            .prepare(
              `SELECT o.bot, o.automation AS slug, o.id AS occ FROM cards c LEFT JOIN deliveries d ON d.card_id = c.id
                 LEFT JOIN runs r ON r.id = c.run_id LEFT JOIN runs a ON a.id = r.root_id
                 JOIN occurrences o ON o.id = ifnull(d.occurrence_id, a.occurrence_id)
               WHERE c.id = ?`,
            )
            .get([id])
        : undefined;
  return row === undefined
    ? null
    : { bot: String(row['bot']), slug: String(row['slug']), occurrence: row['occ'] as string | null };
}

/** Nobody is told of something that has changed since it fired, or of which nobody knows that (rule 39). */
function isStillTrue(r: Reader, id: AutomationId, a: Automation, occurrence: string): boolean {
  if (a.trigger.kind === 'cron' || a.trigger.kind === 'once') return true;
  const all = occurrencesWhere(r, 'id = ?1 OR folded_into = ?1', [occurrence]);
  const still = recheck(
    r,
    id,
    a,
    all.map((o) => o.key),
    'delivery',
  );
  return !still.isGone && still.unknown !== true;
}

/** So many cards of a job for any hour come through in a day. After them it waits as everything else does. */
const MOST_AT_ANY_HOUR = 6;
const toldOfLate = (r: Reader, { bot, slug }: AutomationId, now: number): number =>
  Number(
    r
      .prepare(
        `SELECT count(DISTINCT d.card_id) AS n FROM deliveries d JOIN occurrences o ON o.id = d.occurrence_id
         WHERE o.bot = ? AND o.automation = ? AND d.created_at > ?`,
      )
      .get([bot, slug, now - DAY_MS])?.['n'] ?? 0,
  );

/** The routine whose work stands still until this is answered, also when a helper of it asks, or a notice speaks for it. */
function heldUp(p: Parts, r: Reader, item: AttentionItem): Behind | null {
  const isOne = HOLDS_UP.has(item.kind);
  if (!isOne && item.class !== QUESTIONS_WAIT) return null;
  const runId = r.prepare('SELECT run_id FROM cards WHERE id = ?').get([item.id])?.['run_id'];
  const run = typeof runId === 'string' ? findRun(r, runId) : null;
  if (run === null) return null;
  const { bot, automation: slug } = beganAll(r, run);
  const s = slug === undefined ? null : findAutomation(r, { bot, slug });
  // Nothing is in force without the owner, so one that a bot has made is theirs, too.
  const a = s === null ? null : inForce(p, r, s);
  if (s === null || a === null) return null;
  const more = isOne && isFurther(r, s, item.id) ? { isFurther: true } : {};
  return { notify: a.delivery.notify, isTheirs: false, holdsUp: true, ...more };
}

export const workBehind = (p: Parts): Work => ({
  behind(r, item): Behind | null {
    const waits = heldUp(p, r, item);
    if (waits !== null) return waits;
    const id = automationOf(r, item);
    const s = id === null ? null : findAutomation(r, id);
    const a = s === null ? null : inForce(p, r, s);
    if (s === null || a === null) return null;
    // The run of the morning card writes a part of it. The card itself speaks.
    if (a.brief === true && item.subject.startsWith('run:')) return { notify: 'log', isTheirs: false };
    if (id !== null && id.occurrence !== null && !isStillTrue(r, id, a, id.occurrence))
      return { notify: 'log', isTheirs: false };
    const isTheirs = isOnTime(a)
      ? s.provenance === 'user'
      : // It comes with a bot that ships, and no bot makes one that rings at night.
        isAnyHour(a) && s.provenance !== 'bot' && toldOfLate(r, s, p.clock.now()) <= MOST_AT_ANY_HOUR;
    return { notify: a.delivery.notify, isTheirs };
  },
  isMorningNear: (r) => isMorningNear(p, r),
});

const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
/** At the end of the quiet hours: one line for all that came in them and is still there to be seen (rule 26). */
export function tellHeld(p: Parts, t: Tx): void {
  const now = p.clock.now();
  forgetOld(t, now);
  // Called again after a crash, it finds what came since the last time.
  const told = t
    .prepare(
      "SELECT max(created_at) AS at FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = 'held_summary'",
    )
    .get()?.['at'];
  const from = Math.max(now - DAY_MS, typeof told === 'number' ? told : 0);
  const isNear = isMorningNear(p, t);
  const held = t
    .prepare(
      `SELECT DISTINCT l.item_id AS id, l.kind FROM attention_log l
         LEFT JOIN cards c ON c.id = l.item_id LEFT JOIN runs r ON r.id = l.item_id
         JOIN threads h ON h.id = ifnull(c.thread_id, r.thread_id)
       WHERE l.reason = 'quiet' AND l.channel = 'card' AND l.until > ? AND l.until <= ? AND h.private_to IS NULL
         AND (c.id IS NULL OR (c.state = 'open' AND NOT EXISTS (
           SELECT 1 FROM deliveries d WHERE d.card_id = c.id AND d.seen_at IS NOT NULL)))`,
    )
    .all([from, now])
    .filter((x) => {
      if (!isNear) return true;
      // The morning card will hold it.
      const id = automationOf(t, {
        subject: `${String(x['id']).startsWith('run_') ? 'run' : 'card'}:${String(x['id'])}`,
      });
      return id === null || inForce(p, t, id)?.delivery.notify !== 'brief';
    });
  if (held.length === 0) return;
  const count = NUMBERS[held.length] ?? String(held.length);
  putNotice(t, {
    code: 'held_summary',
    text: `${count} ${held.length === 1 ? 'thing' : 'things'} came while it was quiet. ${held.length === 1 ? 'It is' : 'They are'} in your inbox.`,
    actions: ['ack'],
  });
}
