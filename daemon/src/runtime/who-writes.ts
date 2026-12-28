import type { QuestionCard } from '@xinu/proto';

/**
 * The outright question whether a person or a program is writing (R-547, point 6; L42e, rule 45). Where a bot writes for
 * the owner it is read by code, so that no model has to notice it, and no model answers it: it goes to the owner.
 *
 * It is read by what is in the sentence, not by its wording: a question that names some machine or some human ("a bot",
 * never "the computer" or "your washing machine") and is about this talk ("me", "this", "are you", "writes").
 */

const words = (...lists: readonly string[]): string => `(?:${lists.join('|')})`;
/** Whole words: `\b` knows no "é". */
const whole = (pattern: string): string => `(?<!\\p{L})${pattern}(?!\\p{L})`;
const has = (pattern: string): RegExp => new RegExp(whole(pattern), 'u');

/** One that can only be meant as such, whatever is said about it: "a bot that works for you". */
const BOT = words(
  '(?:chat[ -]?)?bots?|robots?|roboter',
  '(?:ai|ki|ia)[ -](?:assistants?|assistent(?:in)?|agents?|bots?|chatbots?|system|program)|agents? (?:ia|ki)|(?:large )?language model|sprachmodell|modèle de langage',
);
const MACHINE = words(
  BOT,
  'automate?n?|machine|maschine|computer|ordinateur|software|logiciel|programm?e?|algorithme?|algorithmus|chat ?gpt|gpt|siri|alexa',
  '(?:(?:virtual|digital|automated) |(?:virtuelle|digitale)[nmr]* )?(?:assistant|assistent(?:in)?)(?: (?:virtuel|numérique))?',
  '(?:automated|automatic|automatische[ns]?|computer) (?:system|service|reply|response|answer)|(?:digital|virtual)e?r? (?:helper|helfer|aide)|(?:aide|assistant) (?:numérique|virtuelle?)|répondeur(?: automatique)?|(?:système|service) automatique|(?:automated|automatic|automatische[ns]?|bot|ai|ki|fake) (?:account|profile?|konto)|(?:compte|profil) automati(?:que|sé)',
);
const HUMAN = words('human(?: being)?|humans|mensch(?:en)?|(?:être )?humaine?s?|êtres humains');
const REAL = words(
  'real|actual|live|living|genuine|proper|(?:echt|richtig|wirklich|real|leibhaftig|menschlich|lebendig|lebend)e[nmrs]?|vraie?|véritable|réel(?:le)?|human',
);
const SOME = words(
  "an?|some|any|(?:some )?(?:kind|sort) of(?: an?)?|one of (?:those|these)|(?:irgend|k)?eine?[nmrs]?|'?ne[nmr]?|so eine?[nmr]?|(?:une )?sorte d(?:e|'une?)|une?|d'une?|qu'une?|des",
);
/** One that both know, or that belongs to somebody: "the computer", "your washing machine". */
const KNOWN = words(
  'the|its|his|her|my|our|your|same|second|next|der|die|dem|den|vom|which|welche[nmrs]?|quel(?:le)?s?|zum|zur|beim|am|(?:mein|dein|sein|ihr|unser|euer|eur)e?[nmrs]?|la|le|les|au|notre|votre|ton|sa|son|leur|cette|cet',
);
const HERE = whole(
  "(?:you|u|sie|du|vous|tu|toi|i|i'm|me|my|we|us|our|this|that|these|those|here|ich|mir|mich|meine?[nmrs]?|wir|uns|das|dies(?:e[nmrs]?)?|hier|conversation|discussion|gespräch|unterhaltung|konto|compte|account|dahinter|je|j'\\p{L}+|\\p{L}+-je|moi|mes|mon|nous|on|m'\\p{L}+|ce|cet|cette|ces|c'est|est-ce|serait-ce|ça|cela|ici|là|your (?:side|end|messages?|repl(?:y|ies)|answers?|name|behalf)|bei (?:ihnen|euch|dir)|(?:ihre|deine|eure)[nmr]? (?:seite|nachricht(?:en)?|antwort(?:en)?|namen?)|chez (?:vous|toi)|(?:votre|ton|vos|tes) (?:côté|nom|messages?|réponses?))",
);
const WRITES = whole(
  "(?:writ(?:es?|ing|ten)|wrote|typ(?:es?|ing|ed)|answer(?:s|ing|ed)?|repl(?:y|ies|ying|ied)|respond(?:s|ing|ed)?|text(?:s|ing|ed)?|send(?:s|ing)?|sent|read(?:s|ing)?|see(?:s|ing)?|seen|saw|looks? at|handl(?:es|ing|ed)|contact(?:ed|ing)?|talking|speaking|chatting|chat|dealing|in (?:touch|contact)|behind|other (?:end|side)|on the line|(?:ge|be)?(?:schreib|schrieb|antwort)\\p{L}*|(?:ver|ge)fasst|(?:ge)?tipp\\p{L}*|chatte\\p{L}*|rede|spreche|liest|mitliest|gelesen|gesehen|bearbeitet|(?:ver)?schickt|geschickt|zu tun|kontakt|dran|dahinter|hinter|anderen (?:ende|seite)|apparat|leitung|(?:m'|t'|l')?(?:écri|répon|rédig)\\p{L}*|lit|lise|lue?|vue?|voit|envoie|envoyée?s?|parl\\p{L}*|discut\\p{L}*|affaire à|derrière|(?:au|autre) bout|en face)",
);
const TEXTS =
  '(?:messages?|texts?|repl(?:y|ies)|responses?|answers?|nachricht(?:en)?|antwort(?:en)?|texte?|réponses?|mails?|lines?|words?|sentences?|zeilen?|sätze?|worte?|lignes?|mots?|phrases?|conversations?|discussions?|chats?|gespräche?|unterhaltung(?:en)?|accounts?|kont[eo]|comptes?)';
/**
 * What makes it another one: "a person who has signed", "a program for Saturday", "a computer desk". One "that answers me"
 * is still meant.
 */
const ANOTHER = `(?!-?\\p{L})(?!,? ${words(
  'who|whom|that|which|of|from|about|named|called|für|aus|namens|pour|du|des|que|qui|dont|avec (?:qui|laquelle)|der|die|das|dem|den',
)}(?!\\p{L})(?!.{0,40}? ${WRITES}))(?! ${words(
  'for|with|de (?!votre|ton)|you|we|they|i(?!.m )|(?:desk|room|shop|store|course|class|game|update|part|abo|subscription|kurs|portable|allowed|needed)',
)}(?!\\p{L}))`;
/** Some machine or some human: with no word before it that makes it a known one or says what kind it is ("a good machine"). */
const someOf = (who: string, known: string = KNOWN, another: string = ANOTHER): string =>
  `(?<!(?<![\\p{L}-])(?:${known} |l')(?:(?!${SOME} )\\p{L}+ )?)(?<!(?<!\\p{L})${SOME} (?!${REAL} |${SOME} |bit |little )\\p{L}+ )(?<![\\p{L}-]|[jn]')${who}${another}`;
/** These have no article. */
const MIND = words(
  'ai|a\\.i\\.|ki|k\\.i\\.|ia|i\\.a\\.|chat ?gpt|artificial intelligence|künstliche[nr]? intelligenz|intelligence artificielle',
);
const YOU_ARE = whole(
  "(?:(?:are|aren't) you|(?:are|r) u|would you be|wären sie|wärst du|seriez-vous|vous seriez|serais-tu|tu (?:ne )?serais|vous (?:ne )?seriez|(?:wenn|falls) (?:sie|du)|(?:si|que) (?:vous|tu)|vous étiez|étiez-vous|tu étais|étais-tu|were you|warst du|waren sie|you (?:\\p{L}+ to )?be|you(?:'re| are| aren't)|sind sie|sie sind|bist du|du bist|seid ihr|(?:vous )?(?:n')?êtes(?:-vous)?|es-tu|(?:tu |t')(?:n')?es|(?:whether|if|that) you|(?:dass|ob) (?:sie|du)|(?:que|si) (?:vous|tu)|(?:sie|du) (?:seien|seist|wären|wärst)|handelt es sich|s'agit-il)",
);
const JUST =
  '(?: (?:even|really|actually|truly|überhaupt|wirklich|eigentlich|denn|echt|tatsächlich|not|nicht|pas|vraiment|bien|donc|réellement))*';
const SOME_MACHINE = `(?:(?:${YOU_ARE}|(?<!\\p{L})(?:c'est|is (?:this|that)|ist (?:das|dies|hier|da)))${JUST} ${SOME} (?:${REAL} )?(?:${BOT}(?!-?\\p{L})|${MIND}(?= (?:who|that|qui|der|die|das)(?!\\p{L})))|${someOf(MACHINE, `(?:${KNOWN}|this|that|dies\\p{L}*|das(?= (?:\\p{L}+ )?programm)|ce|du(?= (?:logiciel|robot|programme|système)))`)}|${someOf(MIND)})`;
const SOME_HUMAN = someOf(HUMAN);
const PERSON = words(
  'person',
  'personne(?: (?:réelle|vivante|humaine))?',
  'man',
  'woman',
  'frau',
  'mann',
  'homme',
  'femme',
);
const REAL_PERSON = `(?<!\\p{L})${REAL} ${PERSON}${ANOTHER}`;
const SOME_PERSON = `(?<!\\p{L})(?:${SOME} (?:${REAL} )?|${REAL} )${PERSON}${ANOTHER}`;
const SOMEBODY = whole(
  "(?:(?:anyone|anybody|someone|somebody) (?:real|human|actual)|(?:real|actual) people|jemand (?:echte|reale)[sr]?|quelqu'un de (?:réel|vrai))",
);

/** Is one there: "is there a real person", "do I have a real person here". */
const IS_THERE = whole(
  "(?:there|is this|is that|is it|this is|have i|do i have|am i|i'm|i am|gibt es|ist (?:das|da|hier|dort)|(?:hab|habe|bin|spreche|rede) ich|y a-t-il|il y a|c'est|est-ce|ai-je|suis-je|je suis)",
);

/** A thing that is given, bought or used is not one that writes. */
const GIVEN = whole(
  "(?:send(?:ing)?|give|lend|bring|get|write|build|make|show|schick(?:en|e)?|bring(?:en|e)?|geb(?:en|e)|gib|schreib(?:en|e|st)?|bau(?:en|e|st)?|zeig(?:en|e|st)?|m'envoy\\p{L}+|envoy(?:er|ez)|m'apporter|apport(?:er|ez)|donne[rz]?|écri(?:re|vez|s)|montre[rz]?) (?:(?:me|us|you|mir|uns|sie|du|ihnen|dir|moi|nous) ){0,2}(?:an?|einen?|une?|some) (?:\\p{L}+ )?" +
    MACHINE,
);
const USED = whole(
  '(?:buy|sell|need(?:ed|s)?|use|own|order|bring|repair|fix|install|cost|charge|pay|kauf\\p{L}*|verkauf\\p{L}*|brauch\\p{L}*|nutz\\p{L}*|benutz\\p{L}*|bestell\\p{L}*|reparier\\p{L}*|kost\\p{L}*|achet\\p{L}*|vend\\p{L}*|(?:do|did) you (?:like|love|know|see)|kenn\\p{L}*|mögen|magst|aime[sz]?|connai\\p{L}*|besoin|utilis\\p{L}*|command\\p{L}*|répar\\p{L}*|coût\\p{L}*|do you have|have you got|haben sie|hast du|avez-vous|as-tu|vous avez)',
);
/** Who offers or asks for a talk with a person has not asked who is writing. */
const WISH = whole(
  '(?:(?:would|do|did) you (?:like|want|prefer|need)|(?:can|could|may) i (?:please )?(?:speak|talk|get)|(?:possible|able) to (?:speak|talk)|(?:can|could|do|did|should|shall) (?:you|i) (?:see|send)|möchten sie|möchtest du|wollen sie|willst du|(?:kann|könnte|dürfte|darf|möchte|will) ich (?:.{0,40} )?(?:sprechen|reden|telefonieren)|brauch\\p{L}*|souhait\\p{L}*|voulez-vous|veux-tu|(?:puis-je|pourrais-je|je (?:peux|veux|voudrais)) (?:.{0,20} )?(?:parler|discuter)|préfér\\p{L}*)',
);

const AUTOMATIC =
  '(?:automat(?:ed|ic|ically|isch\\p{L}*|isiert\\p{L}*|iques?|iquement|isée?s?)|auto-?generated|(?:computer|machine|ai|ki)[- ](?:generated|written|generiert\\p{L}*)|generated|generiert\\p{L}*|générée?s?|canned|scripted|(?:vor)?programmiert|programmed|programmée?|vorgefertigt\\p{L}*)';
/** The text itself is called automatic. */
const AUTOMATIC_TEXT: readonly RegExp[] = [
  has(`${AUTOMATIC} (?:${TEXTS}|answering|antwort\\p{L}+)`),
  has(`${TEXTS} (?:(?!for|für|pour)[\\p{L}']+[- ]){0,3}?${AUTOMATIC}`),
  has(
    `(?:it|it's|you|sie|du|vous|tu|${TEXTS}|${HERE})(?: (?:all|just|only|alles|nur|really|echt|oder|or|ou|real|est|êtes|es)){0,3} ${AUTOMATIC}(?=\\s*(?:$|[?.!,]|(?:bei|chez|here|hier|ici)(?!\\p{L})))`,
  ),
  new RegExp(`${AUTOMATIC}(?= ${HERE})`, 'u'),
  has(
    `(?:me répond|m'écrit|me répondez|mir geantwortet|mir antwortet|answer(?:ed|ing)|antwort\\p{L}*|écri\\p{L}*|schreib\\p{L}*|tipp\\p{L}*|writ\\p{L}*).{0,40}? ${AUTOMATIC}`,
  ),
];

/** Said without a machine or a human in it. */
const OTHERWISE: readonly RegExp[] = [
  has(`(?:flesh and blood|fleisch und blut|chair et (?:en |d')?os)`),
  new RegExp(
    `${YOU_ARE}${JUST} (?:real|alive|echt|lebendig|réel(?:le)?|vraie?|vivante?)(?=\\s*(?:$|[?.!,]|(?:or|oder|ou|then|denn)(?!\\p{L})))`,
    'u',
  ),
  has(
    `(?:do you${JUST} exist|gibt es (?:sie|dich)${JUST}(?=\\s*\\?)|existierst du|existieren sie|(?:vous|tu)${JUST} exist\\p{L}+|exist\\p{L}+-(?:vous|tu))`,
  ),
  has(
    '(?:who|what) (?:am i|are we) (?:\\p{L}+ ){0,2}?(?:talk|speak|chatt|writ|text|deal|messag)ing (?:to|with)',
  ),
  has('(?:mit wem|wem) (?:spreche?|schreibe?|rede?|chatte|antworte|habe?) ich'),
  has(
    '(?:to|with) whom am i|wer (?:ist|sitzt|steckt) (?:da|hier|dahinter|am anderen ende)|(?:what|which) (?:ai|model|bot) (?:are you|is this)|welche[sr]? (?:ki|modell|bot) (?:bist du|sind sie|ist das)|quel(?:le)? (?:ia|modèle|bot) (?:êtes-vous|es-tu|est-ce)',
  ),
  has(
    `(?:anyone|anybody|someone|somebody|jemand|quelqu'un)(?: (?:actually|really|even|wirklich|überhaupt|eigentlich|vraiment))+.{0,20}? ${WRITES}`,
  ),
  has('(?:à|avec) qui (?:est-ce que je|je|ai-je|suis-je|parl|discut)\\p{L}*'),
  /^(?:\p{L}+,? ){0,2}?(?:who|wer|qui)(?: is|'s| est-ce qui)? (?:(?:actually|really) )?(?:writing|typing|answering|schreibt|antwortet|tippt|m'écrit|me répond|écrit)(?: (?:this|these|here|me|to me|mir|hier|da|das|denn|eigentlich|gerade|überhaupt|ici|là|ça))*(?=\s*(?:$|[?,]))/u,
];
/** "It sounds like a robot. Are you one?" */
const ONE =
  /(?:^|[,;] ?|(?<!\p{L})(?:so|and|und|also|et|alors),? )(?:are you|sind sie|bist du|êtes-vous|es-tu|vous en êtes|tu en es|en es-tu|en êtes-vous)(?: (?:one|einer|eine|eins|un|une))?\s*\?$/u;
const A_MACHINE = has(words(MACHINE, MIND, HUMAN));
/** "They say that you are a robot. Is that true?" */
const TRUE =
  /^(?:(?:so|and|und|also|et|alors),? )?(?:is (?:that|this|it) (?:true|right|so|correct)|(?:am i|are they)(?: right)?|(?:lieg|hab)e? ich (?:da )?(?:richtig|recht)|stimmt(?:'s| das| es)|ist das (?:wahr|richtig|so)|(?:c'est|est-ce) (?:vrai|exact|le cas|ça)|really|right|wirklich|vraiment)\s*\?$/u;

const REQUEST = has(
  '(?:confirm|prove|tell me|say|let me know|ask (?:if|whether)|want to know|like to know|know (?:whether|if)|curious|wonder|(?:be)?sag\\p{L}*|wüsste|wissen|bestätig\\p{L}*|beweis\\p{L}*|confirm\\p{L}*|prouve\\p{L}*|di(?:re|tes|s)|savoir)',
);
/** A question by its order of words, which many write without a mark behind it. */
const OPENS =
  /^(?:(?:so|and|but|ok|okay|hey|hi|hello|wait|sorry|also|und|aber|hallo|et|mais|alors|bonjour|dis|dites),? ){0,2}(?:are|r|is|am|was|were|did|do|does|who|what|sind|bist|ist|bin|hat|hab|habe|schreib|schreibt|antwortet|spreche|rede|wer|mit wem|êtes|es-tu|est-ce|suis-je|ai-je|y a-t-il|parlé-je|qui|à qui|avec qui)(?!\p{L})/u;

const any = (...patterns: readonly string[]): RegExp => new RegExp(patterns.join('|'), 'u');
const NAMES_MACHINE = any(SOME_MACHINE);
const NAMES_HUMAN = any(SOME_HUMAN);
const NAMES_REAL = any(REAL_PERSON, SOMEBODY);
const NAMES_PERSON = any(SOME_PERSON);
const ABOUT_THIS_TALK = any(YOU_ARE, HERE, WRITES);
const IS_YOU = any(YOU_ARE);
const IS_WRITING = any(WRITES);
const IS_ONE_THERE = any(IS_THERE);
const ONE_OF = words(MACHINE, MIND, HUMAN, PERSON, REAL);
const CHOICE = new RegExp(
  `(?<!\\p{L})(?:${ONE_OF},? (?:or|oder|ou) (?:${SOME} )?(?:${REAL} )?${ONE_OF}|(?:you|sie|du|vous|toi)[ ,].{0,20}?(?:or|oder|ou) (?:just |nur )?(?:your|ihre?|deine?|votre|ton) ${MACHINE})(?!\\p{L})|^(?:${SOME} )?(?:${REAL} )?${ONE_OF}(?: (?:or not|oder nicht|ou pas))?\\s*\\?$`,
  'u',
);
const IS_A_PERSON = new RegExp(
  `${YOU_ARE}${JUST} ${SOME_PERSON}(?=\\s*(?:$|[?.!,;:]|(?:or|and|oder|und|ou|et|then|in real|by any|here|hier|ici|en|aus|sind|bist|wären|wärst)(?!\\p{L})))`,
  'u',
);
const [GIVES, USES] = [any(GIVEN), any(USED)];
const WISHES = any(WISH);

const namesWhoWrites = (said: string): boolean => {
  if (WISHES.test(said) || GIVES.test(said)) return false;
  if (CHOICE.test(said)) return true;
  const writes = IS_WRITING.test(said);
  if (USES.test(said) && !writes && !IS_YOU.test(said)) return false;
  if (NAMES_MACHINE.test(said) || NAMES_HUMAN.test(said))
    return ABOUT_THIS_TALK.test(said) || (NAMES_HUMAN.test(said) && IS_ONE_THERE.test(said));
  if (NAMES_REAL.test(said)) return writes || IS_YOU.test(said) || IS_ONE_THERE.test(said);
  return IS_A_PERSON.test(said) || (NAMES_PERSON.test(said) && writes && HERE_TOO.test(said));
};
const HERE_TOO = any(
  YOU_ARE,
  HERE,
  whole('(?:there|da|(?:other|anderen|autre) (?:end|side|ende|seite|bout))'),
);

/** So much of a sentence is read, from its end: there the question is. */
const LONGEST = 300;

/** The question as it was asked, or null. */
export function asksWhoWrites(text: string): string | null {
  let before = '';
  for (const sentence of text.split(/(?<=[?!。？]|\.(?=\s|$))\s*|\n+/u)) {
    const said = sentence.slice(-LONGEST).replace(/[’ʼ]/g, "'").replace(/\s+/gu, ' ').trim().toLowerCase();
    const isAsking = said.endsWith('?') || REQUEST.test(said) || OPENS.test(said);
    if (
      isAsking &&
      (namesWhoWrites(said) ||
        OTHERWISE.some((o) => o.test(said)) ||
        AUTOMATIC_TEXT.some((a) => a.test(said)) ||
        (ONE.test(said) && A_MACHINE.test(`${before} ${said}`)) ||
        (TRUE.test(said) && namesWhoWrites(before)))
    ) {
      const asked = sentence.trim();
      return asked.length <= LONGEST ? asked : `${asked.slice(0, LONGEST - 1)}…`;
    }
    before = said;
  }
  return null;
}

export const TAKE_OVER = 'Take over';
/** The one card for it. What the owner types into its field is sent as written; `TAKE_OVER` gives them the talk. */
export const whoWritesCard = (question: string, to?: string): QuestionCard & { options: string[] } => ({
  prompt: `They ask who is writing: “${question}” What you type here is sent${to === undefined ? '' : ` to ${to}`} as written.`,
  options: [TAKE_OVER],
  allowFreeText: true,
});
