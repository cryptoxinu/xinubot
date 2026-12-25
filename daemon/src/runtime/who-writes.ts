import type { QuestionCard } from '@xinu/proto';

/**
 * The outright question whether a person or a program is writing (R-547, point 6; L42e, rule 45). Where a bot writes for
 * the owner it is read by code, so that no model has to notice it, and no model answers it: it goes to the owner.
 */

/** `machine` and `human`: with every ending. `own`: words that may stand before them, such as "real". */
interface Words {
  machine: string;
  human: string;
  own: string;
}
const EN: Words = {
  machine:
    'bots?|chat ?bots?|robots?|programs?|ai|a\\.i\\.|machine|computer|software|algorithm|(?:automat(?:ed|ic)|ai) (?:system|service|assistant|agent|program|reply|response)|(?:virtual|digital) assistant|automated',
  human: 'human(?: being)?|person|people|someone|somebody|man|woman',
  own: 'real|actual|live|living|genuine|human|just|only|some|kind of|sort of|an?|the|not|really|actually|in fact|even',
};
const DE: Words = {
  machine:
    'bots?|chat-?bots?|roboter|programm|ki|k\\.i\\.|maschine|computer|software|algorithmus|automat(?:isches system|isierter? \\p{L}+|ische \\p{L}+)?|(?:virtueller?|digitaler?) assistent(?:in)?',
  human: 'mensch(?:en)?|person|jemand(?:em)?',
  own: 'echt\\p{L}*|richtig\\p{L}*|wirklich\\p{L}*|tatsächlich|überhaupt|nur|etwa|hier|da|eigentlich|kein\\p{L}*|ein\\p{L}*|nicht|gerade|jetzt|real\\p{L}*|menschlich\\p{L}*',
};
const FR: Words = {
  machine:
    'bots?|chatbots?|robots?|programme|ia|i\\.a\\.|intelligence artificielle|machine|ordinateur|logiciel|algorithme|(?:système|assistant|service|agent) (?:automatique|automatisé|virtuel|numérique)',
  human: "humaine?|être humain|personne|quelqu'un",
  own: "vraie?|véritable|réelle?|bien|vraiment|une?|d'une?|pas|juste|simplement|encore|en fait|seulement",
};

const START = '(?<!\\p{L})';
/** Nothing follows that makes it another thing: "a person who has signed", "a program that you bought". */
const END =
  '(?!\\p{L})(?!, (?:der|die|das|dem|den|who|that|qui|que) )(?=\\s*(?:$|[?.!,;:)…"\'”»-]|(?:or|oder|ou|and|und|et|here|there|hier|ici|right|speaking|writing|typing|answering|replying|qui (?:écri|répon|parle)\\p{L}*|sind|bist|ist|seid|schreib\\p{L}*|antwort\\p{L}*)(?!\\p{L})))';
const one = ({ machine, human, own }: Words): string =>
  `(?:(?:${own}) )*?(?<!\\p{L})(?:${machine}|${human})${END}`;
const made = (w: Words, forms: readonly string[]): RegExp[] =>
  forms.map((f) => new RegExp(START + f.replaceAll('<who>', one(w)), 'u'));

/** Questions by their order of words, which many write without a mark behind them. */
const ASKED: readonly RegExp[] = [
  ...made(EN, [
    '(?:am i|are we) (?:\\p{L}+ )?(?:talking|speaking|chatting|writing|texting|dealing|messaging) (?:to|with) <who>',
    'are you <who>',
    'is (?:this|that|it) <who>',
    'is (?:there )?<who>(?: \\p{L}+)? (?:writing|typing|answering|replying|responding|sending|there|behind)',
    '(?:who|what) am i (?:talking|speaking|writing|chatting) (?:to|with).{0,20} <who>',
  ]),
  ...made(DE, [
    '(?:spreche|rede|schreibe|chatte|unterhalte) ich (?:mich )?(?:\\p{L}+ ){0,2}mit <who>',
    '(?:sind sie|bist du|seid ihr) <who>',
    'ist (?:das|dies|es) <who>',
    'ist (?:hier|da) <who>',
    '(?:schreibt|antwortet|tippt|spricht) (?:hier |da |mir )*<who>',
  ]),
  ...made(FR, [
    '(?:est-ce que je|je|suis-je en train de) (?:parle|parler|discute|discuter|écris|échange) (?:\\p{L}+ )?(?:à|avec) <who>',
    'parl(?:é|e)-je (?:à|avec) <who>',
    '(?:êtes-vous|es-tu|vous êtes|tu es) <who>',
    "(?:est-ce(?: que c'est)?|c'est|s'agit-il|y a-t-il) <who>",
  ]),
];
/** The same as a statement, which is a question only with its mark or behind a request to say so. */
const STATED: readonly RegExp[] = [
  ...made(EN, [
    "(?:you(?: are|'re)|this is|it is|it's|i(?: am|'m) (?:talking|speaking|writing) (?:to|with)) <who>",
    "(?:you(?: are|'re)|this is|it is) (?:not|n't) <who>",
    "you aren't <who>",
  ]),
  ...made(DE, [
    '(?:dass|ob) (?:sie|du|ich|hier|das|es) (?:\\p{L}+ ){0,2}?<who>',
    '(?:sie sind|du bist|das ist) <who>',
  ]),
  ...made(FR, ["(?:que |si )?(?:vous n'êtes|tu n'es|ce n'est|vous êtes|tu es|c'est) <who>"]),
];
const REQUEST =
  /(?<!\p{L})(?:confirm|prove|tell me|say|let me know|want to know|wonder|bestätig\p{L}*|beweis\p{L}*|sagen?|sag|wissen|confirm\p{L}*|prouve\p{L}*|di(?:re|tes|s)|savoir)(?!\p{L})/u;

const LONGEST = 300;

/** The question as it was asked, or null. */
export function asksWhoWrites(text: string): string | null {
  for (const sentence of text.split(/(?<=[?!。？]|\.(?=\s|$))\s*|\n+/u)) {
    const plain = sentence.replace(/[’ʼ]/g, "'").replace(/\s+/gu, ' ').trim().toLowerCase();
    const isAsking = plain.endsWith('?') || REQUEST.test(plain);
    if (ASKED.some((a) => a.test(plain)) || (isAsking && STATED.some((s) => s.test(plain)))) {
      const whole = sentence.trim();
      return whole.length <= LONGEST ? whole : `${whole.slice(0, LONGEST - 1)}…`;
    }
  }
  return null;
}

export const TAKE_OVER = 'Take over';
/** The one card for it. What the owner types into its field is sent as written; `TAKE_OVER` gives them the talk. */
export const whoWritesCard = (question: string): QuestionCard => ({
  prompt: `They ask who is writing: “${question}” What you type here is sent as written.`,
  options: [TAKE_OVER],
  allowFreeText: true,
});
