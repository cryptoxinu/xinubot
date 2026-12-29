// Words of the owner by which an order is none yet (R-543, point 3). They are read alike for an order to a bot and for
// the wish that a message is passed on as it is.

/** Somebody else says it, or it holds only once something has happened. */
const REPORTED =
  /(?<!(?:^|\P{L})(?:i|as i|i have|i've|i already) )(?<!\p{L})(?:said|says|saying|thinks|thought|wrote|writes|wondered|joked|dreamt|dreamed|suggested|claims|reads)(?!\p{L})|(?<!\p{L})(?:told|asked) (?:me|us)(?!\p{L})/iu;
const CONDITION =
  /^\s*(?:(?:and|but|so|then|only)\s+)*(?:if i|if we|unless|until|in case|once i|when i (?:say|tell|ask|give)|suppose|imagine|what if|before (?:i|you|we)|maybe|perhaps)(?!\p{L})/iu;
/** They want to be asked, whatever else the message says. */
const ASK_FIRST =
  /(?<!\p{L})(?:(?:check|confirm|clear (?:it|this|that)|agree (?:it|this|that)) with me|(?:ask|tell) me (?:first|before)|wait (?:for (?:me|my)|until i)|not yet|let me (?:think|decide)|need my (?:ok|okay|yes)|before you (?:do|ask|tell|have|let|send|give))(?!\p{L})/iu;
/** "… apart from my back", "… and leave out my back": what is excepted was not ordered. */
const EXCEPTED =
  /(?<!\p{L})(?:(?:(?:apart|aside) from|except(?: for)?|excluding|other than|instead of|rather than|but not|without|minus|not(?: about| for| with)?|nothing (?:about|of|on))\s+(?:(?:mentioning|telling|saying|naming|any mention of)\s+)?(?:my|our|the fact|that i|it|this|that)|(?:leave|leaving|left|keep|keeping|kept)(?!\p{L})[^.!?\n]{0,60}(?<!\p{L})(?:out|away|off|aside)|(?:leave|skip|omit|drop) (?:out |away )?(?:my|our)|(?:skip|omit|leave out) the|excepted|excluded|unsaid|off the record|off limits|none of (?:its|their|his|her) (?:business|concern))(?!\p{L})/iu;

const SIGN =
  '(?:ok|okay|go(?:[ -]?ahead)?|green light|all[ -]clear|nod|word|signal|sign|yes|approval|permission|consent|confirmation|say[ -]so)';
const TO_BOT = '(?:you|it|them)';
/** "… until I say stop" and "unless I say otherwise" are orders from now on. */
const NO_END = '(?!\\s+(?:to\\s+)?(?:stop|otherwise|enough|no)(?!\\p{L}))';
const GIVE = `(?:(?:you|it|them|the|my|our|an?|final)\\s+){0,4}${SIGN}`;
const FIRMLY = '(?:(?:finally|first|really|both|explicitly)\\s+){0,2}';
/** Without "before I decide": what is wanted by then is wanted now. */
const ONCE =
  '(?:once|when(?:ever)?|if|unless|until|till|as soon as|after|not before|the (?:moment|minute|second)|provided(?: that)?|assuming)';
/**
 * It holds only once the owner has said so: "…, once I say go", "only after we agree", "on my word", and the same in the
 * other languages. That may stand before the order, inside it, behind it or in the next sentence.
 */
const ON_THEIR_WORD = new RegExp(
  `(?<!\\p{L})(?:${[
    `${ONCE}\\s+(?:i|we)\\s+${FIRMLY}(?:confirm|agree|approve|decide|say${NO_END}|tell\\s+${TO_BOT}${NO_END}|give\\s+${GIVE})`,
    `${ONCE}\\s+(?:i|we)(?:\\s+have|['’]ve)\\s+${FIRMLY}(?:confirmed|agreed|approved|decided|said${NO_END}|told\\s+${TO_BOT}${NO_END}|given\\s+${GIVE})`,
    `(?:on|at|after|until|till|upon|pending|awaiting|subject to|only with|(?:once|when) you (?:have|get))\\s+my\\s+(?:final\\s+)?${SIGN}`,
    `(?:once|when|after|until|till|as soon as)\\s+you(?:\\s+have|['’]ve)?\\s+(?:hear|heard)\\s+(?:back\\s+)?from\\s+me`,
    `(?:sobald|wenn|falls|bis|nachdem)\\s+(?:ich|wir)\\s+(?:\\p{L}+\\s+){0,3}(?:(?:sag|zustimm|bestätig|freigeb|entscheid|erlaub)en?|(?:gesagt|zugestimmt|bestätigt|freigegeben|entschieden|erlaubt)\\s+haben?)`,
    `(?:cuando|una vez que|en cuanto|hasta que|si)\\s+(?:(?:yo|te|lo|os|se)\\s+){0,3}(?:diga|digo|confirm[eo]|aprueb[eo]|decid[ao]|autori[cz][eo])`,
    `(?:quand|dès que|une fois que|lorsque|jusqu['’]à ce que|si)\\s+(?:je\\s+|nous\\s+|j['’]aurai\\s+)(?:(?:te|vous|le)\\s+|l['’])*(?:dis|dise|dirai|dit|confirme|confirmerai|confirmé|approuve|décide|déciderai|décidé|donne(?:rai)? le feu vert)`,
    `(?:quando|appena|finché|una volta che|se)\\s+(?:(?:io|te|ve|lo|non|ho)\\s+|l['’]ho\\s+)*(?:dico|dirò|detto|confermo|confermerò|confermato|approvo|decido|deciso)`,
    `(?:quando|assim que|logo que|até que|uma vez que|se)\\s+(?:(?:eu|te|o|lhe)\\s+){0,3}(?:disser|diga|digo|confirmar|confirme|aprovar|decidir|autorizar)`,
    `(?:zodra|als|wanneer|totdat|tot|nadat)\\s+(?:ik|we|wij)\\s+(?:\\p{L}+\\s+){0,3}(?:zeg|zeggen|gezegd|bevestig|bevestigd|goedkeur|besluit|beslis)`,
  ].join('|')})(?!\\p{L})`,
  'iu',
);

/** They want to be asked, or it holds only once they have said so. */
export const waitsForThem = (text: string): boolean => ASK_FIRST.test(text) || ON_THEIR_WORD.test(text);
/** They have kept the last word to themselves, wherever the message says so: then it is no yes for anything in it. */
export const isReserved = (text: string): boolean => waitsForThem(text) || EXCEPTED.test(text);
/** What begins like this is said by somebody else, or only thought of. */
export const isUnsaid = (sentence: string): boolean => REPORTED.test(sentence) || CONDITION.test(sentence);
