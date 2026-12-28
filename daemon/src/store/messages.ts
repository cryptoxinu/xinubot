import type { Json, MessageBlock, MessageRecord, Origin, VaultChip, ViewActionBlock } from '@xinu/proto';
import { validateMessageBlock } from '@xinu/proto/validators';
import { writeOrigin } from '../engine/origin.ts';
import type { Whose } from '../redact/withheld.ts';
import { addRef } from './blob-rows.ts';
import { append } from './events.ts';
import { mirrorMessage } from './fts.ts';
import { guestOf } from './guests.ts';
import { MAX_TEXT, cleanRanged, putState, readState } from './owner-state.ts';
import { bringBack } from './thread-record.ts';
import { type Open, cleaned, fail, maybe, requireOrigin, text } from './tx.ts';

const SPOKEN_KINDS = ['typed', 'spoken', 'pasted', 'quoted'];

/** Which model gave an answer. `line`: only when Automatic chose it (R-563). */
export interface AnsweredBy {
  provider: string;
  model: string;
  profile?: string;
  name: string;
  /** How hard the work was that it was asked. */
  work?: string;
  line?: string;
  offer?: 'strong_today';
}
export interface NewMessage {
  id?: string;
  threadId: string;
  role: 'owner' | 'bot' | 'system' | 'peer';
  source: 'owner' | 'automation' | 'bot' | 'system';
  origin: Origin;
  blocks: MessageBlock[];
  runId?: string;
  answeredBy?: AnsweredBy;
}
/** What the owner sent, after `Intake` has taken out what goes into the vault (L80). */
export interface OwnerMessage {
  deviceId: string;
  clientOpId: string;
  threadId: string;
  blocks: MessageBlock[];
  composerRev?: number;
  stops?: string;
  /** Begins the run that answers it beside the one at work, and says which. */
  beside?: (messageId: string) => string;
  /** One for each item that a range of the blocks names. */
  chips?: VaultChip[];
}
export interface ViewTap {
  deviceId: string;
  clientOpId: string;
  threadId: string;
  block: ViewActionBlock;
  /** The view was made from text of others, and so is what its taps say. */
  untrusted: boolean;
}

function checkBlocks(blocks: readonly MessageBlock[], fromOwner: boolean): void {
  if (blocks.length === 0) fail('invalid_argument', 'a message needs a block');
  for (const b of blocks) {
    if (b.type === 'attachment' && b.lost !== undefined) fail('invalid_argument', 'only code says so');
    if (b.type === 'text') {
      if (b.text.length > MAX_TEXT) fail('invalid_argument', 'the text is too long');
      if (fromOwner && b.checkpoint !== undefined) fail('invalid_argument', 'only code says so');
      if (fromOwner && !SPOKEN_KINDS.includes(b.inputKind ?? ''))
        fail('invalid_argument', 'inputKind is required');
      for (const r of b.ranges ?? []) {
        const whole = Number.isInteger(r.start) && Number.isInteger(r.end);
        if (!whole || r.start < 0 || r.end <= r.start || r.end > b.text.length) {
          fail('invalid_argument', 'a range lies outside its text');
        }
      }
    } else if (b.type === 'view_action') {
      fail('invalid_argument', 'only a tap on a view makes such a block');
    } else if (fromOwner && (b.type !== 'attachment' || b.inputKind !== 'attached')) {
      fail('invalid_argument', 'inputKind is required');
    }
  }
}

export function cleanBlock(o: Open, b: MessageBlock, whose: Whose): MessageBlock {
  // The words are cleaned once, together with the ranges that point into them.
  const rest = b.type === 'text' ? { ...b, text: '' } : b;
  let block = cleaned(o, rest as unknown as Json, whose) as unknown as MessageBlock;
  if (b.type === 'text' && block.type === 'text') {
    const { text: words, ranges } = cleanRanged(o, b.text, b.ranges ?? [], whose);
    if (words.length > MAX_TEXT) {
      fail(
        'invalid_argument',
        'the text is too long once its secrets are replaced by notes. Send it in parts',
      );
    }
    block = { ...block, text: words, ...(b.ranges === undefined ? {} : { ranges }) };
  }
  // The client has to be able to read what is stored.
  if (!validateMessageBlock(block)) {
    const { path = '', rule = '' } = validateMessageBlock.faults[0] ?? {};
    return fail('invalid_argument', `a block has the wrong form: ${rule} at ${path || 'the top'}`);
  }
  return block;
}

/** Words of the owner in which something still reads as a secret are not stored: a value would be lost (R-313). */
export function refuseSecrets(o: Open, words: string): void {
  if (o.redactor.redact(words, 'store', null).edits.length > 0)
    fail(
      'intake_missed',
      'Part of this belongs in the vault and could not be taken out. Send that part by itself.',
    );
}
export function ownBlock(o: Open, b: MessageBlock): MessageBlock {
  if (b.type === 'text') refuseSecrets(o, b.text);
  return cleanBlock(o, b, null);
}

interface Row {
  id: string;
  threadId: string;
  role: NewMessage['role'];
  source: NewMessage['source'];
  origin: Origin;
  blocks: MessageBlock[];
  deviceId?: string;
  clientOpId?: string;
  runId?: string;
  chips?: VaultChip[];
  answeredBy?: AnsweredBy;
  beside?: true;
}
/** What the apps are told of it: nothing, unless there is a line to show. */
export function shownAnsweredBy(a: AnsweredBy | undefined): Pick<MessageRecord, 'answeredBy'> {
  if (a?.line === undefined) return {};
  const { provider, model, name, line, offer } = a;
  return { answeredBy: { provider, model, name, line, ...(offer === undefined ? {} : { offer }) } };
}

/** Writes the row, its mirror, its hold on attached files and its event. */
function insert(o: Open, m: Row): number {
  const blocks = m.blocks.map((b) =>
    m.role === 'owner' ? ownBlock(o, b) : cleanBlock(o, b, { thread: m.threadId }),
  );
  const at = o.clock.now();
  o.db
    .prepare(
      `INSERT INTO messages (id, thread_id, role, source, blocks, device_id, client_op_id, run_id, origin, created_at,
         answered_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run([
      ...[m.id, m.threadId, m.role, m.source, JSON.stringify(blocks)],
      ...[m.deviceId ?? null, m.clientOpId ?? null, m.runId ?? null, m.origin, at],
      m.answeredBy === undefined ? null : JSON.stringify(m.answeredBy),
    ]);
  mirrorMessage(o.db, m.id, blocks);
  for (const b of blocks) if (b.type === 'attachment') addRef(o.db, b.blob);
  const message: MessageRecord = {
    ...{ id: m.id, threadId: m.threadId, role: m.role, source: m.source, origin: m.origin },
    ...{ blocks, createdAt: at },
    ...maybe('deviceId', m.deviceId),
    ...maybe('clientOpId', m.clientOpId),
    ...maybe('runId', m.runId),
    ...(m.chips === undefined || m.chips.length === 0 ? {} : { chips: m.chips }),
    ...shownAnsweredBy(m.answeredBy),
    ...guestOf(o.db, m),
    ...(m.beside === undefined ? {} : { beside: m.beside }),
  };
  o.inboxTouched = true;
  return append(o, { type: 'message.created', threadId: m.threadId, payload: { message } }).seq;
}

/** A message that code or a bot writes. The owner's own words come in through `acceptOwnerMessage` alone. */
export function putMessage(o: Open, m: NewMessage): void {
  requireOrigin(m.origin);
  if (m.origin === 'owner') fail('invalid_argument', 'only a message of the owner has the origin owner');
  if (m.role === 'owner' || m.source === 'owner')
    fail('invalid_argument', 'this is not a message of the owner');
  checkBlocks(m.blocks, false);
  insert(o, { ...m, id: m.id ?? o.newId('msg') });
}

/**
 * A run that waits to tell what another one has brought becomes the owner's when they write before it starts: it answers
 * them, with that news at hand, on their time and under the limits of a run of theirs.
 */
export function becomesOwners(db: Pick<Open['db'], 'prepare'>, runId: string): void {
  db.prepare(
    `UPDATE runs SET source = 'owner', attended = 1, root_id = id, parent_id = NULL, link = NULL, request_ref = NULL,
       mode = 'ask'
     WHERE id = ? AND state = 'queued' AND link IN ('result', 'report')`,
  ).run([runId]);
}

/**
 * Accepts what the owner sent: the message, the run that will read it, and their events. A thread has at most one run
 * waiting and one at work, so a message joins the one that is there; the engine takes it in later (L03).
 */
export function acceptOwnerMessage(
  o: Open,
  m: OwnerMessage,
): { messageId: string; runId: string; seq: number } {
  openThread(o, m.threadId);
  checkBlocks(m.blocks, true);
  const messageId = o.newId('msg');
  const seq = insert(o, {
    ...{
      id: messageId,
      threadId: m.threadId,
      blocks: m.blocks,
      role: 'owner',
      source: 'owner',
      origin: 'owner',
    },
    ...{ deviceId: m.deviceId, clientOpId: m.clientOpId },
    ...(m.stops === undefined ? {} : { runId: m.stops }),
    ...(m.beside === undefined ? {} : { beside: true }),
    ...(m.chips === undefined ? {} : { chips: m.chips }),
  });
  const composer = `unsent:${m.threadId}`;
  if (m.composerRev !== undefined && readState(o.db, composer)?.rev === m.composerRev) {
    putState(o, { key: composer, value: null, deviceId: m.deviceId });
  }
  if (m.stops !== undefined) return { messageId, runId: m.stops, seq };
  if (m.beside !== undefined) {
    // Read already, so whoever is at work here, or comes next, does not take it for a word to them.
    const runId = m.beside(messageId);
    o.db.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId, messageId]);
    return { messageId, runId, seq };
  }
  const runId = runFor(o, m.threadId);
  noteWork(o, messageId, runId);
  return { messageId, runId, seq };
}

/** With more than this in one work nothing is noted, and then all of it counts. */
const MOST_DONE = 500;
/**
 * Notes with a message of the owner what had been answered, refused and done in the work that it comes to. So whoever asks
 * what has happened since needs no clock, and no number that these tables do not share.
 */
function noteWork(o: Open, messageId: string, runId: string): void {
  o.db
    .prepare(
      `WITH work AS (SELECT id FROM runs WHERE root_id = (SELECT root_id FROM runs WHERE id = :run)),
         acts AS (SELECT id, state FROM actions WHERE run_id IN work),
         done AS (SELECT id FROM cards WHERE run_id IN work AND resolved_by IS NOT NULL
           UNION ALL SELECT id FROM approvals WHERE action_id IN (SELECT id FROM acts)
           UNION ALL SELECT id FROM acts WHERE state IN ('dispatched', 'confirmed', 'unconfirmed'))
       UPDATE messages SET work_note = (SELECT json_object('done', json_group_array(id)) FROM done)
       WHERE id = :message AND (SELECT count(*) FROM done) <= ${MOST_DONE}`,
    )
    .run({ run: runId, message: messageId });
}

/**
 * Accepts a tap on a view. It waits for a run as a message of the owner does, for they have tapped; its words are those
 * of a program, so its source and its origin say so, and nothing that looks for the owner's words finds it (R-414).
 */
export function acceptViewTap(o: Open, m: ViewTap): { messageId: string; runId: string; seq: number } {
  openThread(o, m.threadId);
  const messageId = o.newId('msg');
  const seq = insert(o, {
    ...{ id: messageId, threadId: m.threadId, blocks: [m.block], role: 'owner', source: 'system' },
    ...{ origin: m.untrusted ? 'untrusted' : 'system', deviceId: m.deviceId, clientOpId: m.clientOpId },
  });
  return { messageId, runId: runFor(o, m.threadId), seq };
}

function openThread(o: Open, id: string): void {
  const thread = o.db.prepare('SELECT archived_at FROM threads WHERE id = ?').get([id]);
  if (thread === undefined) return fail('not_found', 'no such thread');
  if (thread['archived_at'] !== null) fail('conflict', 'the thread is archived');
  // Whoever writes in a talk that sleeps has woken it.
  bringBack(o, id);
}

/** The news of a task leaves the words of the owner to the next run while it works. For the engine it is `hearsOwner`. */
const LEAVES_THEM = "(link IS 'report' AND state = 'running')";
/**
 * The run that will read what the owner has sent: the one that is there, else a new one. Beside one at work that leaves
 * them the next one waits already, so that they are told which one answers.
 */
export function runFor(o: Open, threadId: string): string {
  const thread = o.db.prepare('SELECT bot, space FROM threads WHERE id = ?').get([threadId]) ?? {};
  const there = o.db
    .prepare(
      `SELECT id, state FROM runs WHERE thread_id = ? AND state IN ('queued', 'running', 'needs_owner')
         AND NOT ${LEAVES_THEM}
       ORDER BY state = 'queued' LIMIT 1`,
    )
    .get([threadId]);
  if (there !== undefined) {
    const id = text(there, 'id');
    if (there['state'] === 'queued') becomesOwners(o.db, id);
    return id;
  }

  const runId = o.newId('run');
  o.db
    .prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
         spent_micro, generation, created_at)
       VALUES (:id, :id, :thread, :bot, :space, 'owner', 'ask', 1, 'queued', '', 'native', 0, 0, 0, :at)`,
    )
    .run({
      id: runId,
      thread: threadId,
      bot: text(thread, 'bot'),
      space: text(thread, 'space'),
      at: o.clock.now(),
    });
  writeOrigin(o.db, runId, 'owner_message');
  append(o, { type: 'run.state', threadId, payload: { runId, state: 'queued' } });
  return runId;
}
