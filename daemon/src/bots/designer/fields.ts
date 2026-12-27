import { isStop, wordsOf } from '../../memory/retrieve/stems.ts';

/** What a bot has to be known by before it is drafted (rule 23). */
export const FIELDS = ['outcome', 'space', 'people', 'tools', 'never', 'unasked'] as const;
export type Field = (typeof FIELDS)[number];

/** Something that the owner has said on the way to a bot, and where. */
export type Heard =
  | { id: string; words: string; isWish: boolean }
  /** What they answered on a card. */
  | { id: string; prompt: string; answer: string };
export interface Filled {
  /** By the id of the message or card that said it first. */
  said: Partial<Record<Field, string>>;
  /** What is taken where nothing was said (rule 36). */
  taken: Partial<Record<Field, string>>;
  /** What neither gives: only this may be asked. */
  open: Field[];
}

const word = (inside: string): string => `(?<![\\p{L}\\p{N}])(?:${inside})(?![\\p{L}\\p{N}])`;
const any = (...all: string[]): RegExp => new RegExp(all.map(word).join('|'), 'iu');

const BOT = any(
  '(?:chat)?bots?|assistants?|agents?|helpers?',
  'assistent(?:in|en)?|helfer(?:in)?|asistente|agente|ayudante',
);
export const speaksOfBot = (words: string): boolean => BOT.test(words);

const WRITES = word(
  [
    'writes?|writing|sends?|sending|(?:e-?)?mails?|messages?|texts?|repl(?:y|ies|ying)|answers?|answering|talks?',
    'contacts?|invites?|reminds?|tells?|informs?|schreib\\p{L}*|schick\\p{L}*|antwort\\p{L}*|écri\\p{L}*',
    'envoi\\p{L}*|répond\\p{L}*|escrib\\p{L}*|env[ií]\\p{L}*|respond\\p{L}*',
  ].join('|'),
);
const SOMEBODY = word(
  [
    'nobody|no one|anyone|anybody|me|us|customers?|clients?|guests?|team|colleagues?|co-?workers?|suppliers?',
    'vendors?|family|parents?|friends?|organi[sz]ers?|speakers?|landlords?|tenants?|neighbou?rs?|accountants?',
    'boss|teachers?|doctors?|agency|agencies|niemand(?:em|en)?|mir|uns|kunden|kollegen|gästen?|familie',
    'personne|moi|nous|équipe|famille|nadie|nosotros|clientes|equipo|familia',
  ].join('|'),
);
/** How each stands in the words of the owner. What a bot is for is read by itself. */
const SAYS: Record<Exclude<Field, 'outcome'>, RegExp[]> = {
  space: [any('(?:work|personal) space|both spaces|(?:in|for) (?:work|personal)')],
  people: [
    new RegExp(`${WRITES}[^.!?;\\n]{0,40}?${SOMEBODY}`, 'iu'),
    any('(?:only|just) (?:for |to |with )?me|nur (?:für |an )?mich'),
    // A name has a capital, so this one minds them.
    /\b(?:writes?|sends?|mails?|talks?|repl(?:y|ies)) (?:[\p{L}]+ ){0,2}to \p{Lu}/u,
  ],
  tools: [
    any('calendars?|(?:e-?)?mails?|inbox|mailbox|browser|internet|web(?:sites?)?|files?|folders?'),
    any('spreadsheets?|sheets?|documents?|contacts|kalender|postfach|dateien|calendrier|calendario|correo'),
  ],
  never: [
    any("never|must not|may not|should(?:n't| not)|don't|do not|(?:nothing|not|no) .{0,30}without"),
    any('nie|niemals|nichts ohne|darf nicht|jamais|rien sans|nunca|nada sin'),
  ],
  unasked: [
    any('(?:every|each) (?:\\p{L}+ )?(?:hour|day|morning|noon|evening|night|week|month|weekday|\\p{L}+day)'),
    any('hourly|daily|weekly|monthly|by itself|on its own|automatically|unasked|without being asked'),
    any('jede[nrs]? \\p{L}+|täglich|wöchentlich|von selbst|chaque \\p{L}+|cada \\p{L}+'),
  ],
};
/** What a question is about, where it says so plainly. */
const ASKS: Record<Field, RegExp> = {
  outcome: any(
    'better in|be better|improve|goal|purpose|(?:main )?job|what (?:should|shall|is) it (?:do|for)',
    'besser|ziel|aufgabe|objectif|objetivo',
  ),
  space: any('which space|what space|work or personal|personal or work|(?:work|personal) space'),
  people: any(
    '(?:who|whom) .{0,40}(?:write|send|talk|mail|message|contact|reply|answer)',
    'write to|wem|à qui',
  ),
  tools: any('look at|tools?|need access|have access|worauf'),
  never: any('never|must not|not be allowed|off limits|niemals|jamais|nunca'),
  unasked: any('without being asked|by itself|on its own|automatically|unasked|how often|von selbst'),
};
export const askedIn = (prompt: string): Field[] => FIELDS.filter((f) => ASKS[f].test(prompt));

/** They ask for a bot, and say nothing of what it is for. */
const EMPTY = new Set(
  `another better build called create do doing good great help helping helps job kind like make making need needs new now
  own please quick quickly set something sort start stuff thing things today want wants work works
  bau baue bitte brauche ein eine einen für hätte ich mach mache mir möchte neue neuen will
  besoin crée fais moi nouveau nouvel pour qui une veux voudrais
  crea haz necesito nuevo quiero`.split(/\s+/),
);
const LEAST_CHARS = 3;
const contentOf = (text: string): string[] =>
  wordsOf(text).filter((w) => w.length >= LEAST_CHARS && !isStop(w) && !EMPTY.has(w) && !BOT.test(w));
const LEADS = /^[\s,]*(?:that|who|which|to|for|der|die|das|für|zum|zur|qui|pour|que|para)(?![\p{L}\p{N}])/iu;

/** From the sentence on that speaks of a bot: what stands before it in the message may be about anything. */
function wishIn(words: string): string {
  const at = BOT.exec(words)?.index;
  if (at === undefined) return '';
  const before = words.slice(0, at);
  return words.slice(Math.max(...['.', '!', '?', '\n'].map((end) => before.lastIndexOf(end))) + 1);
}
/** "A bot for invoices" says it in a word. Without such a link two words have to say it. */
function namesJob(words: string): boolean {
  const bot = BOT.exec(words);
  const after = bot === null ? '' : words.slice(bot.index + bot[0].length);
  return contentOf(after).length > 0 && LEADS.test(after) ? true : contentOf(words).length > 1;
}

/**
 * The six by what the owner has said, in their order, and by what is taken for the rest. It is read by code, so it says
 * which are known and never what: the words are in the conversation.
 */
export function filled(heard: readonly Heard[], space: string): Filled {
  const said: Filled['said'] = {};
  for (const h of heard) {
    const isAnswer = 'answer' in h;
    const words = isAnswer ? h.answer : h.isWish ? wishIn(h.words) : h.words;
    if (words.trim() === '') continue;
    if (isAnswer) {
      const asked = askedIn(h.prompt);
      // One question closes one of them, also when nobody can tell which: a draft shows more than a second question.
      const closed = asked.length > 0 ? asked : openIn(said).slice(0, 1);
      for (const f of closed) said[f] ??= h.id;
    } else if (namesJob(words)) said.outcome ??= h.id;
    for (const f of FIELDS) if (f !== 'outcome' && SAYS[f].some((x) => x.test(words))) said[f] ??= h.id;
  }
  const open = openIn(said);
  const all = {
    space: `the one of this chat, ${space}`,
    tools: 'the fewest that the job names',
    never: 'send nothing without asking',
    unasked: 'nothing',
  };
  const taken = Object.fromEntries(
    Object.entries(all).filter(([f]) => said[f as Field] === undefined && !open.includes(f as Field)),
  );
  return { said, taken, open };
}
/** A space, a limit and what it does unasked are taken as they are always. The tools follow from the job. */
const openIn = (said: Filled['said']): Field[] => [
  ...(said.outcome === undefined ? (['outcome'] as const) : []),
  ...(said.people === undefined ? (['people'] as const) : []),
  ...(said.outcome === undefined && said.tools === undefined ? (['tools'] as const) : []),
];
