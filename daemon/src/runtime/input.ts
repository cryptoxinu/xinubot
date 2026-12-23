import type { Labels, MessageBlock } from '@xinu/proto';
import type { StoredInput } from '../engine/run-states.ts';
import { storedInputs } from '../engine/run-states.ts';
import type { ResumedBy } from '../engine/types.ts';
import type { CanonicalMessage, ContentBlock } from '../models/types.ts';
import { NOTES } from '../prompt/volatile.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';

const PICTURES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** One line, so that a name cannot pass for more than a name. */
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').slice(0, 200);

/** A message of the owner as a model reads it, word for word. */
export function ownerContent(blocks: readonly MessageBlock[]): ContentBlock[] {
  return blocks.flatMap((b): ContentBlock[] => {
    if (b.type === 'text') return b.text === '' ? [] : [{ type: 'text', text: b.text }];
    if (b.type === 'card') return [];
    const line = `[Attached file: ${oneLine(b.name)}, ${oneLine(b.mediaType)}, ${b.size} bytes, file ${b.blob}]`;
    const text: ContentBlock = { type: 'text', text: line };
    return PICTURES.has(b.mediaType)
      ? [text, { type: 'image', blob: b.blob, mediaType: b.mediaType }]
      : [text];
  });
}
export const plainText = (content: readonly ContentBlock[]): string =>
  content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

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
    .map((m): Unread => {
      const blocks = JSON.parse(String(m['blocks'])) as MessageBlock[];
      return { id: String(m['id']), content: ownerContent(blocks), labels: ownerLabels(blocks) };
    });
  return [...notes, ...messages];
}

/** Puts more content of the user's side behind what is there: results and new words go out in one message. */
export function joined(messages: readonly CanonicalMessage[], content: ContentBlock[]): CanonicalMessage[] {
  if (content.length === 0) return [...messages];
  const last = messages.at(-1);
  if (last?.role !== 'user') return [...messages, { role: 'user', content }];
  return [...messages.slice(0, -1), { ...last, content: [...last.content, ...content] }];
}
