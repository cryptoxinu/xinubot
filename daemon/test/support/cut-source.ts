import { registerHooks } from 'node:module';

/** One place in the source of the daemon, and what stands there instead while a fault is planted. */
export interface Cut {
  /** Below `daemon/src/`. */
  file: string;
  from: string;
  to: string;
}
export const cuts = (...c: Cut[]): readonly Cut[] => c;

/** Changes the source on its way into the runtime, and never a file. For a program that is loaded before the daemon. */
export function cutSource(all: readonly Cut[]): void {
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      const mine = all.filter(({ file }) => url.endsWith(`/daemon/src/${file}`));
      if (mine.length === 0) return loaded;
      let source = Buffer.from(loaded.source as Uint8Array).toString();
      for (const { file, from, to } of mine) {
        // Code that has moved on since makes the plant fail, and not pass unseen.
        if (source.split(from).length !== 2) throw new Error(`the plant no longer fits ${file}`);
        source = source.replace(from, () => to);
      }
      return { ...loaded, source };
    },
  });
}
