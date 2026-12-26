import type { Pace, PaceWord } from '../web/egress/proxy.ts';

const MINUTE = 60_000;
/** A heavy page opens some 100 connections to some 50 hosts. Ten of them opened at once stay below both. */
export const MOST_TRIES = 1200;
export const MOST_HOSTS = 600;
/** An hour of a video call sends about 1.5 GB, and nothing that one person does in a browser sends more. */
export const MOST_SENT = 2_000_000_000;
const SENT_MINUTES = 60;

/** Which of the three it was. */
export type PaceLimit = 'tries' | 'hosts' | 'sent';

export interface PaceParts {
  clock: { elapsed(): number };
  /** Outlives the daemon. */
  kept: { isHeld: boolean };
  /** It has just become too much. The owner gets one notice. */
  onOver(limit: PaceLimit): void;
}

/**
 * How much the bot's Mac may do on the internet in a time: far above what a browser of one person does, so whoever passes it
 * is no browser. Its way out is closed then until the owner lets it go on. It counts on from one credential to the next.
 */
export class WayPace implements Pace {
  readonly #p: PaceParts;
  #tries: number[] = [];
  /** When each host was tried last, the oldest first. */
  readonly #hosts = new Map<string, number>();
  /** Bytes by the minute in which they went out. */
  readonly #sent = new Map<number, number>();
  #isHeld: boolean | null = null;

  constructor(p: PaceParts) {
    this.#p = p;
  }

  get isHeld(): boolean {
    return (this.#isHeld ??= this.#p.kept.isHeld);
  }

  tries(host: string): PaceWord {
    if (this.isHeld) return 'held';
    const now = this.#p.clock.elapsed();
    const from = now - MINUTE;
    const old = this.#tries.findIndex((at) => at > from);
    this.#tries = old === -1 ? [] : this.#tries.slice(old);
    this.#tries.push(now);
    // Set anew it stands last.
    this.#hosts.delete(host);
    this.#hosts.set(host, now);
    for (const [name, at] of this.#hosts) {
      if (at > from) break;
      this.#hosts.delete(name);
    }
    if (this.#tries.length > MOST_TRIES) return this.#over('tries');
    return this.#hosts.size > MOST_HOSTS ? this.#over('hosts') : 'goes';
  }

  sent(bytes: number): PaceWord {
    if (this.isHeld) return 'held';
    const minute = Math.floor(this.#p.clock.elapsed() / MINUTE);
    this.#sent.set(minute, (this.#sent.get(minute) ?? 0) + bytes);
    let all = 0;
    for (const [at, count] of this.#sent) {
      if (at <= minute - SENT_MINUTES) this.#sent.delete(at);
      else all += count;
    }
    return all > MOST_SENT ? this.#over('sent') : 'goes';
  }

  /** The owner lets it go on, and it is counted from the beginning. */
  goOn(): void {
    this.#forget();
    this.#isHeld = false;
  }

  #over(limit: PaceLimit): PaceWord {
    this.#isHeld = true;
    this.#forget();
    this.#p.onOver(limit);
    return 'over';
  }
  #forget(): void {
    this.#tries = [];
    this.#hosts.clear();
    this.#sent.clear();
  }
}
