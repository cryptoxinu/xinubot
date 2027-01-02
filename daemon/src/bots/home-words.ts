import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Store, Tx } from '../store/index.ts';
import { filesIn, isFromDisk } from './file-proposals.ts';
import { requirePath } from './home-paths.ts';
import type { Home, HomeFile } from './home-repo.ts';
import type { ProposalQueue } from './proposals.ts';

/** Other words in a file, null for one in which nothing is to change. */
export type Reword = (text: string) => string | null;

export interface HomeWords {
  /** The text of one file in force, and in each proposal that waits. */
  texts(r: Reader, path: string): string[];
  /**
   * Changes the words of one file where the daemon keeps them: in force, and in what waits for the owner's yes. False
   * when they stand in neither. `onDisk` follows after the commit.
   */
  reword(t: Tx, path: string, deviceId: string, change: Reword): boolean;
  onDisk(path: string, change: Reword): void;
}
declare module '../host.ts' {
  interface PortMap {
    homeWords: HomeWords;
  }
}

export const homeWords = (o: {
  store: () => Store;
  home: Home;
  proposals: ProposalQueue;
  again: (t: Tx, file: HomeFile, kept: boolean) => void;
}): HomeWords => ({
  texts(r, path) {
    const waiting = o.proposals.openOn(r, [path]).flatMap(filesIn);
    return [
      o.home.view(r)?.read(path) ?? null,
      ...waiting.filter((f) => f.path === path).map((f) => f.text),
    ].filter((text) => text !== null);
  },
  reword(t, path, deviceId, change) {
    requirePath(path);
    const waiting = o.proposals.openOn(t, [path]).flatMap((p) => {
      const text = filesIn(p).find((f) => f.path === path)?.text;
      const other = text == null ? null : change(text);
      return other === null ? [] : [{ p, other }];
    });
    // One that waits is asked anew with the other words. What a bot proposed is the bot's to propose again.
    for (const { p } of waiting) o.proposals.lapse(t, p.id);
    const now = o.home.view(t)?.read(path) ?? null;
    const text = now === null ? null : change(now);
    if (text !== null)
      o.home.commitIn(t, {
        ...{ verb: 'edit', files: [{ path, text }], origin: 'owner' },
        actor: { kind: 'owner', deviceId },
      });
    for (const { p, other } of waiting)
      if (isFromDisk(p)) o.again(t, { path, text: other }, (p.change as { kept?: Json }).kept === true);
    return text !== null || waiting.length > 0;
  },
  onDisk(path, change) {
    try {
      const now = o.home.onDisk(path);
      const text = now === null ? null : change(now);
      if (now !== null && text !== null) o.home.reword({ path, text: now }, text);
    } catch (e) {
      // A link, or no text: the next look says so.
      if (!(e instanceof XinuError)) throw e;
    }
  },
});
