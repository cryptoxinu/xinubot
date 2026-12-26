import { type FSWatcher, watch } from 'node:fs';
import type { Clock } from '../../ports.ts';

/** Tells when something may have changed in a folder. It may say so too often, and may miss it. */
export type WatchFolder = (folder: string, changed: () => void) => { close(): void };

/** A burst of news is one. */
const SOON_MS = 250;

export const watchFolder: WatchFolder = (folder, changed) => {
  const own: FSWatcher = watch(folder, { persistent: false }, () => changed());
  // It is gone. The next look says so, or finds it again.
  own.on('error', () => own.close());
  return own;
};

/** Listens in the folders of what is watched, one for each watch, for as long as that is wanted. */
export class FolderEars {
  readonly #p: { clock: Clock; isWanted: (place: string) => boolean; tell: () => void; watch: WatchFolder };
  readonly #open = new Map<string, { folder: string; close(): void }>();
  #soon: { cancel(): void } | null = null;

  constructor(p: {
    clock: Clock;
    isWanted: (place: string) => boolean;
    tell: () => void;
    watch?: WatchFolder;
  }) {
    this.#p = { ...p, watch: p.watch ?? watchFolder };
  }

  close(): void {
    this.#soon?.cancel();
    this.#soon = null;
    for (const x of this.#open.values()) x.close();
    this.#open.clear();
  }

  /** Whether it had to begin. */
  follow(place: string, folder: string): boolean {
    const own = this.#open.get(place);
    if (own?.folder === folder) return false;
    own?.close();
    this.#open.delete(place);
    try {
      this.#open.set(place, { folder, close: this.#listen(place, folder) });
      return true;
    } catch {
      return false; // it is looked at again and again all the same
    }
  }
  #listen(place: string, folder: string): () => void {
    const own = this.#p.watch(folder, () => {
      if (!this.#p.isWanted(place)) {
        own.close();
        this.#open.delete(place);
      } else
        this.#soon ??= this.#p.clock.setTimer(SOON_MS, () => {
          this.#soon = null;
          this.#p.tell();
        });
    });
    return () => own.close();
  }
}
