import { plain } from '../tombstones.ts';
import { amountsIn } from '../predicates.ts';
import { endsAtTimes } from './names.ts';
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

// -- Who owes, and who paid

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
