import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { isSecretField } from '../kinds.ts';
import type { Before, Found } from '../recognise.ts';
import { MOST_AFTER, isNamed, suspect } from '../suspect.ts';
import { tokens } from '../text.ts';
import { type Said, type Turn, valuesIn } from './ask.ts';
import type { Asks, VaultReader } from './child.ts';
import { held } from './hold.ts';
import { marks, placesNamed } from './marks.ts';
import { MOST_PIECES, moved, pieces } from './pieces.ts';

/** So long a message waits for the reader (rule 27). */
export const WAIT_MS = 2_000;
/** So sure of a part the reader must be: that it alone has named, that only a word beside it says, and a whole answer. */
const SURE_OF = { own: 0.03, word: 0.03, answer: 0.5 };
/** So many parts of one message are looked at once more. */
const MOST_CHECKS = 12;

interface Place {
  start: number;
  end: number;
}
export interface LookInput {
  /** The text of each block, `''` for one that has none. */
  texts: readonly string[];
  /** What code found in it. */
  found: readonly (readonly Found[])[];
  /** What is out already: the codes of a sign-in, and the stand-ins in a message that is read once more. */
  closed: readonly (readonly Place[])[];
  /** What nobody could read before, so it is read now whatever stands there. */
  must?: readonly (readonly Place[])[];
  /** What the owner's message before this one leaves open for code. */
  open?: Before;
  /** What was said just before. */
  said?: readonly Turn[];
  /** A run goes on with these words at once and cannot begin again, so less stays back when the reader is late. */
  isAnswer?: boolean;
}

/** What the reader said, by block: the parts that code had not found, and those that code took for a value and are none. */
export interface Read {
  more: Found[][];
  drop: Found[][];
}
export type Look =
  | ({ how: 'read' } & Read)
  /** It still reads. Until then `hold` stays back from every model. Null in the end: it gave no answer. */
  | { how: 'late'; hold: Place[][]; answer: Promise<Read | null> }
  /** Nobody reads it, and `hold` stays in the vault. */
  | { how: 'unread'; hold: Place[][] };

interface Ask extends Place {
  block: number;
  said: Said;
}

/** Which parts of a message the reader is given, and with what (R-312, step 4). */
function toAsk({ texts, found, must, open, said }: LookInput): Ask[] {
  const out: Ask[] = [];
  const first = texts.findIndex((text) => text !== '');
  const isNear = open !== undefined || said?.some((x) => suspect(x.text)) === true;
  for (const [block, text] of texts.entries()) {
    const parts = pieces(text);
    // A short answer means what the message before it was about. A longer one speaks for itself.
    const follows = block === first && isNear && parts.length === 1 && tokens(text).length <= MOST_AFTER;
    for (const p of parts) {
      const words = text.slice(p.start, p.end);
      const holds = [...(found[block] ?? []), ...(must?.[block] ?? [])].some((f) => overlaps(f, p));
      if (!holds && !follows && !suspect(words)) continue;
      const before = follows && said !== undefined && said.length > 0 ? { before: said } : {};
      out.push({ ...p, block, said: { text: words, ...before } });
    }
  }
  return out.slice(0, MOST_PIECES);
}
const overlaps = (a: Place, b: Place): boolean => a.start < b.end && b.start < a.end;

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
    const answer = this.#ask(reader, m, asks);
    const late = Promise.withResolvers<'late'>();
    const timer = this.#o.clock.setTimer(WAIT_MS, () => late.resolve('late'));
    const got = await Promise.race([answer, late.promise]);
    timer.cancel();
    if (got === 'late')
      return { how: 'late', hold: holdOf(m, asks, m.isAnswer === true ? 'unread' : 'late'), answer };
    return got === null ? { how: 'unread', hold: holdOf(m, asks, 'unread') } : { how: 'read', ...got };
  }
  /** The same with all the time that it takes. Null: nobody reads it. */
  async read(m: LookInput): Promise<Read | null> {
    const reader = this.#o.reader();
    return reader === null ? null : this.#ask(reader, m, toAsk(m));
  }

  async #ask(reader: VaultReader, m: LookInput, asks: readonly Ask[]): Promise<Read | null> {
    const out: Read = { more: m.texts.map(() => []), drop: m.texts.map(() => []) };
    if (asks.length === 0) return out;
    try {
      return await reader.read(async (q) => {
        let left = MOST_CHECKS;
        for (const a of asks) {
          const isIn = (p: Place): boolean => overlaps(p, a);
          const found = (m.found[a.block] ?? []).filter(isIn).map((f) => moved(f, -a.start));
          const closed = (m.closed[a.block] ?? []).filter(isIn).map((p) => moved(asCode(p), -a.start));
          const got = await readOne(q, a.said, { found, closed, said: m.said ?? [], left });
          left = got.left;
          out.more[a.block]?.push(...got.more.map((f) => moved(f, a.start)));
          out.drop[a.block]?.push(...got.drop.map((f) => moved(f, a.start)));
        }
        return out;
      });
    } catch (e) {
      this.#o.log().error('vault.reader_unread', e);
      return null;
    }
  }
}
const asCode = (p: Place): Found => ({ ...p, kind: 'code', field: 'code', by: 'net' });

/** What stays back of a message while nobody has read it. */
export const holdOf = (m: LookInput, asks: readonly Ask[], how: 'late' | 'unread'): Place[][] =>
  m.texts.map((text, block) =>
    asks
      .filter((a) => a.block === block)
      .flatMap((a) => {
        const taken = [...(m.found[block] ?? []), ...(m.closed[block] ?? [])];
        const inPiece = taken.map((p) => moved({ start: p.start, end: p.end }, -a.start));
        return held(text.slice(a.start, a.end), inPiece, how).map((p) => moved(p, a.start));
      }),
  );
/** Of a message that nobody can read any more: what is named as a secret. */
export const holdUnread = (m: LookInput): Place[][] => holdOf(m, toAsk(m), 'unread');

/** One part of a message: both questions, and what comes of the answers. */
async function readOne(
  q: Asks,
  said: Said,
  o: { found: readonly Found[]; closed: readonly Found[]; said: readonly Turn[]; left: number },
): Promise<Read1> {
  const { text } = said;
  let { left } = o;
  const isSure = async (p: Place, least: number, without: boolean): Promise<boolean> => {
    if (left <= 0) return without;
    left -= 1;
    return (await q.check(said, text.slice(p.start, p.end))) >= least;
  };
  const answer = valuesIn(await q.find(said));
  const values = answer.map((v) => v.value);
  const isPart = (f: Place): boolean =>
    answer.some((v) => v.isPart && placesNamed(text, v.value).some((p) => overlaps(p, f)));
  const before = o.said.map((x) => x.text).join('\n');
  const taken = [...o.found, ...o.closed];
  const more: Found[] = [];
  for (const f of marks(text, values, taken, before))
    if (await isSure(f, SURE_OF.own, true)) more.push(isPart(f) ? { ...f, isPart: true } : f);
  // Asked for a secret, a person answers with it alone. What it is called stands in the question.
  if (more.length === 0 && taken.length === 0 && isAskedFor(said)) {
    const [whole] = marks(text, [text.trim()], taken, before);
    if (whole !== undefined && (await isSure(whole, SURE_OF.answer, false))) more.push(whole);
  }
  // A form is a proof. A word beside a value is a guess, and the reader knows what the sentence says of it.
  const named = values.flatMap((v) => placesNamed(text, v));
  const isGuess = (f: Found): boolean => f.by === 'word' || f.by === 'pair';
  const no: Found[] = [];
  for (const f of o.found.filter((f) => isGuess(f) && isSecretField(f.kind, f.field)))
    if (!named.some((p) => overlaps(p, f)) && !(await isSure(f, SURE_OF.word, true))) no.push(f);
  const stays = (f: Found): boolean =>
    o.found.some((x) => x.kind === f.kind && isSecretField(x.kind, x.field) && !no.includes(x));
  const drop = o.found.filter((f) => no.includes(f) || (no.length > 0 && isGuess(f) && !stays(f)));
  return { more, drop, left };
}
interface Read1 {
  more: Found[];
  drop: Found[];
  left: number;
}
const isAskedFor = ({ before = [] }: Said): boolean => {
  const last = before.at(-1);
  return last?.isBot === true && last.text.includes('?') && isNamed(last.text);
};
