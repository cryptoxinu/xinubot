import { plain } from '../tombstones.ts';
import { amountsIn } from '../predicates.ts';
import { endsAtTimes } from './names.ts';
import { clausesOf, sentencesOf } from './own-words.ts';
import { type EndClass, type Place, endingsIn, plainQuotes } from './phrases.ts';

/** It has not happened yet, or not at all. */
const NOT_SO =
  /(?<!\p{L})(?:not|never|will|shall|would|should|must|might|(?<!(?:in|since|last|of|from|by|this|\d) )may(?! \d)|want|wants|have to|has to|need|needs|going to|about to|to (?:quit|stop|leave|sell|cancel)|if|unless|when|nicht|wird|werde|wenn|falls|no(?! longer)|si|cuando|pas|quand|non|quando|não|niet)(?!\p{L})|n['’]t(?!\p{L})|['’]ll(?!\p{L})|\?\s*$/iu;
/** Only a part of it has, or it is still to come. */
const NOT_ALL =
  /(?<!\p{L})(?:until|once|half|part|some|most|partly|almost|nearly|noch|teil|hälfte|beinahe|fast|aún|todavía|casi|encore|presque|quasi|ainda|quase|nog|bijna)(?!\p{L})/iu;
const SOON = /(?<!\p{L})(?:soon|bald|next (?:week|month|year)|nächste\p{L}* (?:woche|monat|jahr))(?!\p{L})/iu;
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
        // "The party's cancelled" names the party.
        const before = text
          .slice(c.start, m.index)
          .replace(/'(?:s|re)(?=(?:\s(?:now|just|jetzt))?\s*$)/iu, '');
        const rest = `${before} ${thing} ${after}`.trim();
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
export const isSo = (clause: string): boolean => !NOT_SO.test(clause) && !NOT_ALL.test(clause);
/** Whether it is so today, however much of it. */
export const isToday = (clause: string): boolean => !NOT_SO.test(clause) && !SOON.test(clause);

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

// -- What does not take place

const CALLED_OFF =
  '(?:cancell?ed|called\\soff|abgesagt|storniert|cancelad[oa]|annulée?|annullat[oa]|geannuleerd|afgezegd)(?!\\p{L})';
/** "The dinner was cancelled": nobody says that of somebody. */
const IS_CALLED_OFF = new RegExp(
  `(?<!\\p{L})(?:is|are|was|were|be|been|being|gets?|got|ist|sind|wurden?|está|fue|sido|se ha|est|été|è|stat[oa]|werd)(?:\\s\\p{L}+)?\\s${CALLED_OFF}`,
  'iu',
);
/** What takes place once, and is over when it is off. What is not here stays: a horse or a teacher that is off comes back. */
const EVENT =
  /^(?:(?:event|party|wedding|baptism|christening|funeral|concert|dinner|lunch|brunch|meeting|trip|tour|flight|tournament|workshop|conference|festival|launch|offsite|retreat|marathon|exhibition|ceremony|gig|appointment|visit|barbecue|picnic|reunion|auction)|\p{L}*(?:konzert|hochzeit|taufe|beerdigung|feier|fest|treffen|konferenz|ausflug|reise|flug|turnier|termin|party|veranstaltung|ausstellung))$/iu;
const PROJECT = /^(?:project|projekt|projet|proyecto|progetto)$/iu;
const BEHIND_NOUN = /\s(?:to|of|with|for|in|at|on|nach|von|vom|mit|für|im|am|bei|des|meine[rs])\s.*$/iu;

/**
 * Whether the words say that what they name does not take place: it "was cancelled", the owner cancelled it, or it is an
 * event that is off. Whoever is off, or cancelled something, has only the day off.
 */
export function isOffItself(o: Over): boolean {
  const words = o.rest.replace(BEHIND_NOUN, '').match(/[\p{L}\p{N}]+/gu) ?? [];
  const isProject = words.some((w, n) => PROJECT.test(w) && /^\p{Lu}/u.test(words[n + 1] ?? ''));
  return IS_CALLED_OFF.test(o.clause) || SPEAKER.test(o.rest) || EVENT.test(words.at(-1) ?? '') || isProject;
}
