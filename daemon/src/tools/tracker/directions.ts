// Whether the owner wants what they change in the tracker written into their sheet (L94, rule 12). A file that they did not want
// touched is worse than a second question, so only a sentence without any no says "both ways", and in doubt it is one way.

const word = (words: string): RegExp => new RegExp(String.raw`(?<!\p{L})(?:${words})(?!\p{L})`, 'iu');

const BOTH_WAYS = word(
  [
    String.raw`(?:both|either) (?:ways?|directions?|sides)|(?:two|2)[- ]ways?|back (?:in)?to (?:the|my|that|this|our) (?:\p{L}+ )?(?:sheet|spreadsheet|file|list|csv)`,
    String.raw`in beiden? richtungen|beidseitig\p{L}*|zurück in (?:die|meine|das|mein) (?:tabelle|liste|datei|blatt)`,
    'en (?:ambas|las dos) direcciones|en (?:ambos|los dos) sentidos|dans les deux (?:sens|directions)',
    'in entrambe le direzioni|nei due sensi|nos dois sentidos|em ambas as direç[oõ]es|in beide richtingen|beide kanten op',
  ].join('|'),
);
const ONE_WAY = word(
  [
    String.raw`(?:one|1|single)[- ]way|one direction|(?:only|just) (?:from|out of) (?:the|my) (?:\p{L}+ )?(?:sheet|spreadsheet|file|list|csv)`,
    String.raw`nur (?:aus|von) (?:der|meiner) (?:tabelle|liste|datei)|(?:nur )?in (?:eine|einer) richtung|einseitig`,
    'en un (?:solo |seul )?(?:sentido|sens)|en una (?:sola )?dirección|dans un (?:seul )?sens|in una (?:sola )?direzione|num (?:só )?sentido|in één richting',
  ].join('|'),
);
const INTO_SHEET =
  /(?<!\p{L})(?:writ|chang|touch|edit|updat|alter|modif|schreib|änder|anfass|anrühr|escrib|cambi|toqu|toca|écri|touche|scriv|tocc|modific|escrev|mex|schrijv|wijzig)\p{L}*(?!\p{L}).*(?<!\p{L})(?:sheets?|spreadsheet|file|list|csv|tabelle|datei|liste|blatt|hoja|archivo|lista|feuille|fichier|tableau|foglio|planilha|folha|ficheiro|blad|bestand|lijst)(?!\p{L})|(?<!\p{L})(?:tabelle|datei|liste|blatt)(?!\p{L}).*(?<!\p{L})(?:schreib|änder|anfass|anrühr)/iu;
const NO = new RegExp(
  [
    'no|not|never|nothing|none|nor|neither|cannot|without|only|avoid|stop|end|undo|disable|instead of|rather than',
    'dont|doesnt|wont|turn(?:ed)? off|switch(?:ed)? off|leave (?:the|my) \\p{L}+ (?:alone|as it is)',
    'nicht|nichts|kein(?:e|en|em|er|es)?|nie|niemals|ohne|weder|noch|nur|statt|anstatt|beende|stopp',
    'nunca|jamás|sin|nada|ni|tampoco|solo|sólo|ne|pas|jamais|sans|rien|aucune?|seulement',
    'non|mai|senza|niente|nulla|não|nao|sem|apenas|niet|niets|nooit|geen|zonder|alleen',
  ]
    .map((words) => String.raw`(?<!\p{L})(?:${words})(?!\p{L})`)
    .join('|') + String.raw`|n[’']t(?!\p{L})|(?<!\p{L})n[’']`,
  'iu',
);
/** A no that belongs to something else, and one that answers what was said before. */
const OTHER_NO =
  /^\s*(?:no|nein|non|não|nee)\s*[,:–—-]|(?<!\p{L})(?:do not|don[’']t|dont|never|no need to|without) (?:ask|asking|bother|notify|remind|forget|worry)(?:ing)?(?: me| us)?(?!\p{L})|(?<!\p{L})(?:ohne (?:zu fragen|nachzufragen|nachfrage)|frag(?:e)? (?:mich |bitte )?nicht|vergiss (?:bitte )?nicht)(?!\p{L})/giu;
/** Somebody who asks how it is wants nothing changed. `Can you keep it in step both ways?` does. */
const ASKS =
  /^\s*(?:does|do|did|is|are|was|has|what|why|how|when|which|geht|ist|läuft|warum|wie|was|va|est-ce|es|è)(?!\p{L}).*\?\s*$/iu;

/** Null: they have said nothing about it. */
export function directionIn(words: string): 'both' | 'in' | null {
  let wish: 'both' | null = null;
  for (const sentence of words.split(/(?<=[.!?;\n])/u)) {
    if (ASKS.test(sentence)) continue;
    if (ONE_WAY.test(sentence)) return 'in';
    const isBoth = BOTH_WAYS.test(sentence);
    if (!isBoth && !INTO_SHEET.test(sentence)) continue;
    if (NO.test(sentence.replaceAll(OTHER_NO, ' '))) return 'in';
    if (isBoth) wish = 'both';
  }
  return wish;
}
