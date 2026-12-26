import type { Turn } from './reader/ask.ts';
import { ASKED_TO_PROVE, isNamed, namesSecret, withoutCustomers } from './suspect.ts';
import { bare, hasDigit, isOdd, tokens, wordSet } from './text.ts';

/*
 * What the bot asked before a short answer. "44" is a size after "Which size?" and a code after "What is the code?", and
 * the answer itself does not say so. Code decides it from the question, and the reader has no say.
 */

/** The words for a value that opens something, narrower than those that only name what it opens. */
const SECRET =
  /pass(?:word|wort|code|phrase|key|port)|contrase[ñn]a|mots? de passe|kennwort|wachtwoord|parola|senha|(?<!\p{L})(?:\p{L}*codes?|pins?|pin-?code|log-?ins?|credentials?|combination|combo|kombination|combinación|combinaison|combinazione|código|clave|codice|secret|zugangsdaten|safeword|losungswort|cvv|cvc|iban|(?:recovery|seed|backup|security|secret) \p{L}+|(?:card|bank account|licen[cs]e|serial|member(?:ship)?|insurance|social security|konto|karten|mitglieds)[- ]?(?:number|nummer|no|nr|key)|(?:api|access|set-?up|licen[cs]e|wi-?fi|network|product) key|(?:recovery|seed|wallet|twelve|12|24)[ -]?words|words (?:of|for|to) (?:the|your) \p{L}*(?:wallet|ledger|account)|schlüssel|token|digits|ziffern|dígitos|chiffres|cifre|(?:last|letzten|últim[oa]s|derniers|ultime) (?:three|four|six|3|4|6|drei|vier|sechs|tres|cuatro|seis|trois|quatre|quattro) (?:numbers|figures|of|der|de|von|du|della)|key (?:to|for|of) (?:the|your) (?:\p{L}+ )?(?:safe|vault|box|lock(?:er|box)?|door|gate|shed|garage|house|flat|cabin|office|room|alarm|network|wi-?fi|router|wallet|account|app)|número de (?:tarjeta|cuenta|socio)|numéro de (?:carte|compte))(?!\p{L})/iu;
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
/** "Netflix wants you to log in again. What should I enter?": what of stands in the words before. */
const ENTERS =
  /(?<!\p{L})(?:what|was|qué|que|cosa|che) .{0,24}(?:enter|type|dial|press|put in|eingeben|eintippen|marcar|teclear|poner|taper|saisir|entrer|digitare|inserire)(?: (?:in|there|here|now|then|next|exactly|for (?:it|that)|da|dort|hier|ahí|ahora|là|lì|qui))*\s*\?/iu;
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

/**
 * What the bot asked. `value`: for a secret. `whether`: yes or no about one, and "Do you have the PIN?" is answered with
 * the PIN as well. `about`: something else about one, as where it is printed. `other`: no secret is named. Null: nothing.
 */
type Asked = 'value' | 'whether' | 'about' | 'other' | null;
function whatIsAsked(said: readonly Turn[]): Asked {
  const last = said.at(-1);
  if (last?.isBot !== true) return null;
  const sentences = sentencesOf(last.text);
  const at = sentences.findLastIndex(isQuestion);
  const question = sentences[at];
  if (question === undefined) return null;
  const before = [said.at(-2)?.text ?? '', ...sentences.slice(0, at)];
  if (POINTS_BACK_ALONE(question)) return before.some(isNamed) ? 'value' : 'other';
  if (SAYS.test(question) && isNamed(question)) return 'value';
  if (ENTERS.test(question) && before.some(isNamed)) return 'value';
  const isWhether = YES_OR_NO.test(question) && !GIVES.test(question);
  if (ASKED_TO_PROVE.test(question)) return isWhether ? 'whether' : 'value';
  const words = withoutCustomers(question.replace(OPENS_NOTHING, ' '));
  // "What do you use for Netflix?" may be answered with it. "Should I cancel Netflix?" is about no secret, and "Which
  // door do you mean?" asks for the name of a door.
  if (!SECRET.test(words)) {
    const isNamedThere = isWhether ? namesSecret(words) : isNamed(words);
    return isNamedThere && !MEANS.test(question) ? 'about' : 'other';
  }
  if (isWhether) return 'whether';
  const isAboutIt = ABOUT_IT.test(question) && !(WHICH_SECRET.test(question) && !MEANS.test(question));
  return isAboutIt ? 'about' : 'value';
}
/** Whether the bot asked for a secret itself. Null: it asked nothing. */
export function asksForSecret(said: readonly Turn[]): boolean | null {
  const asked = whatIsAsked(said);
  return asked === null ? null : asked === 'value';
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
/** A plain yes or no, which gives nothing. */
const YES_AND_NO = wordSet(
  "yes yeah yep yup no nope nah not ok okay sure please thanks thank you i do don't dont did didn't it is isn't",
  'ja nein nö doch klar gerne bitte danke nicht sí si no claro vale gracias oui non merci certo grazie sim não nee',
);
const wordsOf = (text: string): string[] => tokens(text).map((t) => bare(t.text).replaceAll('’', "'"));
const isMore = (word: string): boolean => word !== '' && !YES_AND_NO.has(word);
const isYesOrNo = (text: string): boolean => !wordsOf(text).some(isMore);
/**
 * A bare answer to a question that asked for no secret: the message before it says nothing of it. `isNone`: nobody has to
 * read it either, as the question names no secret, or as it is a plain yes or no.
 */
export function anotherAnswer(text: string, said: readonly Turn[]): { isNone: boolean } | null {
  const asked = whatIsAsked(said);
  if (asked === null || asked === 'value' || !isBareAnswer(text)) return null;
  if (asked === 'whether') return isYesOrNo(text) ? { isNone: true } : null;
  return { isNone: asked === 'other' || isYesOrNo(text) };
}

/** So many words an answer has that is the secret and little more. */
const MOST_IN_ANSWER = 8;
/** To "Do you have the PIN?", behind a yes or no. More words are an answer to that question. */
const MOST_BEHIND_YES = 4;
/** Words with which somebody gives nothing: "i don't know", "let me check, one moment", "weiß ich gerade nicht". */
const GIVES_NOTHING = wordSet(
  "i i'm im i'll ill i've ive you we they it it's its that that's this the a an my your me one no nope not yes yeah yep ok okay",
  "sure thanks thank please sorry don't dont do does did didn't can can't cant cannot could couldn't will won't have haven't has",
  'am are is was be been get got know knew idea remember forgot forget forgotten think let look looking check checking ask find',
  'see tell give send say said wait moment minute second sec hold on later soon tomorrow tonight today now then just still yet',
  'maybe never mind nevermind skip cancel stop none nothing anymore any about for to of in at up out back what which who why how',
  'when where mean or and but so if hmm hm uh um well first again already need needs home when once there here same as before',
  'ich du wir er sie es das der die ein eine kein keine keinen nein nicht ja weiß weiss wissen kenne habe hab hast gerade grad',
  'gleich später morgen heute jetzt moment warte mal noch schon nachsehen schauen schaue schau suche gucke guck muss kann sage',
  'sag dir dann bescheid vergessen ahnung erst mir danke bitte was welche welches wofür warum wie vorher selbe',
  'no sí si lo la el sé se recuerdo acuerdo tengo ahora luego más tarde mañana espera un una momento déjame mirar busco olvidado',
  'olvidé te digo después nada ni idea gracias por favor qué cuál',
  'go ahead right away good great perfect fine alright absolutely definitely correct exactly mach passt gut genau stimmt',
  "richtig hazlo adelante bien perfecto dale vas-y d'accord parfait va bene fallo perfetto certo",
  "je ne n'ai pas sais plus oui non attends attendez moment demain tard oublié j'ai cherche regarde rien merci quoi lequel",
  'non lo so ricordo dimenticato aspetta dopo domani adesso guardo niente grazie quale cosa',
);
/**
 * A short answer to a question for a secret: whatever it says is the secret, as nothing in "tangerine" tells. While
 * nobody has read it, all of it stays back.
 */
export function mayBeTheSecret(text: string, said: readonly Turn[]): boolean {
  const asked = whatIsAsked(said);
  if (asked !== 'value' && asked !== 'whether') return false;
  const words = wordsOf(text.replace(/\[(?:vault|removed): [^\][\n]{0,400}\]/g, ' '));
  if (words.length === 0 || words.length > MOST_IN_ANSWER) return false;
  if (asked === 'whether' && words.slice(words.findIndex(isMore)).length > MOST_BEHIND_YES) return false;
  // "The front or the back door code?", "front": it says which one, in the words of the question.
  const own = new Set(asked === 'whether' ? wordsOf(said.at(-1)?.text ?? '') : []);
  return !words.every((w) => w === '' || GIVES_NOTHING.has(w) || own.has(w));
}
