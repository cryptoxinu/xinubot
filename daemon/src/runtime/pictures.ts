import type { Logger } from '../log.ts';
import type { ContentBlock } from '../models/types.ts';
import type { Redactor } from '../ports.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { type Entry, type Part, type PartKind, part, withoutState } from './history.ts';

/** What stands in the place of a picture once a model has seen it. L48's `Pictures` has more. */
export interface PictureNotes {
  attachmentNote(blob: string): string;
}
declare module '../host.ts' {
  interface PortMap {
    /** L48. Without it, or while there is no note, the line that names the file stays. */
    pictures: PictureNotes;
  }
}
/** The note of a picture; undefined while there is none. */
export type NoteOf = (blob: string) => string | undefined;

export function noteReader(p: {
  log: () => Logger;
  redactor: () => Redactor;
  pictures: () => PictureNotes | null;
}): NoteOf {
  return (blob) => {
    try {
      const note = p.pictures()?.attachmentNote(blob).trim() ?? '';
      // It goes to the disk with the step.
      return note === '' ? undefined : p.redactor().redact(note, 'store').text;
    } catch (e) {
      p.log().error('runtime.picture', e, { blob });
      return undefined;
    }
  };
}

type Picture = Extract<ContentBlock, { type: 'image' }>;
/** One line, so that a name cannot pass for more than a name. */
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').slice(0, 200);
const isPicture = (b: ContentBlock): b is Picture => b.type === 'image';

/** The line that stands for a file among the messages. */
export function fileLine(f: {
  name?: string;
  mediaType: string;
  size?: number;
  blob: string;
  /** Where the tools find it, and that nothing has read it when no tool can. */
  where?: string;
}): string {
  const about = [
    ...(f.name === undefined ? [] : [oneLine(f.name)]),
    oneLine(f.mediaType),
    ...(f.size === undefined ? [] : [`${f.size} bytes`]),
    ...(f.where === undefined ? [] : [f.where]),
  ];
  return `[Attached file: ${about.join(', ')}, file ${f.blob}]`;
}
const isLineOf = (b: ContentBlock | undefined, blob: string): boolean =>
  b?.type === 'text' && b.text.startsWith('[Attached file: ') && b.text.endsWith(`, file ${blob}]`);

const holds = (p: Part): boolean =>
  isPicture(p.block) || (p.block.type === 'tool_result' && p.block.content.some(isPicture));
export const hasPicture = (e: Entry): boolean => e.parts.some(holds);

/**
 * Changes the blocks of the user's side and those inside each result. What a block becomes keeps its labels, and it is
 * of the kind `as` when somebody else wrote it than what stood there.
 */
function inside(
  e: Entry,
  fn: (b: ContentBlock, next?: ContentBlock, before?: ContentBlock) => ContentBlock[],
  as?: PartKind,
): Entry {
  const parts = e.parts.flatMap((p, i): Part[] => {
    if (p.block.type === 'tool_result') {
      const { content } = p.block;
      const now = content.flatMap((b, k) => fn(b, content[k + 1], content[k - 1]));
      return [part(p.kind, { ...p.block, content: now }, p.labels, p.strange)];
    }
    const now = fn(p.block, e.parts[i + 1]?.block, e.parts[i - 1]?.block);
    return now.map((b) => (b === p.block ? p : part(as ?? p.kind, b, p.labels)));
  });
  return { ...e, parts };
}

/** Every picture with the line that names it right before it: those of a tool come without one. */
export function withLines(entries: readonly Entry[], store: () => Store): Entry[] {
  const sizeOf = (blob: string): { size?: number } => {
    const row = store().readTx((r) => r.prepare('SELECT size FROM blobs WHERE sha256 = ?').get([blob]));
    return row === undefined ? {} : { size: Number(row['size']) };
  };
  return entries.map((e) =>
    hasPicture(e)
      ? inside(e, (b, _next, before) =>
          isPicture(b) && !isLineOf(before, b.blob)
            ? [{ type: 'text', text: fileLine({ ...b, ...sizeOf(b.blob) }) }, b]
            : [b],
        )
      : e,
  );
}

/** An entry whose pictures have been seen: the note of each stands there, else the line that names it. */
export const asText = (e: Entry, noteOf: NoteOf): Entry =>
  hasPicture(e)
    ? inside(
        e,
        (b, next) => {
          if (isPicture(b)) return [];
          if (next === undefined || !isPicture(next) || !isLineOf(b, next.blob)) return [b];
          const note = noteOf(next.blob);
          return [note === undefined ? b : { type: 'text', text: note }];
        },
        'described',
      )
    : e;

/**
 * A picture goes out until a model has answered, which is once when nothing fails (R-183). From then on its text stands
 * there. The answers after it lose their provider state, as what came before them reads otherwise now.
 */
export function seenOnce(entries: readonly Entry[], noteOf: NoteOf): Entry[] {
  const first = entries.findIndex((e) => e.seen === true && hasPicture(e));
  if (first < 0) return [...entries];
  return entries.map((e, i) => (i < first ? e : withoutState(e.seen === true ? asText(e, noteOf) : e)));
}

/** For models that read no pictures, and for a request that is not the one which shows them. */
export const withoutPictures = (entries: readonly Entry[]): Entry[] =>
  entries.map((e) =>
    hasPicture(e)
      ? inside(e, (b) =>
          isPicture(b) ? [{ type: 'text', text: '[This model cannot see the picture.]' }] : [b],
        )
      : e,
  );

/** Reads a blob's whole contents as base64, or null if it is gone. */
export async function blobAsBase64(blobs: BlobStore, sha256: string): Promise<{ base64: string } | null> {
  try {
    const chunks: Uint8Array[] = [];
    for await (const chunk of blobs.open(sha256)) chunks.push(chunk);
    return { base64: Buffer.concat(chunks).toString('base64') };
  } catch {
    return null;
  }
}
