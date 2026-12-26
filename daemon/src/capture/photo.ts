import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { withDeadline } from '../clock.ts';
import { isInTheirHand } from '../gateway/owner-act.ts';
import { staysInside } from '../memory/rounds.ts';
import { isToldAlready } from '../money/views/same.ts';
import type { Clock } from '../ports.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import { atRest } from '../trackers/at-rest.ts';
import { collectionsIn, liveRows } from '../trackers/rows.ts';
import { givenOn } from '../trackers/said.ts';
import type { Collection, Template } from '../trackers/types.ts';
import { readingFor } from './entry.ts';
import type { Fit } from './fitting.ts';
import { meterOf } from './meter.ts';
import { receiptOf } from './receipt.ts';
import { isCalled } from './words.ts';

/** What this Mac has read in a picture, with a mark in the place of each secret (L48b). */
export interface PictureWords {
  text: string;
  careful: boolean;
  /** Of 100: how sure the reader was. */
  confidence: number;
  /** The kinds of secrets that stood in it. */
  hides: readonly string[];
  fault?: string;
}
export interface Eyes {
  note(blob: string): Promise<PictureWords | { pending: true }>;
}
export interface PhotoParts {
  clock: Clock;
  templates: () => readonly Template[];
  /** Null: nothing here reads pictures. */
  eyes: () => Eyes | null;
  enter: (m: FirstMessage, fit: Fit, photo: Photo) => HandlerAnswer;
  /** The payment on the receipt is written down already. */
  isThere: (m: FirstMessage) => HandlerAnswer;
}
/** The picture that a row is from, and all that was read in it. */
export interface Photo {
  blob: string;
  text: string;
}

/** The answer has to be there within five seconds, and the model that comes after it waits as well. */
export const READ_MS = 4_000;
const SURE = 60;
const RECEIPTS = 'money-transactions';
/** What people write beside a picture that shall only be written down. */
const PLAIN =
  /^(?:please |bitte )?(?:(?:log|track|save|note|record|add|enter|write down)(?: (?:this|that|it|(?:the|this|my) (?:receipt|bill|meter)))?(?: down)?|(?:(?:the|my|a) )?(?:receipt|bill|meter|meter reading|reading)|(?:der |mein )?(?:kassenbon|kassenzettel|bon|beleg|quittung|zähler|zählerstand)|(?:das |den beleg )?(?:notieren|eintragen|aufschreiben)|(?:notier|trag|schreib)e? (?:das|es|den beleg)(?: (?:ein|auf))?)(?: please| bitte)?$/iu;

/** A photographed receipt or meter becomes a row by code, when all of it is read in one way (rule 56). */
export class PhotoEntries {
  readonly #p: PhotoParts;
  constructor(p: PhotoParts) {
    this.#p = p;
  }

  answer = async (m: FirstMessage, ctx: HandlerContext): Promise<HandlerAnswer> => {
    const [blob, ...more] = m.pictures ?? [];
    const eyes = this.#p.eyes();
    if (blob === undefined || more.length > 0 || eyes === null) return 'pass';
    const isTheirs = ctx.read(
      (r) => isInTheirHand(r, m.id) && givenOn(r, m.id, m.space) !== null && !staysInside(r, m.threadId),
    );
    if (!isTheirs) return 'pass';
    const words = await this.#read(eyes, blob);
    if (words === null) return 'pass';
    const fit = ctx.read((r) => this.#fit(r, m, words));
    if (fit === null) return 'pass';
    const isThere =
      fit.c.slug === RECEIPTS &&
      ctx.read((r) => liveRows(r, fit.c).some(({ data }) => isToldAlready(data, fit.values)));
    return isThere ? this.#p.isThere(m) : this.#p.enter(m, fit, { blob, text: words });
  };

  /** Null when it is not there in time, may be wrong, or holds a secret that the owner has to be told of. */
  async #read(eyes: Eyes, blob: string): Promise<string | null> {
    try {
      const note = await withDeadline(this.#p.clock, READ_MS, eyes.note(blob), () => new Error('too slow'));
      if ('pending' in note || !note.careful || note.fault !== undefined) return null;
      return note.hides.length > 0 || note.confidence < SURE ? null : note.text;
    } catch {
      // The model that answers next waits for the same reading, and says what is wrong with it.
      return null;
    }
  }

  #fit(r: Reader, m: FirstMessage, text: string): Fit | null {
    const now = this.#p.clock.now();
    const caption = m.words.trim().replace(/[.!]+$/u, '');
    const isPlain = caption === '' || PLAIN.test(caption);
    const resting = atRest(r, m.space);
    const there = collectionsIn(r, m.space).filter((c) => !resting.has(c.slug));
    if (isPlain && !resting.has(RECEIPTS)) {
      const money = receiptsOf(there, this.#p.templates(), m.space);
      const receipt =
        money === null
          ? null
          : receiptOf(text, {
              today: dayOf(now, ownerZone(r)).name,
              currencies: readingFor(r, money, now).currencies ?? new Set(),
            });
      if (money !== null && receipt !== null) {
        const { shop, day, total } = receipt;
        // Paid is less than zero there.
        const amount = { ...total, minor: -total.minor };
        return { c: money, values: { text: shop, date: day, amount } };
      }
    }
    const named = there.filter((c) => isPlain || isCalled(c, caption));
    return meterOf(
      text,
      named.map((c) => ({ c, how: readingFor(r, c, now) })),
    );
  }
}

/** The tracker of what was paid, also when this is its first row. */
function receiptsOf(there: readonly Collection[], templates: readonly Template[], space: string) {
  const own = there.find((c) => c.slug === RECEIPTS);
  const template = templates.find((x) => x.slug === RECEIPTS);
  return own ?? (template === undefined ? null : { space, slug: RECEIPTS, schema: template });
}
