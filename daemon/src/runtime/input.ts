import type { Labels, MessageBlock } from '@xinu/proto';
import type { StoredInput } from '../engine/run-states.ts';
import { storedInputs } from '../engine/run-states.ts';
import type { ResumedBy } from '../engine/types.ts';
import type { CanonicalMessage, ContentBlock } from '../models/types.ts';
import { NOTES } from '../prompt/volatile.ts';
import type { Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { Cuttable, Span } from './fit.ts';
import { type NoteOf, asText, fileLine } from './pictures.ts';

const PICTURES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** A message of the owner as a model reads it, word for word. */
export function ownerContent(blocks: readonly MessageBlock[]): ContentBlock[] {
  return blocks.flatMap((b): ContentBlock[] => {
    if (b.type === 'text') return b.text === '' ? [] : [{ type: 'text', text: b.text }];
    if (b.type === 'card') return [];
    const text: ContentBlock = { type: 'text', text: fileLine(b) };
    return PICTURES.has(b.mediaType)
      ? [text, { type: 'image', blob: b.blob, mediaType: b.mediaType }]
      : [text];
  });
}
export const plainText = (content: readonly ContentBlock[]): string =>
  content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

/** The words of a message, with the note of a picture in its place. */
export const messageText = (blocks: readonly MessageBlock[], noteOf: NoteOf): string =>
  plainText(asText({ role: 'user', content: ownerContent(blocks) }, noteOf).content);

/** What the owner typed or spoke adds nothing. What was pasted or quoted has another author, and a file may be private. */
export function ownerLabels(blocks: readonly MessageBlock[]): Labels {
  return blocks.reduce((l, b) => {
    if (b.type === 'attachment')
      return unionLabels(l, { ...NONE, private: true, untrusted: true, privateSources: ['attachment'] });
    const others =
      b.type === 'text' &&
      (b.inputKind === 'pasted' || b.inputKind === 'quoted' || (b.ranges ?? []).length > 0);
    return others ? unionLabels(l, { ...NONE, untrusted: true }) : l;
  }, NONE);
}

export interface Unread {
  /** The message of the owner, or a name for a stored input. */
  id: string;
  content: ContentBlock[];
  labels: Labels;
}

/** What ended the wait is told by the call that waited. */
const TOLD_BY: Readonly<Partial<Record<StoredInput['kind'], readonly ResumedBy[]>>> = {
  ...{ child: ['child'], draft: ['draft'], decision: ['decision', 'expired'] },
};

function noteOf(r: Pick<Tx, 'prepare'>, i: StoredInput, by: ResumedBy | undefined): string | null {
  if (by !== undefined && TOLD_BY[i.kind]?.includes(by) === true) return null;
  if (i.kind === 'child') return `${NOTES}: a helper has ended its task (${i.runId}): ${i.state}.`;
  if (i.kind === 'action_result') {
    const a = r.prepare('SELECT tool, operation FROM actions WHERE id = ?').get([i.actionId]);
    return `${NOTES}: an earlier action (${String(a?.['tool'])}.${String(a?.['operation'])}) is now ${i.state}.`;
  }
  return null;
}

/** What waits to be read by this run, oldest first. Nothing is marked. */
export function unread(
  r: Pick<Tx, 'prepare'>,
  run: { id: string; threadId: string },
  by: ResumedBy | undefined,
): Unread[] {
  const notes = storedInputs(r, run.id).flatMap((i): Unread[] => {
    const text = noteOf(r, i, by);
    if (text === null) return [];
    return [{ id: JSON.stringify(i), content: [{ type: 'text', text }], labels: NONE }];
  });
  const messages = r
    .prepare(
      `SELECT id, blocks FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IS NULL ORDER BY id`,
    )
    .all([run.threadId])
    .map(ownerMessage);
  return [...notes, ...messages];
}

/**
 * What the owner wrote and no model has ever read, because the run was stopped or failed before. The next run of the
 * owner begins with it, unless it was told to be too long. `from`: what is older stands in the notes of the session.
 */
export function neverShown(
  r: Pick<Tx, 'prepare'>,
  o: { threadId: string; runId: string; from: number },
): Unread[] {
  return r
    .prepare(
      `SELECT m.id, m.blocks FROM events e JOIN messages m ON m.id = json_extract(e.payload, '$.message.id')
       WHERE e.thread_id = ?1 AND e.type = 'message.created' AND m.role = 'owner' AND m.run_id <> ?2
         AND m.created_at >= ?3 AND e.seq > (
           SELECT ifnull(max(x.input_seq), 0) FROM runs x WHERE x.thread_id = ?1 AND EXISTS (
             SELECT 1 FROM steps s WHERE s.run_id = x.id AND s.kind = 'model' AND s.result_blob IS NOT NULL)
             OR x.thread_id = ?1 AND x.state = 'failed' AND x.state_reason = 'context_too_long')
       ORDER BY e.seq`,
    )
    .all([o.threadId, o.runId, o.from])
    .map(ownerMessage);
}
function ownerMessage(m: Record<string, unknown>): Unread {
  const blocks = JSON.parse(String(m['blocks'])) as MessageBlock[];
  return { id: String(m['id']), content: ownerContent(blocks), labels: ownerLabels(blocks) };
}

/**
 * Which parts of the texts of this thread may be cut: what was pasted or quoted, and all that is no message of the
 * owner. The messages are read when the first text is asked about, as that is rare.
 */
export function strangers(store: () => Store, threadId: string): Cuttable {
  let known: Map<string, Span[]> | null = null;
  const read = (): Map<string, Span[]> => {
    const rows = store().readTx((r) =>
      r.prepare("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'owner'").all([threadId]),
    );
    const found = new Map<string, Span[]>();
    const size = (spans: readonly Span[]): number => spans.reduce((n, s) => n + s.end - s.start, 0);
    const note = (text: string, spans: Span[]): void => {
      const there = found.get(text);
      if (there === undefined || size(spans) < size(there)) found.set(text, spans);
    };
    for (const row of rows)
      for (const b of JSON.parse(String(row['blocks'])) as MessageBlock[])
        for (const c of ownerContent([b]))
          if (c.type === 'text') note(c.text, b.type === 'text' ? pastedIn(b) : []);
    return found;
  };
  return (text) => (known ??= read()).get(text) ?? [{ start: 0, end: text.length }];
}
/** What another hand wrote in a text of the owner, in its order and without overlaps. */
function pastedIn({ text, inputKind, ranges = [] }: Extract<MessageBlock, { type: 'text' }>): Span[] {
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

/** Puts more content of the user's side behind what is there: results and new words go out in one message. */
export function joined(messages: readonly CanonicalMessage[], content: ContentBlock[]): CanonicalMessage[] {
  if (content.length === 0) return [...messages];
  const last = messages.at(-1);
  if (last?.role !== 'user') return [...messages, { role: 'user', content }];
  return [...messages.slice(0, -1), { ...last, content: [...last.content, ...content] }];
}
