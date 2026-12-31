import { audienceOfAutomation } from '../../engine/automation-visibility.ts';
import { attendedTime } from '../../engine/periods.ts';
import { type Reader, findRun, meta } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { onQuestion, putQuestion } from '../../gateway/asked.ts';
import type { Tx } from '../../store/index.ts';
import { forRun } from './audience.ts';
import { ownOf } from './own.ts';
import type { MandateParts } from './parts.ts';
import { type Mandate, inForce, mandateOf, readMandate } from './rows.ts';

/** A piece of work that a mandate can carry: a job of a bot, or one run. */
export interface Work {
  automation?: { bot: string; slug: string };
  runId?: string;
}

const CHOICES = 'mandate_choices';
/** Questions that wait: which of these sheets this work stands under. */
type Choices = Record<string, { work: Work; options: Record<string, string> }>;

const isOther = (what: string): never => {
  throw new XinuError('conflict', `${what} has its mandate already`);
};

/** One that is for one device carries no work that others see: they could neither read it nor end it. */
function requireHeard(t: Tx, { privateTo }: Mandate, { automation, runId }: Work): void {
  if (privateTo === undefined) return;
  const its = automation === undefined ? null : audienceOfAutomation(t, automation);
  const isHeard =
    (its === null || (typeof its === 'object' && its.device === privateTo)) &&
    (runId === undefined || findRun(t, runId) === null || forRun(t, runId) === privateTo);
  if (!isHeard) throw new XinuError('not_found', 'no such mandate');
}

/**
 * Rule 27: the link is written when the work is accepted, and never replaced but by the owner's signature on what a private
 * talk made of a shared mandate.
 */
export function bind(p: MandateParts, t: Tx, work: Work, id: string): void {
  const m = readMandate(t, id);
  if (!inForce(t, id, attendedTime(t, p.clock.now())))
    throw new XinuError('superseded', 'the mandate does not count now', { state: m.state });
  requireHeard(t, m, work);
  const { automation, runId } = work;
  if (automation !== undefined) {
    if (automation.bot !== m.bot) throw new XinuError('invalid_argument', 'the mandate is of another bot');
    const row = t
      .prepare('SELECT mandate_id FROM automations WHERE bot = ? AND slug = ?')
      .get([automation.bot, automation.slug]);
    if (row === undefined) throw new XinuError('not_found', 'no such automation');
    const there = row['mandate_id'];
    if (there !== null && there !== id) isOther('the automation');
    t.prepare('UPDATE automations SET mandate_id = ? WHERE bot = ? AND slug = ?').run([
      ...[id, automation.bot, automation.slug],
    ]);
  }
  if (runId === undefined) return;
  const run = findRun(t, runId);
  if (run === null) throw new XinuError('not_found', 'no such run');
  if (run.mandate !== undefined && run.mandate !== id) isOther('the run');
  if (run.space !== m.space || (run.parentId === undefined && run.bot !== m.bot))
    throw new XinuError('invalid_argument', 'the mandate is of another bot or space');
  // What was already asked for or spent stands under no sheet, so the link comes first or not at all.
  const began = t.prepare('SELECT EXISTS (SELECT 1 FROM reservations WHERE run_id = ?) AS n').get([runId])?.[
    'n'
  ];
  if (run.mandate === undefined && began === 1)
    throw new XinuError('conflict', 'the run has begun without a mandate');
  t.prepare('UPDATE runs SET mandate = ? WHERE id = ?').run([id, runId]);
}

/** The mandates in force that name this job. The everyday one is for what the owner asks in a talk. */
export function fitting(r: Reader, o: { bot: string; space: string; job: string }, now: number): Mandate[] {
  const at = attendedTime(r, now);
  return r
    .prepare(
      `SELECT * FROM mandates m WHERE bot = ? AND space = ? AND everyday = 0 AND state = 'in_force' AND EXISTS (
         SELECT 1 FROM grants g WHERE g.mandate_id = m.id AND g.state = 'in_force'
           AND json_extract(g.subject, '$.kind') = 'job' AND json_extract(g.subject, '$.bot') = m.bot
           AND json_extract(g.subject, '$.name') = ?) ORDER BY id`,
    )
    .all([o.bot, o.space, o.job])
    .map(mandateOf)
    .filter((m) => inForce(r, m.id, at));
}

/**
 * Which mandate a new piece of work stands under, before it costs anything. One that fits is taken; of several the owner
 * is asked once, on a card. `null`: none fits, and the work has no mandate.
 */
export function choose(
  p: MandateParts,
  t: Tx,
  work: Work,
  o: { bot: string; space: string; job: string; threadId: string },
): { mandateId: string } | { cardId: string } | null {
  // The question names them, so one that is private is only for a talk of its device.
  const talk = t.prepare('SELECT private_to FROM threads WHERE id = ?').get([o.threadId]);
  const whose = typeof talk?.['private_to'] === 'string' ? talk['private_to'] : null;
  const fits = fitting(t, o, p.clock.now()).filter((m) =>
    m.privateTo === undefined ? ownOf(t, m.id, whose) === null : m.privateTo === whose,
  );
  const [only, ...more] = fits;
  if (only === undefined) return null;
  if (more.length === 0) {
    bind(p, t, work, only.id);
    return { mandateId: only.id };
  }
  const all = read(t);
  const asked = Object.entries(all).find(([, c]) => JSON.stringify(c.work) === JSON.stringify(work));
  if (asked !== undefined) return { cardId: asked[0] };
  const options: Record<string, string> = {};
  for (const m of fits) {
    const until = new Date(m.notAfter).toISOString().slice(0, 10);
    const name = `${m.purpose} (until ${until})`;
    options[Object.hasOwn(options, name) ? `${name}, ${m.id.slice(-4)}` : name] = m.id;
  }
  const cardId = putQuestion(t, {
    ...{ kind: WHICH_MANDATE, asks: JSON.stringify(work), threadId: o.threadId },
    labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
    prompt: `Several mandates allow "${o.job}". Which one shall it use, and spend from?`,
    options: Object.keys(options),
  });
  write(t, { ...all, [cardId]: { work, options } }, p.clock.now());
  return { cardId };
}

const WHICH_MANDATE = 'mandate_choice';
/** In `wire`. Over when the work is gone or has its mandate, and when none of those that it named counts any more. */
export function onMandateChoice(p: Pick<MandateParts, 'clock'>): void {
  onQuestion(WHICH_MANDATE, {
    over: (r, { cardId, answer }) => {
      const choice = read(r)[cardId];
      if (choice === undefined) return null;
      const { automation, runId } = choice.work;
      const job =
        automation === undefined
          ? r.prepare('SELECT mandate AS m FROM runs WHERE id = ? AND ended_at IS NULL').get([runId ?? ''])
          : r
              .prepare('SELECT mandate_id AS m FROM automations WHERE bot = ? AND slug = ?')
              .get([automation.bot, automation.slug]);
      if (job === undefined) return 'That work is not there any more, so it needs no mandate.';
      if (job['m'] !== null) return 'That work has its mandate already, so nothing was changed.';
      const at = attendedTime(r, p.clock.now());
      const named = Object.entries(choice.options).filter(([o]) => answer === undefined || o === answer);
      return named.some(([, id]) => inForce(r, id, at))
        ? null
        : 'That mandate has ended, so the work does not stand under it. I ask again when the work is due.';
    },
  });
}

/**
 * Binds what the owner has chosen since. After any commit that settled a question, and at a start. What a device chose that is
 * not the owner's binds nothing, and the work asks again when it is due.
 */
export function settleChoices(p: MandateParts, t: Tx): Work[] {
  const all = read(t);
  const done: Work[] = [];
  const left: Choices = {};
  for (const [cardId, choice] of Object.entries(all)) {
    const row = t
      .prepare(
        `SELECT state, body, EXISTS (SELECT 1 FROM devices d WHERE d.id = resolved_by AND d.is_owners = 0) AS strange
         FROM cards WHERE id = ?`,
      )
      .get([cardId]);
    if (row?.['state'] === 'open') {
      left[cardId] = choice;
      continue;
    }
    const { answer = '' } = JSON.parse(String(row?.['body'] ?? '{}')) as { answer?: string };
    const id = row?.['strange'] === 1 ? undefined : choice.options[answer];
    try {
      if (id !== undefined) t.savepoint(() => bind(p, t, choice.work, id));
    } catch (e) {
      // It ended meanwhile, so the work still has none and asks again when it is due.
      if (!(e instanceof XinuError)) throw e;
    }
    done.push(choice.work);
  }
  if (done.length > 0) write(t, left, p.clock.now());
  return done;
}

const read = (r: Reader): Choices => JSON.parse(meta(r, CHOICES) ?? '{}') as Choices;
const write = (t: Tx, c: Choices, now: number): void =>
  void t
    .prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .run([CHOICES, JSON.stringify(c), now]);
