import { Registry } from '../../registry.ts';

/** A file that is about to be shown on a card. */
export interface ShownFile {
  name: string;
  data: Uint8Array;
  /** The chat that it is shown in, and its space. */
  threadId: string;
  space: string;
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
/** That of the longest ending that this name has, so `.xinu-recipe.json` goes before `.json`. */
export function previewOf(name: string): FilePreview | undefined {
  const [suffix] = kinds
    .keys()
    .filter((k) => name.toLowerCase().endsWith(k))
    .sort((a, b) => b.length - a.length);
  return suffix === undefined ? undefined : kinds.get(suffix)?.preview;
}
export const readerOf = (suffix: string): string | undefined => kinds.get(suffix.toLowerCase())?.readBy;
/** Whether something here writes down what is said in a recording, though not in one of every kind. */
export const isListening = (): boolean => readerOf('.m4a') !== undefined;
