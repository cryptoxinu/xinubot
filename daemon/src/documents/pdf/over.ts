import type { Annotation, Any } from './fields.ts';
import { type Look, share } from './by-hand.ts';
import type { Rect } from './marks.ts';
import type { Ground } from './near.ts';
import {
  type OwnersPart,
  type OwnersPlace,
  dayAskedIn,
  isInvitation,
  isOnlyDay,
  isSignedAs,
  placeUnder,
  signPlace,
  signsWith,
} from './owners-fields.ts';

/** A signature, or its day, that somebody has drawn, stamped or typed over a page (R-548). It can be taken out. */
export interface DrawnOver {
  page: number;
  subtype: string;
  rect: number[];
  part: OwnersPart;
  /** The caption of the place, and what was typed, or what the stamp says. Both may be empty. */
  at: string;
  text: string;
  /** It may be another day than that of a signature. */
  isUnsure: boolean;
  /** It stands at no place for a signature, so nobody can tell what it is. It goes only by the word of the owner. */
  isFree: boolean;
}

/** Kinds that draw or stamp by hand. Wherever they stand they may be a signature, from this size on, in points. */
const BY_HAND = ['Ink', 'Stamp'];
const [WIDE, HIGH] = [12, 6];
/** What is laid over a page for another reason than to write on it. */
const OTHER = [
  ...['Widget', 'Popup', 'Link', 'Text', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Caret'],
  ...['Square', 'Circle', 'Line', 'Redact', 'FileAttachment', 'TrapNet', 'PrinterMark', 'Watermark'],
];
/** Words that a letter ends with. What stands below them is a signature, and no answer to a caption. */
const ENDS =
  /^\W*(yours|sincerely|regards|kind|best|respectfully|mit (freundlichen|besten)|hochachtungsvoll|viele|cordialement|atentamente|saludos)(?!\p{L})/iu;
/** What a stamp of an office says of a paper. */
const OF_OFFICE =
  /(?<!\p{L})(paid|received|approved|not approved|void|copy|final|draft|confidential|expired|completed|bezahlt|eingegangen|erhalten|erledigt|kopie|entwurf|genehmigt|pagado|recibido|copia|pay[e\u00e9]|re[c\u00e7]u|copie)(?!\p{L})/iu;
/** What programs call a stamp that says nothing. */
const NO_WORDS = /^(stamp|image|custom|picture|annot\p{L}*|bild|stempel|imagen|appearance)$/iu;

/** The words of a stamp or a drawing: its own remark, or what its look says. */
const wordsOf = (a: Annotation, look: Look | undefined): string =>
  (a.contentsObj?.str.trim() ?? '') || (look?.text ?? '');
/** Whether they say what it is, as `PAID` does. A name, or words about a signature, do not. */
export function hasOwnWords(text: string): boolean {
  const words = text.replace(/^SB/, '').replaceAll(/(\p{Ll})(?=\p{Lu})/gu, '$1 ');
  if (OF_OFFICE.test(words)) return true;
  const isPerson = signsWith(words) !== null;
  return /\p{L}{3}/u.test(words) && !NO_WORDS.test(words) && signPlace(words, true) === null && !isPerson;
}

export function drawnOver(o: {
  page: number;
  items: readonly Any[];
  over: readonly Annotation[];
  owners: ReadonlyMap<string, OwnersPlace>;
  looks: ReadonlyMap<string, Look>;
  ground: Ground;
}): DrawnOver[] {
  const { page, items, over, owners, looks, ground } = o;
  const widgets = over.filter((a) => a.subtype === 'Widget');
  return over.flatMap((a): DrawnOver[] => {
    const { subtype, rect } = a;
    if (OTHER.includes(subtype)) return [];
    const look = looks.get(a.id ?? '');
    const text = wordsOf(a, look);
    const isTyped = subtype === 'FreeText';
    if (isTyped && (isInvitation(text) || (text === '' && look?.isDrawn !== true))) return [];
    // A line below some words, or a frame around them.
    if (look !== undefined && !look.isDrawn && text === '') return [];
    const field = widgets.find((w) => share(rect, w.rect) > 0.3);
    // Many fields for a signature are known by their name alone.
    const place = owners.get(field?.fieldName ?? '') ?? placeUnder(rect, items, widgets);
    const found = { page, subtype, rect, text };
    if (place !== undefined)
      return [{ ...found, part: place.part, at: place.at, isUnsure: place.isUnsure, isFree: false }];
    const caption = ground.nextTo(rect as unknown as Rect);
    if (isTyped && isOnlyDay(text) && (caption === null || dayAskedIn(caption) !== null))
      return [{ ...found, part: 'date', at: caption ?? '', isUnsure: true, isFree: false }];
    const signs = { ...found, part: 'signature' as const };
    if (isSignedAs(text)) return [{ ...signs, at: '', isUnsure: true, isFree: false }];
    if (isTyped || field !== undefined) return [];
    const near = ground.at(rect as unknown as Rect);
    if (near !== null) return [{ ...signs, at: near.at, isUnsure: !near.isSure, isFree: !near.isSure }];
    const [left = 0, bottom = 0, right = 0, top = 0] = rect;
    const isSmall = right - left < WIDE || top - bottom < HIGH;
    if (!BY_HAND.includes(subtype) || isSmall) return [];
    if (hasOwnWords(text) || (caption !== null && !ENDS.test(caption))) return [];
    return [{ ...signs, at: caption ?? '', isUnsure: true, isFree: true }];
  });
}
