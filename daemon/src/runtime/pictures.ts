import type { Logger } from '../log.ts';
import type { CanonicalMessage, ContentBlock } from '../models/types.ts';
import type { Redactor } from '../ports.ts';
import type { Store } from '../store/index.ts';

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
export function fileLine(f: { name?: string; mediaType: string; size?: number; blob: string }): string {
  const about = [
    ...(f.name === undefined ? [] : [oneLine(f.name)]),
    oneLine(f.mediaType),
    ...(f.size === undefined ? [] : [`${f.size} bytes`]),
  ];
  return `[Attached file: ${about.join(', ')}, file ${f.blob}]`;
}
const isLineOf = (b: ContentBlock | undefined, blob: string): boolean =>
  b?.type === 'text' && b.text.startsWith('[Attached file: ') && b.text.endsWith(`, file ${blob}]`);

export const hasPicture = (m: CanonicalMessage): boolean =>
  m.content.some((b) => isPicture(b) || (b.type === 'tool_result' && b.content.some(isPicture)));

const inside = (
  m: CanonicalMessage,
  fn: (content: readonly ContentBlock[]) => ContentBlock[],
): CanonicalMessage => ({
  ...m,
  content: fn(m.content).map((b) => (b.type === 'tool_result' ? { ...b, content: fn(b.content) } : b)),
});

/** Every picture with the line that names it right before it: those of a tool come without one. */
export function withLines(messages: readonly CanonicalMessage[], store: () => Store): CanonicalMessage[] {
  const sizeOf = (blob: string): { size?: number } => {
    const row = store().readTx((r) => r.prepare('SELECT size FROM blobs WHERE sha256 = ?').get([blob]));
    return row === undefined ? {} : { size: Number(row['size']) };
  };
  const named = (content: readonly ContentBlock[]): ContentBlock[] =>
    content.flatMap((b, i) =>
      isPicture(b) && !isLineOf(content[i - 1], b.blob)
        ? [{ type: 'text', text: fileLine({ ...b, ...sizeOf(b.blob) }) }, b]
        : [b],
    );
  return messages.map((m) => (hasPicture(m) ? inside(m, named) : m));
}

/** A message whose pictures have been seen: the note of each stands there, else the line that names it. */
export const asText = (m: CanonicalMessage, noteOf: NoteOf): CanonicalMessage =>
  inside(m, (content) =>
    content.flatMap((b, i): ContentBlock[] => {
      if (isPicture(b)) return [];
      const next = content[i + 1];
      if (next === undefined || !isPicture(next) || !isLineOf(b, next.blob)) return [b];
      const note = noteOf(next.blob);
      return [note === undefined ? b : { type: 'text', text: note }];
    }),
  );

/** For models that read no pictures, and for a request that is not the one which shows them. */
export const withoutPictures = (messages: readonly CanonicalMessage[]): CanonicalMessage[] =>
  messages.map((m) =>
    hasPicture(m)
      ? inside(m, (content) =>
          content.map((b) =>
            isPicture(b) ? { type: 'text', text: '[This model cannot see the picture.]' } : b,
          ),
        )
      : m,
  );
