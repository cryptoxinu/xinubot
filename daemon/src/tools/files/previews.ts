import { Registry } from '../../registry.ts';

/** A file that is about to be shown on a card. */
export interface ShownFile {
  name: string;
  data: Uint8Array;
}
/** Checks a file and answers the text under its name on the card, or null for none. It throws to refuse the file. */
export type FilePreview = (f: ShownFile) => Promise<string | null>;
interface Kind {
  preview: FilePreview;
  readBy?: string;
}

const kinds = new Registry<string, Kind>('file preview');

/** In `wire`. `suffix` as `.pdf`. `readBy`: the tool that reads such files, which the model is told of. */
export function registerFilePreview(suffix: string, preview: FilePreview, readBy?: string): void {
  kinds.add(suffix.toLowerCase(), { preview, ...(readBy === undefined ? {} : { readBy }) });
}
export const previewOf = (suffix: string): FilePreview | undefined =>
  kinds.get(suffix.toLowerCase())?.preview;
export const readerOf = (suffix: string): string | undefined => kinds.get(suffix.toLowerCase())?.readBy;
