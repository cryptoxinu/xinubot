import type { JsonObject, MessageBlock, QuestionCard } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { ownWords } from '../../memory/pass/own-words.ts';
import { RECIPE_FORM } from '../recipe.ts';
import { type Filled, type Heard, filled, speaksOfBot } from './fields.ts';

/** Six is the most that the owner is asked before they see a draft (rules 23 and 36). */
export const MOST_ASKS = 6;
/** The key of its setting: by that a loaded skill is noted. */
const SKILL = 'skill:builtin:designing-a-bot';
const DAY_MS = 86_400_000;
/** After so long without a question, a draft or the way to make one, a new wish is a new bot. */
const RESTS_MS = 7 * DAY_MS;
/** Before the way to make a bot is loaded, the wish may have stood in one of these. */
const MOST_BEFORE = 5;

interface Interview {
  /** When the way to make a bot was loaded first. */
  since: number;
  /** When the bot before it was made: what led to that one says nothing of this one. */
  after: number;
  /** The runs that worked on it, the first one first. */
  runs: string[];
  asked: number;
  /** This run has loaded it itself, so what it asks is for the bot. */
  isLoaded: boolean;
}
interface Asking {
  threadId: string;
  runId: string;
}

/** An owner's message, by a device that is theirs. */
const OWNERS = `FROM messages m JOIN devices d ON d.id = m.device_id AND d.kind IN ('phone', 'mac') AND d.is_owners = 1
  WHERE m.thread_id = ?1 AND m.role = 'owner' AND m.origin = 'owner'`;
const wordsIn = (row: Record<string, unknown>): string =>
  ownWords(JSON.parse(String(row['blocks'])) as MessageBlock[]);

/**
 * The making of a bot that this run works on; null for any other work. It lasts from the first time that the way to make
 * one was loaded in this chat until a bot is made, however many days and runs lie between. A run belongs to it that loads
 * it, that follows one which did, asked or showed a draft, or in which the owner speaks of a bot.
 */
export function interviewOf(r: Reader, { threadId, runId }: Asking): Interview | null {
  const made = r
    .prepare(
      `SELECT max(c.created_at) AS at FROM home_changes c JOIN runs r ON r.id = c.run_id
       WHERE r.thread_id = ? AND c.verb = 'create' AND EXISTS (
         SELECT 1 FROM home_paths p WHERE p.n = c.n AND p.path GLOB 'bots/*/BOT.yaml')`,
    )
    .get([threadId]);
  const after = Number(made?.['at'] ?? 0);
  const root = r.prepare('SELECT root_id FROM runs WHERE id = ?').get([runId])?.['root_id'];
  const runs = r
    .prepare(
      `WITH loaded AS (
         SELECT x.root_id AS root, min(l.created_at) AS at FROM skill_loads l JOIN runs x ON x.id = l.run_id
         WHERE x.thread_id = ?1 AND l.skill = ?2 AND l.created_at > ?3 GROUP BY x.root_id)
       SELECT r.id, r.created_at, l.at AS loaded FROM runs r LEFT JOIN loaded l ON l.root = r.id
       WHERE r.thread_id = ?1 AND r.parent_id IS NULL AND (r.source = 'owner' OR l.at IS NOT NULL)
         AND r.rowid >= (SELECT min(f.rowid) FROM runs f JOIN loaded ON loaded.root = f.id)
       ORDER BY r.rowid`,
    )
    .all([threadId, SKILL, after]);
  const cards = r.prepare(
    `SELECT c.kind, c.created_at FROM cards c JOIN runs x ON x.id = c.run_id
     WHERE x.root_id = ?1 AND c.created_at >= ?2 AND c.created_by = 'bot'
       AND (c.kind = 'question' OR c.kind = 'file' AND c.body ->> 'name' LIKE ?3)`,
  );
  const said = r.prepare(`SELECT m.blocks ${OWNERS} AND m.run_id = ?2 ORDER BY m.n`);
  let now: Interview | null = null;
  let [last, isNext] = [0, false];
  for (const run of runs) {
    const id = String(run['id']);
    const loadedAt = run['loaded'] === null ? null : Number(run['loaded']);
    if (now !== null && Number(run['created_at']) - last > RESTS_MS) now = null;
    if (loadedAt !== null) now ??= { since: loadedAt, after, runs: [], asked: 0, isLoaded: false };
    const isOf =
      now !== null &&
      (loadedAt !== null || isNext || said.all([threadId, id]).some((m) => speaksOfBot(wordsIn(m))));
    const did = isOf && now !== null ? cards.all([id, now.since, `%${RECIPE_FORM}`]) : [];
    if (now !== null && isOf) {
      now.asked += did.filter((c) => c['kind'] === 'question').length;
      now.isLoaded = loadedAt !== null;
      last = Math.max(last, loadedAt ?? 0, ...did.map((c) => Number(c['created_at'])));
      if (id === root || loadedAt !== null || did.length > 0) now.runs.push(id);
    }
    if (id === root) return isOf ? now : null;
    // One that was about something else ends the row, and what comes after it is asked freely again.
    isNext = isOf && (loadedAt !== null || did.length > 0);
  }
  return null;
}

/** All that the owner has said for it: the wish, what they wrote on the way, and their answers. */
function heardFor(r: Reader, { threadId }: Asking, { runs, since, after }: Interview): Heard[] {
  const message = (m: Record<string, unknown>, isWish: boolean): Heard => ({
    ...{ id: String(m['id']), words: wordsIn(m), isWish },
  });
  const first = r
    .prepare(`SELECT min(m.n) AS n ${OWNERS} AND m.run_id = ?2`)
    .get([threadId, runs[0] ?? ''])?.['n'];
  const before = r
    .prepare(`SELECT m.id, m.blocks ${OWNERS} AND m.n < ?2 AND m.created_at > ?3 ORDER BY m.n DESC LIMIT ?4`)
    .all([threadId, first ?? 0, Math.max(after, since - DAY_MS), MOST_BEFORE])
    .reverse();
  const own = r
    .prepare(
      `SELECT m.id, m.blocks, m.created_at, m.run_id ${OWNERS}
         AND m.run_id IN (SELECT value FROM json_each(?2)) ORDER BY m.n`,
    )
    .all([threadId, JSON.stringify(runs)]);
  const answers = r
    .prepare(
      `SELECT c.id, c.body FROM cards c JOIN runs x ON x.id = c.run_id
       WHERE x.root_id IN (SELECT value FROM json_each(?1)) AND c.kind = 'question' AND c.created_by = 'bot'
         AND c.state = 'resolved' AND c.created_at >= ?2 ORDER BY c.rowid`,
    )
    .all([JSON.stringify(runs), since]);
  return [
    ...before.map((m) => message(m, true)),
    // What stood there before the way was loaded is a wish, and the rest is said on the way.
    ...own.map((m) => message(m, m['run_id'] === runs[0] && Number(m['created_at']) <= since)),
    ...answers.map((c): Heard => {
      const { prompt, answer = '' } = JSON.parse(String(c['body'])) as QuestionCard;
      return { id: String(c['id']), prompt, answer };
    }),
  ];
}

/** What is known of the bot that is asked for, before anything is asked and after each answer (rule 36). */
export const filledIn = (r: Reader, at: Asking, interview: Interview): Filled => {
  const space = r.prepare('SELECT space FROM threads WHERE id = ?').get([at.threadId])?.['space'];
  return filled(heardFor(r, at, interview), String(space));
};

/** Stands beside the way to make a bot when it is loaded. Null for every other skill. */
export function besideSkill(r: Reader, key: string, at: Asking): JsonObject | null {
  const interview = key === SKILL ? interviewOf(r, at) : null;
  if (interview === null) return null;
  const { said, taken, open } = filledIn(r, at, interview);
  const left = Math.max(0, MOST_ASKS - interview.asked);
  const note =
    open.length === 0 || left === 0
      ? 'Ask nothing. Show the draft, and let the owner correct it.'
      : 'Ask only what is open, one at a time. The rest is known: said names the message, taken is what holds until they say otherwise.';
  return { interview: { said: { ...said }, taken: { ...taken }, open, questionsLeft: left, note } };
}
