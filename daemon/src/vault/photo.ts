import type { Json, JsonObject, MessageBlock } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import { NOTE_CHARS } from '../pictures/note.ts';
import { headOf } from '../tools/cut.ts';
import { chip, standIn } from './chip.ts';

/** A photo that lies in a message of the owner. */
export interface PhotoPlace {
  messageId: string;
  blob: string;
}

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether the photo is still there. The owner can have taken it out from another device. */
export const hasPhoto = (blocks: readonly MessageBlock[], blob: string): boolean =>
  blocks.some((b) => b.type === 'attachment' && b.blob === blob);

/** Shorter than this, what was read off a photo can be any word of a talk, and only its values are looked for. */
const READ_CHARS = 12;
/** What code has read off a photo and written down, as it stands whole and as a bot was told of it. */
export function readOff(r: Pick<Tx, 'prepare'>, blob: string): string[] {
  const texts = r
    .prepare('SELECT text FROM blob_notes WHERE blob = ?')
    .all([blob])
    .map((x) => String(x['text'] ?? ''));
  return [...new Set(texts.flatMap((text) => [text, headOf(text, NOTE_CHARS)]))].filter(
    (text) => text.trim().length >= READ_CHARS,
  );
}

/**
 * Takes a photo out of the owner's message, in the transaction that keeps what stood on it (R-705): its item stands there
 * instead, in the message and in what was told of it. The bytes are erased with the commit, unless another message has
 * the same photo. What was written down about the picture goes with them, at the next look of its own part.
 */
export function takeOutPhoto(
  t: Tx,
  o: PhotoPlace & { item: string; blocks: readonly MessageBlock[]; blobs: Pick<BlobStore, 'dropNow'> },
): void {
  const { messageId, blob, item, blocks } = o;
  const its = chip(t, item);
  if (its === null) throw new XinuError('tool_failed', 'nothing was kept');
  const text = standIn(its.kind, its.title, its.hint);
  const words: MessageBlock = {
    ...{ type: 'text', text, inputKind: 'typed' },
    ranges: [{ start: 0, end: text.length, kind: 'vault', item }],
  };
  const isPhoto = (b: MessageBlock): boolean => b.type === 'attachment' && b.blob === blob;
  t.rewriteMessage(
    messageId,
    blocks.map((b) => (isPhoto(b) ? words : b)),
  );
  // The events that told of the message, for an app that starts anew and reads them.
  const without = (v: Json): Json => {
    if (Array.isArray(v)) return v.map(without);
    if (!isObject(v)) return v;
    if (v['type'] === 'attachment' && v['blob'] === blob) return words as unknown as JsonObject;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, without(x)]));
  };
  t.rewriteEvents(blob, (payload) =>
    JSON.stringify(payload).includes(messageId) ? without(payload) : payload,
  );
  for (const b of blocks) if (isPhoto(b)) o.blobs.dropNow(t, blob);
}

/** The line that offered it is done. */
export function endPhotoNotice(t: Tx, { messageId, blob }: PhotoPlace, deviceId: string): void {
  const open = t
    .prepare(
      `SELECT id FROM cards WHERE kind = 'notice' AND state = 'open'
         AND json_extract(body, '$.opens.place') = 'vault_photo'
         AND json_extract(body, '$.opens.values.blob') = ? AND json_extract(body, '$.opens.values.message') = ?`,
    )
    .all([blob, messageId]);
  for (const { id } of open) t.updateCard(String(id), { state: 'resolved', resolvedBy: deviceId });
}
