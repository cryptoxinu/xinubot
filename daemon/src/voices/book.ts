import type { HomeRepo } from '../bots/home-repo.ts';
import type { Reader } from '../engine/rows.ts';
import { readVoices, shippedVoices, type Wrong } from './load.ts';
import type { VoiceSet } from './types.ts';

interface Read {
  commit: string | null;
  set: VoiceSet;
  wrong: Wrong[];
}
/** The voices in force, read once for each commit of `home/`. */
export class VoiceBook {
  readonly #home: () => HomeRepo;
  readonly #shipped = shippedVoices();
  #read: Read | null = null;

  constructor(home: () => HomeRepo) {
    this.#home = home;
  }

  #now(r: Reader): Read {
    const view = this.#home().view(r);
    const commit = view?.commit ?? null;
    if (this.#read === null || this.#read.commit !== commit)
      this.#read = { commit, ...readVoices(view, this.#shipped, this.#read?.set ?? null) };
    return this.#read;
  }
  voices(r: Reader): VoiceSet {
    return this.#now(r).set;
  }
  /** The files that cannot be used; what was last good stays in use in their place. */
  wrong(r: Reader): Wrong[] {
    return this.#now(r).wrong;
  }
}
