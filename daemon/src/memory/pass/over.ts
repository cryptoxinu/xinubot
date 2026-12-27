import { plain } from '../tombstones.ts';
import { PREDICATES, amountsIn } from '../predicates.ts';
import { endsAtTimes, isIn, namesIn } from './names.ts';
import { clausesOf, sentencesOf } from './own-words.ts';
import { type EndClass, type Place, endingsIn, plainQuotes } from './phrases.ts';

/** It has not happened yet, or not at all, or only a part of it has. */
const NOT_YET =
  /(?<!\p{L})(?:not|never|will|shall|would|should|must|might|(?<!(?:in|since|last|of|\d) )may(?! \d)|want|wants|have to|has to|need|needs|going to|about to|to (?:quit|stop|leave|sell|cancel)|if|unless|when|until|once|half|part|some|most|partly|almost|nearly|nicht|noch|wird|werde|teil|hälfte|wenn|falls|beinahe|fast|no(?! longer)|aún|todavía|si|cuando|casi|pas|encore|quand|presque|non|quando|quasi|não|ainda|quase|niet|nog|bijna)(?!\p{L})|n['’]t(?!\p{L})|['’]ll(?!\p{L})|\?\s*$/iu;
/** Not for good, or said of something else than an end. */
const FOR_NOW =
  /(?<!\p{L})(?:(?:for|für) (?:now|today|heute|a (?:while|bit|few|day|week|month)|the (?:day|night|week\p{L}*|moment|season))|vorerst|por hoy|left (?:for(?! good)|behind|over|open|alone)|(?:years?|months?|weeks?|days?|time|one|two|three|the) left|stopped (?:by|at|for|in|to|.* from)|out of (?:the )?(?:office|town|country)|(?:no longer|not|nicht mehr) (?:just |the |die |der )*(?:only|alone|einzige\p{L}*|allein))(?!\p{L})/iu;

const TO = /\s(?:to|for|in|on|at|an|für|a|à|para|por|pour|per|aan|voor)\s/iu;

/** "€300 of the €500 is left": what there still is of a sum. */
export const isLeftOver = (clause: string): boolean => amountsIn(clause).length > 0 && LEFT_OVER.test(clause);
const LEFT_OVER =
  /(?:(?<!\p{L})(?:is|are|was|were|be|still|only|just)|['’]s|\d[\d.,]*(?:\s?[€$£]|\s\p{L}+)?)\s+left(?!\p{L})/iu;

/** A place at which the owner says that something is over. */
export interface Over {
  class: EndClass;
  clause: string;
  /** The clause without the words of the end. */
  rest: string;
  sentence: string;
}
/** Where the owner's words say that something is over, and is so now and for good. `at`: only in that sentence. */
export const oversIn = (words: string, at: Place | null): Over[] =>
  sentencesOf(plainQuotes(words))
    .filter((s) => at === null || (s.start < at.end && at.start < s.end))
    .flatMap(({ text }) =>
      endingsIn(text).flatMap(({ class: kind, m }) => {
        const end = m.index + m[0].length;
        const c = clausesOf(text).find((x) => x.start < end && end <= x.end) ?? { start: 0, end };
        const clause = text.slice(c.start, c.end);
        // Whom a sold thing went to is no part of it.
        const [thing, after] = [m[1] ?? '', text.slice(end, c.end)].map((x) =>
          kind === 'gone' ? (x.split(TO)[0] ?? '') : x,
        );
        const rest = `${text.slice(c.start, m.index)} ${thing} ${after}`.trim();
        const isReal =
          isSo(`${text.slice(c.start, m.index)} ${m[1] ?? ''} ${text.slice(end, c.end)}`) &&
          !(
            text.endsWith('?') ||
            FOR_NOW.test(clause) ||
            (kind === 'stopped' && isLeftOver(clause)) ||
            (kind === 'stopped' && endsAtTimes(clause))
          );
        return isReal ? [{ class: kind, clause, rest, sentence: text }] : [];
      }),
    );
/** Whether nothing here says that it is still to come, or a question. */
export const isSo = (clause: string): boolean => !NOT_YET.test(clause);

// -- Who speaks, owes and paid

const SPEAKER = /(?<!\p{L})(?:i|we|ich|wir|yo|je|j|nous|io|noi|eu|nós|ik|wij)(?!\p{L})/iu;
const TO_SPEAKER = /(?<!\p{L})(?:me|us|mir|uns|my money|mein geld|nos|moi|mi)(?!\p{L})/iu;
export const isOfSpeaker = (text: string): boolean =>
  SPEAKER.test(text) ||
  TO_SPEAKER.test(text) ||
  /(?<!\p{L})(?:my|our|mein\p{L}*|unser\p{L}*|debt|schulden?)(?!\p{L})/iu.test(text);

const OWED_TO_ME =
  /(?<!\p{L})(?:owes? (?:me|us)|schulde[nt]? (?:mir|uns)|me debe|me doit|mi deve)(?!\p{L})/iu;
const OWED_BY_ME =
  /(?<!\p{L})(?:i|we)(?: \p{L}+)? owe(?!\p{L})|(?<!\p{L})(?:ich schulde|schulde ich)(?!\p{L})/iu;
/** Who owes, in words about a debt: the owner, somebody else, or it is not said. */
export const whoOwes = (text: string): 'me' | 'them' | null =>
  OWED_TO_ME.test(text) ? 'them' : OWED_BY_ME.test(text) ? 'me' : null;
/** Whose debt is over, by who paid. "Nora and I are even" does not say. Null too when the owner has no part in it. */
export function whoPaid(text: string): 'me' | 'them' | null {
  const owes = whoOwes(text.replace(/don['’]?t |no longer /giu, ''));
  if (owes !== null) return owes;
  if (TO_SPEAKER.test(text)) return 'them';
  if (/(?<!\p{L})(?:even|square|quits|quitt|en paz|pari)(?!\p{L})/iu.test(text)) return null;
  return SPEAKER.test(text) || /^(?:gave|paid|sent)(?!\p{L})/iu.test(plain(text)) ? 'me' : null;
}

// -- Who called it off

const CALLED_OFF =
  '(?:cancell?ed|called\\s(?:it\\s)?off|abgesagt|storniert|cancelad[oa]|annulée?|annullat[oa]|geannuleerd|afgezegd)(?!\\p{L})';
const CALLS_OFF = new RegExp(`(?<!\\p{L})${CALLED_OFF}`, 'iu');
/** "The dinner was cancelled": it is the thing that does not take place. */
const IS_CALLED_OFF = new RegExp(
  `(?<!\\p{L})(?:is|are|was|were|be|been|being|gets?|got|ist|sind|wurden?|está|fue|sido|se ha|est|été|è|stat[oa]|werd)(?:\\s\\p{L}+)?\\s${CALLED_OFF}`,
  'iu',
);
/** "The dinner's cancelled" is said of a thing. "Lena's cancelled" says what Lena did. */
const IS_SHORT = new RegExp(`'(?:s|re)(?:\\s\\p{L}+)?\\s${CALLED_OFF}`, 'iu');

/** Words for people: family, colleagues and what somebody works as. */
const PEOPLE = PREDICATES.flatMap((p) => {
  if (p.slug === 'role') return [...p.meant];
  const isOne = ['spouse', 'child', 'parent', 'sibling', 'reports_to', 'works_with', 'doctor'].includes(
    p.slug,
  );
  return isOne ? [p.slug, ...p.words].filter((w) => !/[ _]/.test(w)) : [];
});
const WITH_ARTICLE =
  /^(?:the|an?|der|die|das|el|la|los|las|le|les|il|lo|het|de|my|our|his|her|their|mein\p{L}*|unser\p{L}*)\s/iu;
const isPerson = (subject: string): boolean =>
  (!WITH_ARTICLE.test(subject) && /^\p{Lu}/u.test(subject)) || namesIn(subject).some((w) => isIn(PEOPLE, w));

/**
 * Whether the words say of the subject of a row that they called something off, or have the day off: "Lena cancelled",
 * "Lena is off". That ends nothing else that is known of Lena. "The dinner is off" does, and so does "we cancelled it".
 */
export function isCalledOffBy(o: Over, subject: string): boolean {
  if (o.class !== 'off') return false;
  const own = namesIn(subject);
  const isOwn = (text: string): boolean => {
    const said = namesIn(text);
    return said.length > 0 && said.every((w) => isIn(own, w));
  };
  const at = CALLS_OFF.exec(o.clause)?.index;
  if (at === undefined) return isPerson(subject) && isOwn(o.rest);
  const before = o.clause.slice(0, at);
  if (SPEAKER.test(before) || !isOwn(before)) return false;
  return !IS_CALLED_OFF.test(o.clause) && (isPerson(subject) || !IS_SHORT.test(o.clause));
}
