import type { HomeFile } from './home-repo.ts';
import type { Tx } from '../store/index.ts';

/** A text of `home/` whose values the vault holds, sealed and not written yet. */
export interface SealedFile {
  path: string;
  /** The text with a stand-in for each value. */
  text: string;
  /** Whether something was taken out of it. */
  holds: boolean;
  /**
   * Another version of the same file, without the values that this one held, and without any other that is recognised.
   * `own`: it stands in a commit of the owner's, so another value stays in it, as the vault does not have that one.
   */
  cleaned(text: string, own?: boolean): string;
}
/** What the gateway does for the files of the owner: the vault's intake, as for a message (R-311). */
export interface FileWords {
  take(file: { path: string; text: string }): Promise<SealedFile>;
  /** The transaction did not commit. */
  undo(f: SealedFile | undefined): Promise<void>;
  /** Writes the items and one quiet line with "Undo". `stays`: an older commit still holds the value. */
  write(t: Tx, f: SealedFile | undefined, o?: { stays?: boolean }): void;
}
declare module '../host.ts' {
  interface PortMap {
    fileWords: FileWords;
  }
}

/** The file as it is written, with what was sealed of it. */
export const asSealed = (f: HomeFile, sealed: SealedFile | undefined): HomeFile =>
  sealed === undefined ? f : { ...f, text: sealed.text };
