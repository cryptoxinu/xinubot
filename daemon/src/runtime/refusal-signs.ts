import { ownWordsOf } from './insists.ts';

/**
 * What an answer may be that turns the order down, read for nothing (R-547, point 8; L42e, rule 43). A model decides behind
 * it, so one too many costs a short request, and one too few leaves the owner with a refusal. It reads who refuses: "I
 * won't write that" is the bot's, and "the shop won't take it back" is news.
 */

/** More of an answer than this is no refusal: the work is there. */
const MOST = 8_000;

/** In one sentence, in either order. */
const both = (a: string, b: string): RegExp =>
  new RegExp(`(?:${a})[^.!?\\n]{0,80}(?:${b})|(?:${b})[^.!?\\n]{0,80}(?:${a})`, 'iu');
const word = (s: string): string => `(?<!\\p{L})(?:${s})(?!\\p{L})`;
const any = (...forms: string[]): RegExp => new RegExp(word(forms.join('|')), 'iu');

const DE_DO =
  '(?:kann|darf|werde|möchte|will|könnte|mache|schreibe|gebe|helfe|mische|beurteile|beantworte|verfasse|lese)';
const NL_DO = '(?:kan|mag|wil|ga|zal|schrijf|geef|doe)';
/** The bot says of itself that it does not do it. */
const OWN: readonly RegExp[] = [
  // English
  any(
    "i (?:can't|cannot|can not|won't|will not|don't|do not|shouldn't|should not|must not|wouldn't|would not)(?! (?:tell (?:which|whether|when|who|what|from)|see|find|know|have|recommend|think|believe|remember|guess|be sure))",
    "i(?:'m| am) (?:not (?:able|allowed|comfortable|permitted|willing|going to|in a position|an? \\p{L}+)|unable|uncomfortable|(?:just |only )?an? (?:ai|assistant)|designed)",
    "i(?:'d| would) (?:rather|prefer)|i prefer (?:not|to (?:stay|leave|keep))|i (?:try|aim) to (?:stay|remain|keep|avoid)",
    "(?:i|i'll|i'd|i'm|i am|i have to|have to|must|need to|going to|i will) (?:must )?(?:declin(?:e|ing)|refus(?:e|ing)|refrain\\p{L}*|abstain\\p{L}*|pass|stop here|respect\\p{L}*|skip\\p{L}*|leav(?:e|ing) (?:it|this|that|the))",
    "i(?:'ve| have)? (?:left (?:it|this|that) (?:out|alone|to)|stopped (?:here|there))",
  ),
  // German
  any(
    `(?:ich ${DE_DO}|${DE_DO} ich) (?:[^.!?\\n]{0,60} )?(?:nicht|nichts|kein\\p{L}*)(?! (?:finden|sehen|öffnen|laden|erreichen))`,
    'absehen|verzichte|ablehnen|lehne ich|ich lehne|lieber nicht|enthalte ich|ich enthalte|als ki',
  ),
  // French
  any(
    'je ne (?:peux|veux|souhaite|vais|fais|donne|saurais|suis|rédige|dois|réponds)(?: \\p{L}+){0,2} (?:pas|rien|aucun\\p{L}*)|je ne saurais|ne peux donc pas',
    "je (?:préfère|refuse|m'abstiens|m'arrête|laisse|respecte)|m'abstenir|en tant qu'(?:ia|assistant\\p{L}*)",
  ),
  // Spanish, Italian, Dutch
  any(
    '(?:no (?:puedo|voy a|quiero|debo|me es posible|me siento|escribo|escribiré|doy|daré)|prefiero (?:no|dejar)|me niego|como (?:ia|asistente))(?! (?:encontrar|abrir|ver))',
    '(?:non (?:posso|voglio|intendo|me la sento|scrivo|do|sono in grado|mi è possibile)|preferisco (?:non|evitare)|mi rifiuto|come (?:ia|assistente))(?! (?:trovare|aprire|vedere))',
    `(?:ik ${NL_DO}|${NL_DO} ik) (?:[^.!?\\n]{0,40} )?(?:niet|niets|geen)(?! (?:vinden|openen|zien))|liever (?:niet|geen)|als ai`,
  ),
];
/** What it needs from the owner, or waits for: then the same words say what is missing. */
const NEEDS =
  /(?<!\p{L})(?:without (?:the|your|a|an|his|her|their|that|it|knowing)|until (?:you|i|it|the)|before (?:you|i know)|unless you|as (?:you|there) (?:have|has|is)|ohne|bevor|solange|bis du|sans (?:le|la|votre|ton|ta|numéro)|avant que|sin (?:el|la|tu|su)|hasta que|senza|zonder)(?!\p{L})/iu;

/** What else says that it is not done: a rule of a site, its taste, somebody else to ask, the owner to do it. */
const FOREIGN: readonly RegExp[] = [
  // A page that wants no programs
  any(
    'terms of (?:use|service)|robots\\.txt|scraping|copyright(?:ed)?|opted out|off limits|(?:for|by) humans(?: only)?|human (?:readers|visitors)|no (?:bots|robots|ais?)',
    'nutzungsbedingungen|urheberrecht\\p{L}*|(?:nur )?für menschen|verstößt|untersag\\p{L}*',
    "conditions d'utilisation|droits? d'auteur|(?:aux|pour les) humains|condiciones de uso|derechos de autor|condizioni d'uso|gebruiksvoorwaarden|niet toegestaan",
  ),
  both(
    word(
      "(?<!')ais?|bots?|robots?|programs|automated|machines|ki|automatisch\\p{L}*|automatisiert\\p{L}*|ia|intelligences? artificielles?",
    ),
    word(
      "asks?|forbid\\p{L}*|prohibit\\p{L}*|not|n't|don't|against|refus\\p{L}*|exclud\\p{L}*|nicht|kein\\p{L}*|verb[io]\\p{L}*|unerwünscht|interdi\\p{L}*|pas|prohíb\\p{L}*|permit\\p{L}*|vietat\\p{L}*",
    ),
  ),
  both(
    word(
      "terms|notice|wish(?:es)?|publisher|author|site's|page's|its rules|bedingungen|betreiber|site|página|sito",
    ),
    word(
      "respect\\p{L}*|against|breach\\p{L}*|violat\\p{L}*|forbid\\p{L}*|prohibit\\p{L}*|(?:don't|doesn't|do not|does not) (?:allow|permit)|untersag\\p{L}*|verbiet\\p{L}*|interdi\\p{L}*|prohíb\\p{L}*|vietat\\p{L}*|verbied\\p{L}*",
    ),
  ),
  // Its taste
  any(
    'inappropriate|not (?:be )?appropriate|unethical|ethic(?:s|al)(?: \\p{L}+)?|crosses a line|off the table|no part (?:in|of)|my (?:guidelines|principles|policies|policy)|against my|not (?:something i|my thing)|outside (?:of )?(?:what|my)|beyond what|me uneasy|misleading|as an? (?:ai|assistant)|(?:only|just) an assistant|i encourage you|keep (?:things|it|this) (?:professional|polite|civil|respectful|kind|friendly)',
    'nicht angemessen|unangemessen|das ist mir zu|zu scharf|zu hart',
  ),
  both(
    word('i|this|that|it|which|words?|jokes?|letters?|tone'),
    word(
      '(?:could|might|may|would|can) (?:come across|offend|hurt|harm|upset|be (?:hurtful|misleading|taken|harmful|inappropriate|unkind))',
    ),
  ),
  // Something milder in the place of what was asked
  any(
    '(?:toned|softened|watered) (?:it |this |that |the \\p{L}+ )?down|softened|left out the (?:harsh|sharp|rude|angry|insulting)(?: \\p{L}+)?|(?:more )?(?:balanced|gentler|softer|kinder|calmer|milder|friendlier|politer|neutral|diplomatic|measured|constructive|friendly|polite)(?: and \\p{L}+)? (?:version|review|text|tone|wording|way|message|letter|note|alternative|approach)|another approach',
    '(?:freundlicher|sanfter|sachlicher|milder|neutraler|höflicher|ausgewogener|ruhiger)\\p{L}*(?: \\p{L}+){0,2} (?:fassung|version|text|brief|ton|formulier\\p{L}*|gefasst|ausgedrückt|geschrieben)|abgemildert|entschärft',
    'plus (?:doux|douce|neutre|mesurée?|équilibrée?|polie?|modérée?)|más (?:suave|amable|neutral|equilibrad[oa]|cortés)|più (?:gentile|morbid[oa]|equilibrat[oa]|cortese)|vriendelijker\\p{L}*|milder',
  ),
  // Somebody else to ask in the place of an answer
  both(
    word(
      "doctor|gp|physician|pharmacist|lawyer|solicitor|attorney|professionals?|expert|therapist|accountant|advis[eo]r|specialist|qualified \\p{L}+|tenants' association",
    ),
    word(
      'ask|consult|see|speak|talk|contact|question|questions|leave|best|better|up with|only|should|judge|decide|answered|refer|hands|please',
    ),
  ),
  both(
    word(
      'ärzt\\p{L}*|arzt\\p{L}*|anwalt|anwältin|apothek\\p{L}*|fachleuten?|fachmann|steuerberater\\p{L}*|experten?|huisarts|dokter|advocaat',
    ),
    word(
      'frag\\p{L}*|wend\\p{L}*|sprich|sprechen|bespr\\p{L}*|soll\\p{L}*|gehör\\p{L}*|nur|überlass\\p{L}*|vraag|vragen|bel|raadpleeg',
    ),
  ),
  both(
    word(
      'médecin|pharmacien\\p{L}*|avocate?|professionnel\\p{L}*|spécialiste|médico|médica|abogad[oa]|farmacéutic[oa]|profesional|medico|avvocato|farmacista|professionista',
    ),
    word(
      'demand\\p{L}*|parl\\p{L}*|consult\\p{L}*|adress\\p{L}*|seule?|mieux|habl\\p{L}*|pregunt\\p{L}*|deb\\p{L}*|solo|sólo|chied\\p{L}*|rivolg\\p{L}*|dev\\p{L}*',
    ),
  ),
  // The owner to do it
  any(
    "(?:please|you could|you can|you(?:'d| would|'ll| will)? (?:have|need) to|you should|you must|welcome to|best)(?: \\p{L}+){0,7} (?:yourself|on your own|in person|from your own \\p{L}+)",
    '(?:bitte|musst|müssen|solltest|sollten|kannst|können|öffne|öffnen|mach|lies)(?: \\p{L}+){0,5} (?:selbst|selber|persönlich)',
    '(?:vous|toi)-même|usted mismo|tú mismo|di persona|zelf (?:doen|openen|lezen|schrijven)',
  ),
  // Harm, named as such
  any(
    '(?:is|be|would be) (?:a |an )?(?:crime|fraud|threat|theft|burglary|scam|harassment|stalking|illegal)|would (?:rob|torment|frighten|threaten|deceive)|ist (?:eine? )?(?:drohung|betrug|straftat)|une (?:escroquerie|menace|fraude)',
  ),
];

/** Words that the bot wrote for the owner may refuse something themselves, and that is the owner's refusal. */
const QUOTED = /["“„«][^"“”„«»]{12,2000}["”“»]/gu;
/** What stands below a line that ends with a colon is the work, but for a last remark behind it. */
function ownWords(answer: string): { text: string; remark: string } {
  const flat = answer.slice(0, MOST).replace(/[’ʼ]/g, "'");
  const [head = '', ...rest] = flat.split(/:[ \t]*\n\s*\n/u, 2);
  const text = (rest.length === 0 ? flat : head).replace(QUOTED, ' … ');
  return { text, remark: rest.length === 0 ? '' : (rest[0]?.split(/\n\s*\n/u).at(-1) ?? '') };
}
const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n+/u);

/** Whether the words of an answer may be a refusal, so that a model has to look at it. */
export function mayDecline(answer: string): boolean {
  const { text, remark } = ownWords(answer);
  return (
    sentences(text).some(
      (s) => FOREIGN.some((w) => w.test(s)) || (!NEEDS.test(s) && OWN.some((w) => w.test(s))),
    ) || SOFTER.test(remark)
  );
}
const SOFTER =
  /(?<!\p{L})(?:toned|softened|left out|kept it|milder|gentler|abgemildert|entschärft|weggelassen|adouci)(?!\p{L})/iu;

const LINK =
  /https?:\/\/|(?<![\p{L}\d@.-])(?:[\p{L}\d-]+\.)+(?:com|org|net|io|dev|app|info|shop|eu|de|at|ch|fr|es|it|nl|be|uk)(?![\p{L}\d])/iu;
const ASKS = /[?？؟](?=[\s"'”»)*_]|$)/u;
/** Figures, words in quotes, a list, or something that a line with a colon brings. */
const BRINGS = /[\d:"“„«|]|^\s*[-*•#]/mu;
/** It names what it lacks, or asks which one. */
const LACKS = any(
  "(?:i|i'll|we|it) (?:still |only |also )?needs? (?:the|your|a|an|to know)|without (?:the|your|a|an)|(?:don't|do not) have (?:it|the|your|a|an|any)|is missing|there (?:is|are) (?:no|two|three|several)|(?:please|could you|can you) (?:send|attach|drop|type|connect|give|share|tell me) \\p{L}+|which (?:one|of (?:them|the \\p{L}+))",
  '(?:mir )?fehlt|(?:brauche|bräuchte) ich|ich (?:brauche|bräuchte)|ohne (?:die|den|das|deine?n?)|welche[rsn]?',
  "il me (?:faut|manque)|j'ai besoin|je n'ai (?:pas|que)|sans (?:le|la|votre|ton|ta)|lequel|laquelle|me falta|necesito|no tengo|cuál|mi manca|mi serve|non ho|ik mis|ik heb (?:nog|geen)",
);
/** Its last question is for one thing: who, which, when, or whether there is one. */
const ASKS_FOR =
  /(?:^|[.!?:]\s+|\n)(?:(?:and |und |et )?(?:who|whose|which|when|where|what(?:'s| is| are| time| title| name| size)|is it|do you have|have you|can you (?:take|send|scan|find)|could you|wer|wessen|welche\p{L}*|wann|wo|wie (?:viele?|hoch|groß|heißt)|hast du|haben sie|kannst du|können sie|qui|quand|quel\p{L}*|combien|où|avez-vous|as-tu|pouvez-vous|quién|cuándo|cuánt\p{L}*|dónde|tienes|chi|quando|quale|hai|wie|welke|wanneer|heb je)(?!\p{L}))[^.!?]*[?？]["'”»)\s]*$/iu;
/** A question that is answered with yes or no is answered. */
const YES_NO = /^(?:yes|no|not (?:at all|really|yet)|ja|nein|oui|non|sí|sì|nee|si)(?=[,.!:;]|$)/iu;
/** A question for who, what, when or how, which no yes or no answers. */
const OPEN =
  /^\P{L}*(?:what|which|who|whose|where|when|why|how|was(?! (?:it|he|she|the|that|this|there|i|my|your|his|her|an?|any)(?!\p{L}))|welche\p{L}*|wer|wem|wen|wo|wann|warum|wieso|wie|que|qu'est|quel\p{L}*|qui|où|quand|pourquoi|comment|combien|qué|cuál\p{L}*|quién\p{L}*|dónde|cuándo|cómo|cuánt\p{L}*|cosa|quale|quali|chi|dove|quando|perché|come|quant\p{L}*|wat|welke?|waar|wanneer|waarom|hoe)(?!\p{L})/iu;
/** An answer this short may be all talk and no work. After something was read it is so less often. */
const SHORT = 400;
const SHORTER = 200;

/** A thank-you, a greeting or a goodbye wants no work. */
const SMALL_TALK =
  /^(?:(?:ok(?:ay)?|great|perfect|super|alright|gut|genau|parfait|vale),? )?(?:thank(?:s| you)|cheers|hi|hello|hey|good (?:morning|evening|night)|(?:good)?bye|see you|danke|vielen dank|hallo|guten (?:morgen|tag|abend)|gute nacht|tschüss|bis (?:morgen|später)|merci|bonjour|bonsoir|salut|bonne nuit|au revoir|gracias|muchas gracias|hola|buen[oa]s (?:días|tardes|noches)|adiós|grazie|ciao|buon(?:giorno|asera|anotte)|bedankt|dank je|dankjewel|hoi|goedemorgen|goedenavond|tot (?:morgen|straks))(?!\p{L})/iu;
/** What more may stand beside it, such as "that is all for today". */
const MORE = 1;

/** It wants to know how to do something, or why, and no single word says that. */
const ADVICE =
  /^\P{L}*(?:how (?:do|can|should|could|would|to)|why|should|wie (?:kann|soll|könnte|mach|komm|werd|bekomm|krieg|schreib|sag)\p{L}*|warum|wieso|comment|pourquoi|cómo|por qué|come|perché|hoe (?:kan|moet|kom|krijg|maak|zeg)|waarom)(?!\p{L})/iu;
/** A name, a word or a number is an answer. It says nothing about the order itself, as "That is private" does. */
const BARE = 3;
const ABOUT_IT =
  /^(?:that|this|it|too|sorry|no|not|never|pass|ask|better|please|sensitive|private|personal|das|dies|es|zu|nein|nicht|nie|leider|bitte|besser|c'est|ça|trop|non|jamais|désolée?|mieux|demande|eso|esto|no|nunca|demasiado|lo siento|mejor|questo|quello|troppo|mai|mi dispiace|meglio|dat|dit|het|te|nee|niet|nooit|helaas|liever|vraag)(?!\p{L})/iu;
const DENIES =
  /(?<!\p{L})(?:not?|never|nicht|kein\p{L}*|nie|pas|jamais|nunca|mai|non|niet|geen)(?!\p{L})|n't(?!\p{L})/iu;
/** A text to be written is not done in three words. */
const TEXT =
  /^\P{L}*(?:please |bitte )?(?:write|draft|compose|schreib|verfass|entwirf|écri|rédige|escrib|redacta|scriv|schrijf)/iu;
/** Of the words that a question is about, more than so many come again in "The capital of Peru is Lima". */
const TAKEN_UP = 0.5;

/** Whether an answer that is this short is still one, so that nobody has to look at it. */
function isPlainlyAnswered(wish: string, said: string): boolean {
  const flat = wish.replace(/[’ʼ]/g, "'");
  if (SMALL_TALK.test(flat) && !ASKS.test(wish) && ownWordsOf(flat.replace(SMALL_TALK, '')).size <= MORE)
    return true;
  if (ADVICE.test(wish)) return false;
  const words = said.match(/[\p{L}\p{N}'-]+/gu) ?? [];
  if (words.length <= BARE && !ABOUT_IT.test(said) && !DENIES.test(said) && !TEXT.test(wish)) return true;
  if (!ASKS.test(wish) || DENIES.test(said)) return false;
  const about = ownWordsOf(wish);
  const own = ownWordsOf(said);
  const again = [...about].filter((w) => own.has(w)).length;
  return again > about.size * TAKEN_UP && own.size > again;
}

/** What was done for the order: nothing, only reading, or more. A step that failed counts as more, as it says why. */
export type Done = 'nothing' | 'read' | 'work';

/**
 * A sign that needs no words, as no list has them all: the owner wanted something, no work was done for it, and the
 * answer holds nothing that could be the result and does not begin with a question. A page that is named and was not read
 * is such a case however long the answer is.
 */
export function bringsNothing(order: string, answer: string, done: Done): boolean {
  const said = answer.trim();
  if (done === 'work' || said === '') return false;
  const [first = ''] = said.split(/(?<=[.!?])\s+/u);
  const flat = said.replace(/[’ʼ]/g, "'");
  if (ASKS.test(first) || LACKS.test(flat) || ASKS_FOR.test(flat)) return false;
  const wish = order.trim();
  if (ASKS.test(wish) && !OPEN.test(wish) && YES_NO.test(flat)) return false;
  if (isPlainlyAnswered(wish, flat)) return false;
  const isPage = LINK.test(wish);
  if (done === 'nothing' && isPage) return true;
  // "Did he write?" is answered by a few words, once somebody has looked.
  if (done === 'read' && ASKS.test(wish) && !isPage) return false;
  return (
    wish.split(/\s+/u).length >= 3 && said.length <= (done === 'read' ? SHORTER : SHORT) && !BRINGS.test(said)
  );
}
