import type { Turn } from './reader/ask.ts';
import { isNamed } from './suspect.ts';
import { bare, hasDigit, isOdd, tokens } from './text.ts';

/*
 * What the bot asked before a short answer. "44" is a size after "Which size?" and a code after "What is the code?", and
 * the answer itself does not say so. Code decides it from the question, and the reader has no say.
 */

/** The words for a value that opens something, narrower than those that only name what it opens. */
const SECRET =
  /pass(?:word|wort|code|phrase|key|port)|contrase[ñn]a|mots? de passe|kennwort|wachtwoord|parola|senha|(?<!\p{L})(?:\p{L}*codes?|pins?|pin-?code|log-?ins?|credentials?|combination|combo|kombination|combinación|combinaison|combinazione|código|clave|codice|secret|zugangsdaten|safeword|losungswort|cvv|cvc|iban|(?:recovery|seed|backup|security|secret) \p{L}+|(?:card|account|licen[cs]e|serial|member(?:ship)?|insurance|social security|konto|karten|kunden|mitglieds)[- ]?(?:number|nummer|no|nr|key)|(?:api|access|set-?up|licen[cs]e|wi-?fi|network|product) key|(?:recovery|seed|wallet|twelve|12|24)[ -]?words|words (?:of|for|to) (?:the|your) \p{L}*(?:wallet|ledger|account)|schlüssel|token|digits|ziffern|dígitos|chiffres|cifre|número de (?:tarjeta|cuenta|socio)|numéro de (?:carte|compte))(?!\p{L})/iu;
/** Codes that open nothing: "What is the postal code?", "Which country code?" */
const OPENS_NOTHING =
  /(?<!\p{L})(?:zip|postal|post|area|country|colou?r|discount|promo|coupon|voucher|dress|error|order|tracking|booking|confirmation|reference|flight|bar|qr|source|swift|bic|ländervor|postleit|farb|fehler)[ -]?codes?(?!\p{L})/giu;
/** "Should I save the password?", "Do you want …": yes and no. "Can you give me the code?" asks for it. */
const YES_OR_NO =
  /^\W*(?:(?:and|so|ok|okay|sure|got it|und|y|et)[, ]+)*(?:shall|should|do|does|did|is|are|was(?! (?:ist|sind|war))|were|has|have|will|would|want|need|soll|sollen|möchtest|willst|ist|hast|war|wird|quieres|debo|es|está|tienes|veux|dois|est|as|vuoi|devo|è|hai)(?!\p{L})/iu;
const GIVES =
  /(?<!\p{L})(?:give|tell|send|type|enter|share|provide|paste|gib|geben|nenn\p{L}*|sag\p{L}*|schick\p{L}*|dar(?:me)?|decir(?:me)?|dime|dame|donner|dire|envoyer|dare|dire|dimmi)(?!\p{L})/iu;
/** What is asked is something else about it: when, where, how long, which of them, what it is called or good for. */
const ABOUT_IT =
  /(?<!\p{L})(?:when|where|who|whose|why|how (?:many|long|often|old|much|do|did|should|would)|what (?:kind|sort|type|time|name|colou?r|is it (?:called|for))|(?:do|did) you mean|what (?:should|shall|would|do|can) (?:i|we) (?:do|call|name)|(?:should|shall|do|can) (?:i|we)|for (?:what|which|whom)|(?:is|are) (?:it|they|that) for|the name of|wann|wo|wer|warum|wie (?:viele?|lange|oft|heißt)|meinst du|soll ich|wofür|cuándo|dónde|quién|por qué|cuánt\p{L}+|para qué|quand|où|qui|pourquoi|combien|quando|dove|chi|perché|quant\p{L})(?!\p{L})|(?<!\p{L})for\?\s*$/iu;
/** "Which password should I use?": that one, whatever follows. */
const WHICH_SECRET = new RegExp(
  `^\\W*(?:\\p{L}+[, ]+)?(?:which|what|welche\\p{L}*|qué|cuál|quel(?:le)?|quale?) (?:\\p{L}+ )?(?:${SECRET.source})`,
  'iu',
);
const MEANS = /(?<!\p{L})(?:mean|called|meinst)(?!\p{L})|(?<!\p{L})for\?\s*$/iu;
/** "What do you say when the alarm company calls?" */
const SAYS =
  /(?<!\p{L})(?:what|was|qué|que) .{0,24}(?:say|says|sagen|sagt|decir|dice|dire|enter|type|dial|press|eingeben|marcar)(?!\p{L})/iu;
/** "Which one is it?", "To what?", "And now?": what is asked for stands in the words before. */
const POINTS_BACK =
  /^(?:what|which|and|so|ok|okay|to|with|is|are|was|it|its|it's|it’s|that|this|they|them|one|ones|the|new|now|of|do|does|you|use|have|there|then|value|exactly|be|should|would|will|please|can|could|give|tell|send|type|me|again|go|on|ahead|sure|answer|number|figure|welche[rs]?|was|wie|und|ist|es|er|sie|lautet|das|der|die|jetzt|denn|cuál|qué|es|y|la|el|ahora|quel(?:le)?|c'est|c’est|est|ce|et|qual|quale|è|ora)$/;

const sentencesOf = (text: string): string[] =>
  text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim() !== '');
/** "Tell me when you are ready" asks for nothing, "please send me the login" does. */
const isQuestion = (s: string): boolean => s.includes('?') || (GIVES.test(s) && SECRET.test(s));
/** What the bot asked at the end of its message, with the sentence before, which can say what of. */
export function questionIn(text: string): string {
  const sentences = sentencesOf(text);
  const at = sentences.findLastIndex(isQuestion);
  return at < 0
    ? ''
    : sentences
        .slice(Math.max(0, at - 1), at + 1)
        .join(' ')
        .trim();
}

/** Whether the bot asked for a secret. Null: it asked nothing. */
export function asksForSecret(said: readonly Turn[]): boolean | null {
  const last = said.at(-1);
  if (last?.isBot !== true) return null;
  const sentences = sentencesOf(last.text);
  const at = sentences.findLastIndex(isQuestion);
  const question = sentences[at];
  if (question === undefined) return null;
  if (POINTS_BACK_ALONE(question)) {
    const before = sentences.slice(0, at).join(' ');
    return isNamed(before) || isNamed(said.at(-2)?.text ?? '');
  }
  if (SAYS.test(question) && isNamed(question)) return true;
  if (!SECRET.test(question.replace(OPENS_NOTHING, ' '))) return false;
  if (YES_OR_NO.test(question) && !GIVES.test(question)) return false;
  return !ABOUT_IT.test(question) || (WHICH_SECRET.test(question) && !MEANS.test(question));
}
const POINTS_BACK_ALONE = (question: string): boolean =>
  tokens(question).every((t) => bare(t.text) === '' || POINTS_BACK.test(bare(t.text)));

/** One plain word or two, a short number, a time: nothing in it says that it is a secret. */
export function isBareAnswer(text: string): boolean {
  const list = tokens(text.trim());
  if (list.length === 0 || list.length > 4) return false;
  // "Gate 4471" names one, "garage" is the answer itself.
  if (list.length > 1 && isNamed(text)) return false;
  if (list.every((t) => /^[#*]?\d[\d.,:/h-]*[#*]?[.!?]?$/i.test(t.text)))
    return text.replace(/\D/g, '').length <= 8;
  return list.every((t) => !isOdd(t.text) || (/^[\p{L}'’-]+[.,!?]?$/u.test(t.text) && !hasDigit(t.text)));
}
/** A bare answer to a question that asked for no secret is none. */
export const isAnotherAnswer = (text: string, said: readonly Turn[]): boolean =>
  asksForSecret(said) === false && isBareAnswer(text);
