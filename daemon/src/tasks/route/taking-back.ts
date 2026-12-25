/*
 * The words with which people take a thing back, in the languages that the daemon knows. They say only that something is
 * to be as it was; what it is, `teach/undoing.ts` reads from what stands beside them.
 */

const alone = (form: string): RegExp => new RegExp(`(?<![\\p{L}])(?:${form})(?![\\p{L}])`, 'u');
/** Up to so many words between the two halves of "take ... back". */
const MIDDLE = '((?: [^\\s,;:]+){0,6}?)';

/** The verb, with what it takes back in the first group that holds something. */
export const TAKES_BACK: readonly RegExp[] = [
  alone(
    `(?:take|taking|put|change|set|turn|switch|roll|rolling|bring|get|have|give|want|need|call it all)(?: me)?${MIDDLE} back`,
  ),
  alone(`(?:nimm|nehmen?|mach|setze?|stell|dreh)${MIDDLE} (?:wieder )?(?:zurück|rückgängig|ungeschehen)`),
  alone('(?:das|es|dies|die letzte änderung) (?:wieder )?(?:rückgängig|zurücknehmen|zurück)(?: machen)?'),
  alone(`(?:draai|maak|neem)${MIDDLE} (?:terug|ongedaan)`),
  alone(`(?:remets|reprends|reviens|retourne)${MIDDLE} (?:en arrière|comme avant)`),
];
/** Verbs whose object comes after them. */
export const UNDOES = alone(
  `undo|undoing|undone|revert|reverse|rollback|unlearn|unteach|restore|scratch|take back|roll back|bring back|go back to|put back|
   rückgängig|zurücknehmen|widerruf\\p{L}*|deshaz(?:lo|la)?|deshacer(?:lo|la)?|deshagas|anula(?:lo|la|r)?|revierte(?:lo)?|
   annule[rz]?|défai[st]|défaire|supprime ça|annulla(?:lo|re)?`.replace(/\s*\n\s*/g, ''),
);
/** "Forget it", "scrap that", "never mind that rule": of the last change only when nothing else is named. */
export const LETS_GO = alone(
  'forget(?: about)?|scrap|drop|delete|remove|erase|ignore|strike|lose|never ?mind|vergiss|vergessen sie|lösche?|olvida(?:lo)?|olvídalo|borra(?:lo)?|bórralo|oublie[zr]?|supprime',
);
/** People order these of the world every day, so "it" beside them can be anything. */
export const CALLS_OFF = alone(
  'cancel|call off|stop|return|quit|abort|storniere?|brich|stopp?|cancela|para|arrête',
);
/** "Use the old one again", "as it was before". */
export const OLD_AGAIN = alone(
  `(?:use|keep|want|prefer|have|go with|stay with|leave|make|was|liked)${MIDDLE} (?:the |my |our |your )?(?:old|older|previous|earlier|former|original|first) [\\p{L}]+|(?:as|like|how|the way|what) (?:it|that|things|they|everything|we|i|you) (?:was|were|had|did)(?: it)?(?: before| earlier)?|(?:like|as) (?:before|previously)|wie (?:es )?(?:vorher|zuvor|es war)|(?:como|cómo) (?:antes|estaba)|comme avant`,
);
/** He is sorry for what he said, and does not say what is to become of it. */
export const REGRETS = alone(
  `misspoke|mis-spoke|misspoken|mistake|by accident|accident|oops|whoops|wrong|not right|chang(?:ed|ing) my mind|second thoughts?|(?:did not|didn't|do not|don't) (?:mean|want|need|like)|not what i|bad idea|better not|rather not|after all|
   shouldn't have|should not have|never ?mind|versehen|versehentlich|falsch|fehler|irrtum|doch nicht|vertan|anders überlegt|equivoqu\\p{L}*|equivocad\\p{L}*|error|me arrepiento|cambi(?:é|ado) de (?:idea|opinión)|trompée?|erreur|changé d'avis`.replace(
    /\s*\n\s*/g,
    '',
  ),
);
export const NEGATED_UNDO =
  /(?<![\p{L}])(?:don't|do not|dont|didn't|did not|never|not|nicht|ne|no need to|without) (?:\p{L}+ ){0,2}?(?:undo|undoing|revert|reverse|restore|take|bring|put|roll|forget|scrap|drop|delete|remove|deshagas|annule[rz]?|rückgängig)(?![\p{L}])/u;

/** Whether a sentence may speak of taking back, so that the model that answers is asked. */
export const mayTakeBack = (said: string): boolean =>
  [...TAKES_BACK, UNDOES, LETS_GO, OLD_AGAIN, REGRETS].some((p) => p.test(said));
