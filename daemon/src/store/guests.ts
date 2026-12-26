import type { SqlDriver } from './driver.ts';

// A bot that the owner has called into a talk of another one with @name (W44). Its run is a question like any other
// (`consult`) in a thread of its own; what tells it apart is what began it: a message of the owner, and no step of a bot.
// A question beside the work (W35) is answered in the same way, by the bot of the talk itself or by one that is called
// while that is at work. Its message names this run and not the one at work, and its run is a root of its own.

const GUEST = 'guest:';
/** What began the run, as `runs.link_step` keeps it: so one message never calls the same bot twice. */
export const guestStep = (messageId: string, bot: string): string => `${GUEST}${messageId}:${bot}`;
export const isGuest = (run: { link?: string; linkStep?: string }): boolean =>
  run.link === 'consult' && run.linkStep?.startsWith(GUEST) === true;
/** The message of the owner that has called it. */
export const calledBy = (run: { linkStep?: string }): string => run.linkStep?.split(':')[1] ?? '';

/** For a query with a message `m` and its run `r`: the words of a guest in the talk that it was called into. */
export const GUEST_WORDS = `(m.role = 'peer' AND m.source = 'bot' AND r.link = 'consult' AND r.link_step GLOB '${GUEST}*'
  AND r.thread_id <> m.thread_id AND NOT EXISTS (
    SELECT 1 FROM messages q JOIN devices x ON x.id = q.device_id
    WHERE q.run_id IN (r.parent_id, r.id) AND q.role = 'owner' AND x.disowned_at IS NOT NULL))`;

/** For a query with a message `m` of the owner and its run `r`: it was asked beside the work of its talk. */
export const ASKED_BESIDE = `(m.role = 'owner' AND r.thread_id <> m.thread_id)`;

/** SQL for a run `g`: a guest. */
export const IS_GUEST = `g.link = 'consult' AND g.link_step GLOB '${GUEST}*'`;

const AFTER_GUEST = `substr(g.link_step, ${GUEST.length + 1})`;
/** SQL for a guest `g`: the id of the message that has called it. */
export const CALLED_BY = `substr(${AFTER_GUEST}, 1, instr(${AFTER_GUEST}, ':') - 1)`;

/** SQL for a guest `g` and the run `h` that its message was for. The bot of the talk itself, asked beside its work, is none. */
const FROM_ELSEWHERE = `runs g LEFT JOIN runs h ON h.id = g.parent_id WHERE ${IS_GUEST} AND h.bot IS NOT g.bot`;

/** Whether the bot of this conversation is a guest there, called into the talk of another one. */
export const isAsGuest = (db: Pick<SqlDriver, 'prepare'>, threadId: string): boolean =>
  db.prepare(`SELECT 1 FROM ${FROM_ELSEWHERE} AND g.thread_id = ? LIMIT 1`).get([threadId]) !== undefined;

/** SQL: a message, a card or a step of the conversations `x` that `which` names has the file ?1. */
const inMessage = (which: string): string =>
  `EXISTS (SELECT 1 FROM file_refs f JOIN threads x ON x.id = f.thread_id WHERE f.sha256 = ?1 AND ${which})`;
const onCard = (which: string): string => `EXISTS (SELECT 1 FROM cards c JOIN threads x ON x.id = c.thread_id
  WHERE c.kind = 'file' AND json_extract(c.body, '$.blob') = ?1 AND ${which})`;
const inStep = (which: string): string =>
  `EXISTS (SELECT 1 FROM file_records k JOIN threads x ON x.id = k.thread_id WHERE k.sha256 = ?1 AND ${which})`;

/** SQL: what a step of `x` brought up there is of the talk that its bot was called into, and was lent for one call. */
const WAS_LENT = `EXISTS (SELECT 1 FROM ${FROM_ELSEWHERE} AND g.thread_id = x.id
  AND (${[inMessage, onCard, inStep].map((has) => has('x.id = h.thread_id')).join(' OR ')}))`;

/**
 * Whether a file is none of the bot's own in a conversation in which it is a guest (1223). Its own is what came into a talk
 * of that bot, in a message, on a card or by a step. All else is not for it, whichever way it came to somebody else: so a
 * way that is added later is closed as well.
 */
export const isForeign = (db: Pick<SqlDriver, 'prepare'>, sha256: string, threadId: string): boolean =>
  db
    .prepare(
      `SELECT 1 FROM ${FROM_ELSEWHERE} AND g.thread_id = ?2 AND NOT (${inMessage('x.bot = g.bot')}
         OR ${onCard('x.bot = g.bot')} OR ${inStep(`x.bot = g.bot AND NOT ${WAS_LENT}`)}) LIMIT 1`,
    )
    .get([sha256, threadId]) !== undefined;

/**
 * The bot that a message in this talk is from, or that code tells of there, when it is a guest, and what called it. Of a
 * message of the owner: whether it was asked beside the work.
 */
export function guestOf(
  db: Pick<SqlDriver, 'prepare'>,
  m: { threadId: string; role: string; source: string; runId?: string },
): { guest?: string; asked?: string; beside?: true } {
  if (m.runId === undefined || (m.role !== 'owner' && (m.source !== 'bot' || m.role === 'bot'))) return {};
  const run = db.prepare('SELECT bot, thread_id, link, link_step FROM runs WHERE id = ?').get([m.runId]);
  if (run === undefined || run['thread_id'] === m.threadId) return {};
  const [link, linkStep] = [String(run['link']), String(run['link_step'])];
  if (!isGuest({ link, linkStep })) return {};
  return m.role === 'owner' ? { beside: true } : { guest: String(run['bot']), asked: calledBy({ linkStep }) };
}
