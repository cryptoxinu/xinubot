import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Before, Found } from '../recognise.ts';
import { MOST_AFTER, suspect } from '../suspect.ts';
import { tokens } from '../text.ts';
import type { VaultReader } from './child.ts';
import { held } from './hold.ts';
import { marks } from './marks.ts';
import { MOST_PIECES, moved, pieces } from './pieces.ts';

/** So long a message waits for the reader (rule 27). */
export const WAIT_MS = 2_000;

interface Place {
  start: number;
  end: number;
}
export interface LookInput {
  /** The text of each block, `''` for one that has none. */
  texts: readonly string[];
  /** What code found in it. */
  found: readonly (readonly Found[])[];
  /** Codes of a sign-in: out already, and not kept. */
  codes: readonly (readonly Place[])[];
  /** What the owner's message before this one leaves open for code. */
  open?: Before;
  /** What was said just before, in its own words. */
  said?: string;
  /** A run goes on with these words at once and cannot begin again, so less stays back when the reader is late. */
  isAnswer?: boolean;
}

/** What the reader added, by block. Null: it gave no answer. */
export type Added = Found[][] | null;
export type Look =
  | { how: 'read'; more: Found[][] }
  /** It still reads. Until then `hold` stays back from every model. */
  | { how: 'late'; hold: Place[][]; answer: Promise<Added> }
  /** Nobody reads it, and `hold` stays in the vault. */
  | { how: 'unread'; hold: Place[][] };

interface Ask extends Place {
  block: number;
  said: { text: string; before?: string };
}

/** Which parts of a message the reader is given, and with what (R-312, step 4). */
function toAsk({ texts, found, open, said }: LookInput): Ask[] {
  const out: Ask[] = [];
  const first = texts.findIndex((text) => text !== '');
  const isNear = open !== undefined || (said !== undefined && suspect(said));
  for (const [block, text] of texts.entries()) {
    const parts = pieces(text);
    // A short answer means what the message before it was about. A longer one speaks for itself.
    const follows = block === first && isNear && parts.length === 1 && tokens(text).length <= MOST_AFTER;
    for (const p of parts) {
      const words = text.slice(p.start, p.end);
      const holds = found[block]?.some((f) => f.start < p.end && p.start < f.end) === true;
      if (!holds && !follows && !suspect(words)) continue;
      const before = follows && said !== undefined ? { before: said } : {};
      out.push({ ...p, block, said: { text: words, ...before } });
    }
  }
  return out.slice(0, MOST_PIECES);
}

/** Puts a second reader behind the code, and says what stays back while it has not read. */
export class SecondLook {
  readonly #o: { clock: Clock; log: () => Logger; reader: () => VaultReader | null };

  constructor(o: { clock: Clock; log: () => Logger; reader: () => VaultReader | null }) {
    this.#o = o;
  }

  /** Null: this message is none that somebody has to read, or this build has no reader. */
  async look(m: LookInput): Promise<Look | null> {
    const reader = this.#o.reader();
    const asks = reader === null ? [] : toAsk(m);
    if (reader === null || asks.length === 0) return null;
    const hold = (how: 'late' | 'unread'): Place[][] =>
      m.texts.map((text, block) =>
        asks
          .filter((a) => a.block === block)
          .flatMap((a) => {
            const taken = [...(m.found[block] ?? []), ...(m.codes[block] ?? [])];
            const inPiece = taken.map((p) => moved(p, -a.start));
            return held(text.slice(a.start, a.end), inPiece, how).map((p) => moved(p, a.start));
          }),
      );
    const answer = this.#ask(reader, m, asks);
    const late = Promise.withResolvers<'late'>();
    const timer = this.#o.clock.setTimer(WAIT_MS, () => late.resolve('late'));
    const got = await Promise.race([answer, late.promise]);
    timer.cancel();
    if (got === 'late') return { how: 'late', hold: hold(m.isAnswer === true ? 'unread' : 'late'), answer };
    return got === null ? { how: 'unread', hold: hold('unread') } : { how: 'read', more: got };
  }

  async #ask(reader: VaultReader, m: LookInput, asks: readonly Ask[]): Promise<Added> {
    try {
      const answers = await Promise.all(asks.map((a) => reader.read(a.said)));
      const more: Found[][] = m.texts.map(() => []);
      for (const [i, a] of asks.entries()) {
        const taken = [...(m.found[a.block] ?? []), ...(m.codes[a.block] ?? []).map(asCode)];
        const inPiece = taken.map((f) => moved(f, -a.start));
        // The model is told of the message before only when it was about a secret. Code may always know it.
        const found = marks(a.said.text, answers[i] ?? '', inPiece, a.said.before ?? m.said);
        more[a.block]?.push(...found.map((f) => moved(f, a.start)));
      }
      return more;
    } catch (e) {
      this.#o.log().error('vault.reader_unread', e);
      return null;
    }
  }
}
const asCode = (p: Place): Found => ({ ...p, kind: 'code', field: 'code', by: 'net' });
