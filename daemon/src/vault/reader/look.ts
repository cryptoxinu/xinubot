import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { isSecretField } from '../kinds.ts';
import type { Before, Found } from '../recognise.ts';
import { asksForSecret, mayBeTheSecret } from '../question.ts';
import { isNumberOfAThing } from '../reference.ts';
import { MOST_AFTER, isNamed, suspect } from '../suspect.ts';
import { isInDate, isMoment } from '../moment.ts';
import { inList } from '../several.ts';
import { NUMBER_WORDS, bare, isPlain, tokens } from '../text.ts';
import { withWholeLists } from '../word-list.ts';
import { type Said, type Turn, valuesIn } from './ask.ts';
import type { Asks, VaultReader } from './child.ts';
import { held } from './hold.ts';
import { marks, placesNamed } from './marks.ts';
import { MOST_PIECES, moved, pieces } from './pieces.ts';

/** So long a message waits for the reader (rule 27). */
export const WAIT_MS = 2_000;
/**
 * So sure of a place the reader must be: one that it has named and said what it opens, one that it only named, one that
 * code asks about, one that code took for a word beside it, several plain words that code took so ("as printed on the
 * sticker", where a real saying has more than 0.9), and a whole answer to a question. Measured on the sets of `evals/vault-intake`.
 */
const SURE_OF = { named: 0.015, own: 0.1, asked: 0.15, word: 0.05, words: 0.3, answer: 0.5 };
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
  /** Messages that it still reads, though they went on without it. */
  #behind = 0;

  constructor(o: { clock: Clock; log: () => Logger; reader: () => VaultReader | null }) {
    this.#o = o;
  }

  /** Null: this message is none that somebody has to read, or this build has no reader for one. */
  async look(m: LookInput): Promise<Look | null> {
    const reader = this.#o.reader();
    const asks = reader === null ? [] : toAsk(m);
    if (reader === null || asks.length === 0) {
      const answer = theAnswer(m);
      return answer === null ? null : { how: 'unread', hold: answer };
    }
    const answer = this.#ask(reader, m, asks);
    // It reads one after another, so what comes behind a late one is late as well, and no message waits for that twice.
    if (this.#behind > 0) return this.#late(m, asks, answer);
    const late = Promise.withResolvers<'late'>();
    const timer = this.#o.clock.setTimer(WAIT_MS, () => late.resolve('late'));
    const got = await Promise.race([answer, late.promise]);
    timer.cancel();
    if (got === 'late') return this.#late(m, asks, answer);
    return got === null ? { how: 'unread', hold: holdOf(m, asks) } : { how: 'read', ...got };
  }
  #late(m: LookInput, asks: readonly Ask[], answer: Promise<Read | null>): Look {
    this.#behind += 1;
    void answer.finally(() => (this.#behind -= 1));
    return { how: 'late', hold: holdOf(m, asks), answer };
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
      // Without a reader this comes with each message, and Health says why, once.
      if (reader.why === null) this.#o.log().error('vault.reader_unread', e);
      else this.#o.log().info('vault.reader_unread', { why: reader.why });
      return null;
    }
  }
}
const asCode = (p: Place): Found => ({ ...p, kind: 'code', field: 'code', by: 'net' });

/** What stays back of a message while nobody has read it. */
export const holdOf = (m: LookInput, asks: readonly Ask[]): Place[][] =>
  theAnswer(m) ??
  m.texts.map((text, block) =>
    asks
      .filter((a) => a.block === block)
      .flatMap((a) => {
        const taken = [...(m.found[block] ?? []), ...(m.closed[block] ?? [])];
        const inPiece = taken.map((p) => moved({ start: p.start, end: p.end }, -a.start));
        return held(text.slice(a.start, a.end), inPiece, 'hold').map((p) => moved(p, a.start));
      }),
  );
/** The whole of a short answer to a question for a secret, when code found nothing in it (LC-22). */
function theAnswer({ texts, found, closed, said = [] }: LookInput): Place[][] | null {
  const text = texts.filter((x) => x.trim() !== '');
  if (text.length !== 1 || [...found, ...closed].some((list) => list.length > 0)) return null;
  if (!mayBeTheSecret(text[0] ?? '', said)) return null;
  return texts.map((x) => {
    const start = x.length - x.trimStart().length;
    return x.trim() === '' ? [] : [{ start, end: x.trimEnd().length }];
  });
}
/** Of a message that nobody can read any more. */
export const holdUnread = (m: LookInput): Place[][] => holdOf(m, toAsk(m));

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
  for (const f of marks(text, values, taken, before)) {
    const words = text.slice(f.start, f.end);
    // "What is the wifi?", "otterpoint": the whole answer. Looking at the word alone it doubts, as a word can be anything.
    const isWhole =
      words === text.trim() &&
      tokens(words).length <= MOST_ALONE &&
      answer.some((v) => v.isSecret && v.value === words);
    // Alone, a word of every day looks like no password. "Password of the boat: saltwater" has seen the sentence.
    const isShort = words.length < 3 && said.before === undefined;
    const isNamedSo = !isShort && answer.some((v) => v.isSecret && v.value.includes(words));
    if (isWhole || (await isSure(f, isNamedSo ? SURE_OF.named : SURE_OF.own, true)))
      more.push(isPart(f) ? { ...f, isPart: true } : f);
  }
  // A form is a proof. A word beside a value is a guess, and the reader knows what the sentence says of it.
  const named = values.flatMap((v) => placesNamed(text, v));
  const isGuess = (f: Found): boolean => f.by === 'word' || f.by === 'pair';
  const no: Found[] = [];
  const words = tokens(text);
  for (const f of o.found.filter((f) => isGuess(f) && isSecretField(f.kind, f.field)))
    if (
      isMoment(text.slice(f.start, f.end), `${before}\n${text}`) ||
      isInDate(text, f) ||
      isNumberOfAThing(text, f, words) ||
      (!named.some((p) => overlaps(p, f)) &&
        !(await isSure(f, isSaying(text, f) ? SURE_OF.words : SURE_OF.word, true)))
    )
      no.push(f);
  // "Gate 7712, pool 64, those are the codes": it doubts a short one, and the list says what it is.
  const kept = [...taken.filter((f) => !no.includes(f)), ...more];
  if (kept.some((f) => f.kind === 'code'))
    for (const f of inList(words, kept)) {
      const at = no.findIndex((x) => x.kind === 'code' && overlaps(x, f));
      if (at >= 0) no.splice(at, 1);
    }
  // What it knows to be none is free again: of "simply internet" the last word can be one.
  const stay = taken.filter((f) => !no.includes(f));
  const about = (): { isKnown: boolean; follows: boolean } => ({
    isKnown: stay.length + more.length > 0,
    follows: said.before !== undefined && isGiven(said.before),
  });
  // The places where code would have held the words back. A first value says what the others in the message are.
  const asked = new Set<number>();
  for (let isNew = true; isNew;) {
    isNew = false;
    for (const p of held(text, [...stay, ...more], 'ask', about())) {
      if (asked.has(p.start) || left <= 0) continue;
      asked.add(p.start);
      const [f] = marks(text, [text.slice(p.start, p.end)], [...stay, ...more], before).filter((x) =>
        overlaps(x, p),
      );
      if (f === undefined || !(await isSure(f, SURE_OF.asked, false))) continue;
      isNew = true;
      more.push(f);
    }
  }
  // Asked for a secret, a person answers with it alone. What it is called stands in the question.
  const isAsked = asksForSecret(said.before ?? []) === true || mayBeTheSecret(text, said.before ?? []);
  if (more.length === 0 && stay.length === 0 && isAsked) {
    const [whole] = marks(text, [text.trim().replace(LEADS_ON, '')], stay, before);
    if (whole !== undefined && (await isSure(whole, SURE_OF.answer, false))) more.push(whole);
  }
  const stays = (f: Found): boolean =>
    o.found.some((x) => x.kind === f.kind && isSecretField(x.kind, x.field) && !no.includes(x));
  const drop = o.found.filter((f) => no.includes(f) || (no.length > 0 && isGuess(f) && !stays(f)));
  return { more: withWholeLists(text, [...stay, ...more]).filter((f) => !stay.includes(f)), drop, left };
}
interface Read1 {
  more: Found[];
  drop: Found[];
  left: number;
}
/** Several words of every day, that name no number. */
function isSaying(text: string, f: Place): boolean {
  const list = tokens(text.slice(f.start, f.end));
  return list.length > 1 && list.every((t) => isPlain(t.text) && !NUMBER_WORDS.has(bare(t.text)));
}
/** A longer answer is asked about like any other place. */
const MOST_ALONE = 6;
/** "Its strong and steady" */
const LEADS_ON = /^(?:(?:its|it['’]s|it is|thats|that['’]s|is|es ist|ist|es|c['’]est|è|é)\s+)(?=\S)/iu;
/** The owner gave a secret, or a part of one, just before. */
const isGiven = (before: readonly Turn[]): boolean =>
  before.some((x) => x.isBot !== true && (/\[vault: /.test(x.text) || isNamed(x.text)));
