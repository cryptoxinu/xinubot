import type { Labels, MessageBlock } from '@xinu/proto';
import { storedInputs, type StoredInput } from '../engine/run-states.ts';
import type { ResumedBy, Run } from '../engine/types.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { whereabouts } from '../tools/files/attachments.ts';
import { NONE } from '../tools/labels.ts';
import {
  type Entry,
  type Part,
  type Span,
  labelsOfParts,
  noted,
  part,
  plainText,
  textPart,
  textsOf,
} from './history.ts';
import { fileLine } from './pictures.ts';

type Reader = Pick<Tx, 'prepare'>;
const PICTURES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const FILE: Labels = { ...NONE, private: true, untrusted: true, privateSources: ['attachment'] };

/**
 * A stored message as parts, word for word. What the owner typed or spoke has no labels. What was pasted or quoted has
 * another author, and a file may be private.
 */
export function messageParts(
  blocks: readonly MessageBlock[],
  kind: 'owner' | 'task' = 'owner',
  about: Labels = NONE,
): Part[] {
  return blocks.flatMap((b): Part[] => {
    if (b.type === 'card') return [];
    if (b.type === 'text') {
      const strange = strangeIn(b);
      const labels = strange.length === 0 ? about : unionLabels(about, { ...NONE, untrusted: true });
      return b.text === '' ? [] : [textPart(kind, b.text, labels, strange)];
    }
    const labels = unionLabels(about, FILE);
    const line = textPart('file', fileLine({ ...b, where: whereabouts(b) }), labels);
    return PICTURES.has(b.mediaType)
      ? [line, part('file', { type: 'image', blob: b.blob, mediaType: b.mediaType }, labels)]
      : [line];
  });
}

/** What another hand wrote in a text of the owner, in its order and without overlaps. */
function strangeIn({ text, inputKind, ranges = [] }: Extract<MessageBlock, { type: 'text' }>): Span[] {
  if (inputKind === 'pasted' || inputKind === 'quoted') return [{ start: 0, end: text.length }];
  const spans: Span[] = [];
  let at = 0;
  for (const r of ranges.toSorted((a, b) => a.start - b.start)) {
    const start = Math.max(at, r.start);
    const end = Math.min(text.length, r.end);
    if (end <= start) continue;
    spans.push({ start, end });
    at = end;
  }
  return spans;
}

export interface Unread {
  /** The message of the owner, or a name for a stored input. */
  id: string;
  parts: Part[];
}

/** What ended the wait is told by the call that waited. */
const TOLD_BY: Readonly<Partial<Record<StoredInput['kind'], readonly ResumedBy[]>>> = {
  ...{ child: ['child'], draft: ['draft'], decision: ['decision', 'expired'] },
};

function newsOf(r: Reader, i: StoredInput, by: ResumedBy | undefined): string | null {
  if (by !== undefined && TOLD_BY[i.kind]?.includes(by) === true) return null;
  if (i.kind === 'child') return `: a helper has ended its task (${i.runId}): ${i.state}.`;
  if (i.kind === 'action_result') {
    const a = r.prepare('SELECT tool, operation FROM actions WHERE id = ?').get([i.actionId]);
    return `: an earlier action (${String(a?.['tool'])}.${String(a?.['operation'])}) is now ${i.state}.`;
  }
  return null;
}

const blocksOf = (row: Record<string, unknown>): MessageBlock[] =>
  JSON.parse(String(row['blocks'])) as MessageBlock[];

/** The last event that a run has read. */
export const readTo = (r: Reader, runId: string): number =>
  Number(r.prepare('SELECT input_seq FROM runs WHERE id = ?').get([runId])?.['input_seq'] ?? 0);

/** What waits to be read by this run, oldest first. Nothing is marked. */
export function unread(
  r: Reader,
  run: { id: string; threadId: string },
  by: ResumedBy | undefined,
): Unread[] {
  const news = storedInputs(r, run.id).flatMap((i): Unread[] => {
    const text = newsOf(r, i, by);
    return text === null ? [] : [{ id: JSON.stringify(i), parts: [noted('told', text, NONE)] }];
  });
  const messages = r
    .prepare(
      `SELECT id, blocks FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL ORDER BY id`,
    )
    .all([run.threadId])
    .map((m) => ({ id: String(m['id']), parts: messageParts(blocksOf(m)) }));
  return [...news, ...messages];
}

/** Why a run ended whose owner said that it should. */
const STOPS: ReadonlySet<string> = new Set(['owner', 'pause', 'parent', 'held']);
/** The owner has stopped it, also when an effect of it is still in doubt. */
export const wasStopped = (r: { state: unknown; reason: unknown }): boolean =>
  r.state === 'cancelled' || (r.state === 'outcome_unknown' && STOPS.has(String(r.reason)));

const OVER =
  ': the owner stopped the work before this message, so it is over. Do not take it up again unless they ask for it.';
const UNHEARD =
  ': the owner wrote the following, and then stopped it before you had read it. It is over. Do nothing about it unless they ask for it.';
/** What the owner wrote and stopped before any model had read it: it is told, and is no input. */
const unheard = (parts: readonly Part[]): Part =>
  noted('stopped', `${UNHEARD}\n${plainText(parts.map((p) => p.block))}`, labelsOfParts(parts));
/** The words in such notes. */
export const stoppedWords = (e: Entry): string[] =>
  textsOf(e, 'stopped').flatMap((s) => (s.includes(UNHEARD) ? [s.slice(s.indexOf('\n') + 1)] : []));
export const stoppedNote = (): Part => noted('stopped', OVER, NONE);

/**
 * What the owner wrote after `after` that a run has taken and no model has read, because the run ended first. The next
 * one begins with it, oldest first. The word that stopped a run is no message to a model; what the run had taken in is
 * told as stopped. A message that was refused as too long does not come back, and neither does what was refused with it.
 */
export function leftOver(r: Reader, o: { threadId: string; after: number }): Part[] {
  const rows = r
    .prepare(
      `SELECT m.blocks, r.state, r.state_reason, json_extract(e.payload, '$.message.runId') IS NOT NULL AS stops
       FROM events e JOIN messages m ON m.id = json_extract(e.payload, '$.message.id') JOIN runs r ON r.id = m.run_id
       WHERE e.thread_id = ? AND e.type = 'message.created' AND e.seq > ? AND m.role = 'owner' ORDER BY e.seq DESC`,
    )
    .all([o.threadId, o.after]);
  const found: Part[][] = [];
  for (const row of rows) {
    const [state, reason] = [row['state'], row['state_reason']];
    if (row['stops'] === 1) continue;
    if (state === 'failed' && reason === 'context_too_long') break;
    const parts = messageParts(blocksOf(row));
    if (parts.length > 0) found.push(wasStopped({ state, reason }) ? [unheard(parts)] : parts);
  }
  return found.reverse().flat();
}

/** What the run above has read, also before a reset of its thread: a child was told what to do by it. */
export function labelsAbove(r: Reader, { parentId }: Pick<Run, 'parentId'>): Labels {
  if (parentId === undefined) return NONE;
  return r
    .prepare(
      `SELECT labels FROM steps WHERE run_id = ?1
       UNION SELECT t.labels FROM runs r JOIN threads t ON t.id = r.thread_id WHERE r.id = ?1`,
    )
    .all([parentId])
    .map((s) => JSON.parse(String(s['labels'])) as Labels)
    .reduce(unionLabels, NONE);
}

/** What a run of an automation or of another bot is asked to do: the messages that were written for it. */
export function taskOf(r: Reader, run: Pick<Run, 'id' | 'parentId'>): Part[] {
  const about = labelsAbove(r, run);
  return r
    .prepare(
      `SELECT blocks, origin FROM messages
       WHERE run_id = ? AND role IN ('system', 'peer') AND source IN ('automation', 'bot') ORDER BY id`,
    )
    .all([run.id])
    .flatMap((m) => {
      const untrusted = m['origin'] === 'untrusted' || m['origin'] === 'imported';
      return messageParts(blocksOf(m), 'task', unionLabels(about, { ...NONE, untrusted }));
    });
}

/** The newest messages that a purge has left are all that there is to tell of a conversation whose steps are gone. */
const ROWS = 200;
/**
 * What was said in a thread, from its rows: after a purge has taken the steps. `about`: the labels that the bot's words
 * may have. It leaves out what `leftOver` leaves out, and what no model has read.
 */
export function entriesFromRows(
  r: Reader,
  o: { threadId: string; after: number; upTo: number; about: Labels },
): Entry[] {
  return r
    .prepare(
      `SELECT m.role, m.blocks, m.run_id, m.created_at, r.state, r.state_reason
       FROM events e JOIN messages m ON m.id = json_extract(e.payload, '$.message.id') JOIN runs r ON r.id = m.run_id
       WHERE e.thread_id = ? AND e.type = 'message.created' AND e.seq > ? AND (e.seq <= ? OR m.role = 'bot')
         AND (m.role = 'bot' OR m.role = 'owner' AND json_extract(e.payload, '$.message.runId') IS NULL)
         AND NOT (r.state = 'failed' AND r.state_reason = 'context_too_long' AND NOT EXISTS (
           SELECT 1 FROM steps s WHERE s.run_id = r.id AND s.session_id IS NOT NULL))
       ORDER BY e.seq DESC LIMIT ${ROWS}`,
    )
    .all([o.threadId, o.after, o.upTo])
    .reverse()
    .flatMap((m): Entry[] => {
      const isBot = m['role'] === 'bot';
      const parts = isBot
        ? blocksOf(m).flatMap((b) =>
            b.type === 'text' && b.text !== '' ? [textPart('bot', b.text, o.about)] : [],
          )
        : messageParts(blocksOf(m));
      if (parts.length === 0) return [];
      return [
        {
          ...{ role: isBot ? 'assistant' : 'user', parts },
          ...{ at: Number(m['created_at']), run: String(m['run_id']) },
          ...(wasStopped({ state: m['state'], reason: m['state_reason'] }) ? { stopped: true } : {}),
        },
      ];
    });
}
