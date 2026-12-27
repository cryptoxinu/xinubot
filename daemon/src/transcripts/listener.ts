import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import type { Clock } from '../ports.ts';
import { type Line, clockOf } from './timed-text.ts';

/** Of the recogniser in one go. Between two pieces it can be stopped, and says how far it is. */
const PIECE_MS = 5 * 60_000;
/** What ends so near the end of a piece may have been cut off, so it is heard again at the beginning of the next one. */
const EDGE_MS = 1500;
/** A longer recording is written down so far and no further. */
export const LONGEST_MS = 3 * 60 * 60_000;
/** After this no new piece begins: what is there is given, and the next call goes on. */
const ENOUGH_MS = 10 * 60_000;

export interface Order {
  /** The recording, as one of the blobs. */
  blob: string;
  /** In thousandths of a second. */
  from: number;
  /** As many signs as whoever asks has room for. */
  most: number;
  language?: string;
  load?: true;
  /** Fires when nothing new may begin. */
  stopping: AbortSignal;
  progress(line: string): void;
}
export interface Said {
  state: 'heard' | 'no_model' | 'no_language';
  language: string;
  lines: Line[];
  length: number;
  /** From where to go on. */
  next?: number;
}

/**
 * Has recordings written down by the recogniser of this Mac, piece by piece and only as far as somebody wants to read. One
 * at a time: the pieces of two of them would hold each other up. The recording goes to nobody else (W37).
 */
export class Listener {
  readonly #p: { helper: () => Helper; clock: Clock };
  #last: Promise<unknown> = Promise.resolve();

  constructor(p: { helper: () => Helper; clock: Clock }) {
    this.#p = p;
  }

  async listen(o: Order): Promise<Said> {
    const { clock } = this.#p;
    const until = clock.elapsed() + ENOUGH_MS;
    const lines: Line[] = [];
    let [at, size] = [o.from, 0];
    for (;;) {
      const got = await this.#piece(o, at);
      const { state, language, length } = got;
      if (state !== 'heard') return { state, language, lines, length };
      const end = Math.min(length, LONGEST_MS);
      const { heard, next } = whole(got.lines, at, end);
      lines.push(...heard);
      size += heard.reduce((sum, l) => sum + l.text.length, 0);
      at = next;
      if (at >= end) return { state, language, lines, length };
      if (size >= o.most || clock.elapsed() >= until) return { state, language, lines, length, next: at };
      o.progress(`Listening: ${clockOf(at)} of ${clockOf(end)}`);
    }
  }

  #piece(o: Order, from: number) {
    const turn = this.#last.then(() => {
      if (o.stopping.aborted) throw new XinuError('tool_failed', 'it was stopped');
      return this.#p.helper().call('media.hear', {
        ...{ blob: o.blob, from, most: PIECE_MS },
        ...(o.language === undefined ? {} : { language: o.language }),
        ...(o.load === true ? { load: true } : {}),
      });
    });
    this.#last = turn.catch(() => undefined);
    return turn;
  }
}

/** Without a line that the end of the piece may have cut off, unless that one is most of it. */
function whole(
  lines: readonly { at: number; end: number; text: string }[],
  from: number,
  end: number,
): { heard: Line[]; next: number } {
  const edge = from + PIECE_MS;
  const last = lines.at(-1);
  const isCut =
    edge < end && last !== undefined && last.end > edge - EDGE_MS && last.at > from + PIECE_MS / 2;
  return {
    heard: (isCut ? lines.slice(0, -1) : lines).map(({ at, text }) => ({ at, text })),
    next: isCut ? last.at : Math.min(edge, end),
  };
}
