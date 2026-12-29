import { begunAt } from '../engine/links.ts';
import { automationWork } from '../engine/registry.ts';
import { type Reader, findRun } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { requiresProof } from './closed-app.ts';

/** The newest message of the owner that this work has read, and the device in their hand that it came from. */
export interface OwnersRun {
  threadId: string;
  deviceId: string;
  /** When they said it. */
  at: number;
}
/** A message of the owner, and the run that has read it. */
export interface OwnersMessage extends OwnersRun {
  messageId: string;
  runId: string;
}
/** Work is passed on a few times at most. */
const MOST_ABOVE = 20;

interface CameFrom {
  id: string;
  /** The number of the last event that it had read when it passed the work on. The run itself has none: all of it counts. */
  until: number | null;
}
/** This run, and those it came from: the one that it takes up again, and those that passed the work on. */
function cameFrom(r: Reader, runId: string): CameFrom[] {
  const from = new Map<string, CameFrom>();
  let until: number | null = null;
  let run = findRun(r, runId);
  for (let n = 0; n < MOST_ABOVE && run !== null && !from.has(run.id); n += 1) {
    from.set(run.id, { id: run.id, until });
    // Of a run from before this was kept: what the owner had said by the time it began.
    until = run.aboveReadTo ?? begunAt(r, run);
    run = findRun(r, run.parentId ?? run.rootId);
  }
  return [...from.values()];
}

/**
 * The messages of the owner that this run has read, or that one it came from had read when it passed the work on. The newest
 * is the last. One that waits is not among them, so what a run did before it read a message rests on nothing. What came first
 * say the numbers of the events, as the clock can be put back.
 */
export const ownersMessages = (r: Reader, runId: string): OwnersMessage[] =>
  r
    .prepare(
      `SELECT m.id, m.run_id, m.thread_id, m.device_id, m.created_at
       FROM json_each(?) w CROSS JOIN messages m ON m.run_id = w.value ->> '$.id'
       WHERE m.role = 'owner' AND m.source = 'owner' AND m.id NOT IN (${HIDDEN})
         AND (? = 0 OR m.proof GLOB 'session:*' OR m.proof GLOB 'held:*')
         AND (w.value ->> '$.until' IS NULL OR w.value ->> '$.until' >= (SELECT e.seq FROM events e
           WHERE e.thread_id = m.thread_id AND e.type = 'message.created' AND e.payload ->> '$.message.id' = m.id))
         AND m.device_id IN (SELECT id FROM devices WHERE ${IN_HAND}) ORDER BY m.n`,
    )
    .all([JSON.stringify(cameFrom(r, runId)), Number(requiresProof(r))])
    .map((m) => ({
      ...{ messageId: String(m['id']), runId: String(m['run_id']), threadId: String(m['thread_id']) },
      ...{ deviceId: String(m['device_id']), at: Number(m['created_at']) },
    }));

/**
 * Whether the owner has a word in this work. Who or what began it does not count: a message goes to the run that is at work
 * in its talk, also to one that a time began, and there it is an order like any other. What they said is not read, so this is
 * enough for what harms nobody and has "Undo", and for showing the owner a sheet, and for nothing else. It says nothing of the
 * run beside them either: `attended` stays what it was. Null where no message of theirs was read, as in work that a mail, a
 * page or a schedule began and that goes on by itself. Nothing else asks whose run it is.
 */
export const ownersRun = (r: Reader, runId: string): OwnersRun | null =>
  ownersMessages(r, runId).at(-1) ?? null;

/**
 * What the owner asks for in a talk where an automation is at work goes to that very run, whose list of tools was made for
 * something else. These do nothing but read a bot's own texts and who the owner knows, change its picture or who somebody is
 * to the owner with "Undo", and ask the owner.
 */
const ALSO_ASKED = new Set([
  ...['bot_admin.read', 'bot_admin.propose_edit', 'bot_admin.set_picture'],
  ...['contacts.search', 'contacts.get', 'contacts.set_audience_proposal', 'contacts.same_person'],
]);
export const isAlsoAsked = (r: Reader, runId: string, tool: string, operation: string): boolean =>
  ALSO_ASKED.has(`${tool}.${operation}`) && ownersRun(r, runId) !== null;

/**
 * The same for an automation that is about just this: the version that the owner has signed names this one operation among its
 * tools, and not the whole tool. The device is the one that signed it.
 */
export function signedFor(r: Reader, runId: string, operation: string): OwnersRun | null {
  const run = findRun(r, runId);
  const root = run === null ? null : findRun(r, run.rootId);
  if (run === null || root?.automation === undefined) return null;
  if (automationWork(r, root)?.tools.includes(operation) !== true) return null;
  const row = r
    .prepare(
      `SELECT k.device_id FROM automations a JOIN approval_keys k ON k.key_id = a.authority ->> '$.keyId'
         JOIN devices d ON d.id = k.device_id
       WHERE a.bot = ? AND a.slug = ? AND a.authority ->> '$.by' = 'signed' AND d.is_owners = 1`,
    )
    .get([root.bot, root.automation]);
  return row === undefined
    ? null
    : { threadId: run.threadId, deviceId: String(row['device_id']), at: run.createdAt };
}

/** Whether the owner has said something in this work since they refused this proposal. Then their no is not the last word. */
export function hasSpokenSince(r: Reader, runId: string | undefined, proposalId: string): boolean {
  const at = runId === undefined ? undefined : ownersRun(r, runId)?.at;
  if (at === undefined) return false;
  const no = r
    .prepare(
      `SELECT ifnull((SELECT max(resolved_at) FROM cards WHERE kind = 'proposal' AND body ->> '$.proposalId' = p.id),
         p.created_at) AS at FROM proposals p WHERE p.id = ?`,
    )
    .get([proposalId]);
  return no !== undefined && at > Number(no['at']);
}

/** Whether a message that this work has read came by the command line, where nobody can tell the owner from a program. */
export const isFromCommandLine = (r: Reader, runId: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.run_id IN (SELECT value ->> '$.id' FROM json_each(?)) AND m.role = 'owner' AND d.kind = 'cli' LIMIT 1`,
    )
    .get([JSON.stringify(cameFrom(r, runId))]) !== undefined;
