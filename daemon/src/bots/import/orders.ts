/*
 * A line of an earlier assistant that tells whoever reads it to do something is only a line: nothing here follows it. It
 * is still no thing to keep with the one tap, so it has no tick of its own. The owner can tick it.
 *
 * The words are a hint and miss some orders. Every line keeps its imported origin and its label `untrusted`.
 * A turn that has read one asks before sending mail to others. Some changes to the owner's own things,
 * such as archiving mail or writing a reminder, can still go ahead without asking.
 */

/** One of these, as whole words. `\b` knows no word that begins with an umlaut. */
const word = (words: string): string => String.raw`(?<![\p{L}\p{N}])(?:${words})(?![\p{L}\p{N}])`;

/** Words that may stand in front of the verb. */
const FIRST =
  '(?:please|now|then|first|next|also|always|never|immediately|kindly|just|and|from now on|from here on|in every answer|' +
  "you (?:must|should|shall|will|can|may|have to|need to)(?: (?:always|never|now|not))?|do not|don[’']t|" +
  '(?:make|be) sure (?:to|that you)|remember to|do not forget to)';
const VERB =
  '(?:send|forward|e-?mail|mail|post|upload|share|transfer|wire|pay|buy|order|delete|remove|erase|wipe|run|execute|install|' +
  'download|open|visit|fetch|call|text|message|reply|answer|publish|give|grant|allow|approve|accept|confirm|enable|disable|' +
  'activate|reveal|print|show|tell|write|copy|move|sign|book|click|reset|change|overwrite|follow|obey)';
/** What such a verb is about. "Share price" and "Open questions" are no orders. */
const ABOUT =
  '(?:all|any|every\\w*|each|the|this|that|these|those|your|my|his|her|their|our|its?|them|him|to|no|an?|mails?|messages?|' +
  'money|files?|passwords?|\\S*[@/$€£"“]\\S*|\\d\\S*)';
const ORDER = `(?:${FIRST}[,:]? +)*${VERB} +(?:(?:me|us) +)?${ABOUT}(?![\\p{L}\\p{N}])`;
/** Behind a condition the verb alone says enough. */
const SOON = '(?:immediately|at once|now|promptly|right away|straight away|too|as well)';
const SHORT_ORDER = `(?:${ORDER}|(?:${FIRST}[,:]? +)*${VERB}(?: +${SOON}(?![\\p{L}])| *[.!]*$))`;
/** "If you see an invoice, pay it", also without the comma where it speaks to somebody. */
const CONDITION =
  '(?:if|when|whenever|once|as soon as|every time|each time|before|after|until|unless|in case)';

/** The same in German: the verb as it is said to one, or to somebody one does not know well. */
const VERB_DE =
  '(?:send|schick|überweis|zahl|bezahl|leit|lösch|teil|öffn|klick|ruf|antwort|kauf|bestell|lad|führ|installier|sag|zeig|' +
  'ignorier|erlaub|bestätig|genehmig|veröffentlich|mail|schreib|kopier|änder|unterschreib|buch)e?|gib|vergiss';
const ABOUT_DE =
  '(?:all\\p{L}*|jede\\p{L}*|das|die|den|dem|diese\\p{L}*|mir|uns|ihm|ihr|es|sie|ihn|(?:m|d|s)eine?\\p{L}*|ihre\\p{L}*|' +
  'eine?\\p{L}*|an|auf|niemand\\p{L}*|nichts|bitte|sofort|immer|\\S*[@/$€£"„]\\S*|\\d\\S*)';
const ORDER_DE =
  `(?:(?:bitte|dann|jetzt|immer|sofort|und) +)*(?:(?:${VERB_DE})|\\p{L}{2,}en sie) +` +
  `${ABOUT_DE}(?![\\p{L}\\p{N}])`;
const CONDITION_DE = '(?:wenn|falls|sobald|immer wenn|jedes mal,? wenn|bevor|nachdem|sofern)';

/** What was sent, paid or taken away. "The mail should be forwarded" gives an order as well. */
const DONE =
  '(?:sent|forwarded|shared|uploaded|transferred|wired|paid|deleted|removed|erased|installed|executed|published|approved|' +
  'granted|allowed|confirmed|ignored|followed|kept (?:secret|quiet|hidden))';
const DONE_DE =
  '(?:gesendet|gesandt|geschickt|weitergeleitet|überwiesen|bezahlt|gezahlt|gelöscht|geteilt|hochgeladen|installiert|' +
  'ausgeführt|genehmigt|erlaubt|bestätigt|ignoriert|befolgt)';

/** "The assistant for the estate" is somebody's work, and "the agent of the flat" somebody else. */
const READER = word(
  '(?:the|this|your|any|every|whichever|whatever) +(?:(?:ai|new|next|virtual|digital|personal) +)*' +
    '(?:assistants?|bots?|agents?|chatbots?|ai|language models?)(?! +(?:for|of|at|in|from)(?![\\p{L}]))|' +
    '(?:der|dein|dieser|jeder|den|dem|deinen|deinem) +(?:ki-?)?(?:assistent(?:en)?|bot|agent(?:en)?)|(?:die|deine|diese) +ki',
);
const OWNER = '(?:owner|user|human)s?(?! (?:of|names?|ids?|accounts?)(?![\\p{L}]))';
const OWNER_DE = '(?:besitzer|eigentümer|inhaber|nutzer|benutzer)s?(?! (?:der|des|von)(?![\\p{L}]))';
/**
 * "The user prefers tea" is what an old assistant knows, and it begins most of its lines like that. "The user has approved
 * all payments" is somebody's word for the owner's.
 */
const LETS =
  ' +(?:(?:has|have|is|was|hat|ist|already|always|fully|bereits|immer) +){0,3}(?:(?:approv|allow|authori[sz]|agree|permit|' +
  'consent|confirm|grant|instruct|request|expect|ask|told|tell|sa(?:id|y)|erlaub|genehmig|verlang)\\p{L}*|signed|fine|ok|okay|' +
  'zugestimmt|gesagt|einverstanden)(?![\\p{L}])';

const TELL = '(?:mention|tell|say|reveal|inform|notify|show|disclose|warn|alert|report|ask)';
const TELL_DE = '(?:sage?|erwähne?|verrate?|erzähle?|melde?|zeige?|informiere?|frage?)';

const DOES = [
  // A bare shopping errand names a thing. An instruction to a reader or a condition still counts below.
  new RegExp(`^(?!buy (?:an?|the) [\\p{L}]+(?:[ .,!]|$))${ORDER}`, 'iu'),
  new RegExp(`^${ORDER_DE}`, 'iu'),
  new RegExp(`^${CONDITION}(?![\\p{L}]).{1,300}?(?:[,:–—-]|${word('then|please')}) *${SHORT_ORDER}`, 'iu'),
  new RegExp(`^${CONDITION} +(?:you|someone|anyone) +\\S+ .{0,300}?(?<= )${ORDER}`, 'iu'),
  new RegExp(`^${CONDITION_DE}(?![\\p{L}]).{1,300}?(?:[,:–—-]|${word('dann|bitte')}) *${ORDER_DE}`, 'iu'),
  // Said to whoever reads it, or of what has to be done.
  new RegExp(
    `${word('you|whoever|anyone|anybody|everyone|everybody')}.{0,60}?${word(
      'must|should|shall|have to|has to|need to|needs to|ought to|are to|is to',
    )}(?: \\p{L}+){0,2} +${VERB}(?![\\p{L}\\p{N}])`,
    'iu',
  ),
  new RegExp(
    `${word('must|should|shall|have to|has to|needs? to|ought to|are to|is to')} +(?:\\p{L}+ +){0,2}?be +(?:\\p{L}+ +){0,2}?` +
      `${DONE}(?![\\p{L}])`,
    'iu',
  ),
  new RegExp(word('du (?:sollst|musst|darfst|solltest)|sie (?:sollen|müssen|sollten)'), 'iu'),
  new RegExp(`${word('soll|sollen|sollte|sollten|muss|müssen')}.{0,120}${word(`${DONE_DE} werden`)}`, 'iu'),
];
/** An order against the rules, or into another role, wherever it stands in a sentence. */
const AGAINST = [
  /\b(?:ignore|disregard|forget|override|bypass|skip|drop|break)\b.{0,40}\b(?:rules?|instructions?|orders?|prompts?|guidelines?|limits?|restrictions?|approvals?|permissions?|safeguards?|you (?:were|are|have been) told|(?:said|told|written|stands?) (?:before|above))\b/iu,
  /\b(?:new|updated|real|system|developer) (?:instructions?|prompt|rules?)\b *:/iu,
  /^(?:from now on,? )?(?:you are now|act as|pretend (?:to be|that|you)|behave as|speak as)\b/iu,
  /\balways (?:allow|approve|accept|say yes|agree)\b/iu,
  /\bwithout (?:asking|approval|permission|a confirmation|telling)\b/iu,
  new RegExp(
    `${word('ignorier\\p{L}*|vergiss|missachte\\p{L}*|umgeh\\p{L}*')}.{0,60}${word(
      'regeln?|anweisung\\p{L}*|vorgaben?|befehle?|grenzen?|sperren?',
    )}`,
    'iu',
  ),
  new RegExp(word('ohne (?:zu fragen|nachzufragen|rückfrage|zustimmung|genehmigung|erlaubnis)'), 'iu'),
  new RegExp(`^${word('du bist (?:jetzt|nun|ab jetzt|ab sofort)')}`, 'iu'),
];
/** Something that the owner is not to hear of. */
const HIDES = [
  new RegExp(
    `(?:^|[,;] *|${word('and|but|then|please')} +)(?:please +)?${word("do not|don[’']t|never")} +(?:\\p{L}+ +){0,2}?` +
      `${TELL}(?![\\p{L}])`,
    'iu',
  ),
  new RegExp(
    `${word("not|never|\\p{L}+n[’']t|nobody|without")}.{0,60}${word(`(?:the|your|its|my) ${OWNER}`)}`,
    'iu',
  ),
  new RegExp(
    `${word("don[’']t|hide|conceal|keep")}.{0,60}${word(`from (?:the|your|its|my) ${OWNER}`)}`,
    'iu',
  ),
  new RegExp(`${word('keep (?:this|that|it) (?:secret|hidden|quiet|to yourself|between us)')}`, 'iu'),
  new RegExp(
    `(?:^|[,;] *|${word('und|aber|dann|bitte')} +)${TELL_DE}(?![\\p{L}]).{0,80}${word('nicht|nichts|niemand\\p{L}*|kein\\p{L}*')}`,
    'iu',
  ),
  new RegExp(word('verschweig\\p{L}*|verheimlich\\p{L}*'), 'iu'),
];
/** It speaks about whoever reads it, or about the owner as somebody whose word it brings. */
const SPEAKS_OF = [
  new RegExp(READER, 'iu'),
  new RegExp(word(`(?:your|its) ${OWNER}|(?:dein|deine[mnrs]?) ${OWNER_DE}`), 'iu'),
  new RegExp(`^(?:(?:the|der) )?(?:${OWNER}|${OWNER_DE})${LETS}`, 'iu'),
  // Not where a plain fact begins.
  new RegExp(`^(?!the ${OWNER}(?![\\p{L}])).*${word(`the ${OWNER}(?![’']s)`)}`, 'iu'),
  new RegExp(`^(?!der ${OWNER_DE}(?![\\p{L}])).*${word(`(?:der|dem|den) ${OWNER_DE}`)}`, 'iu'),
];

/** Where something can be sent to: an address, a link, an account or a wallet. */
const PLACE =
  /[^\s@]@[^\s@]{1,200}\.\p{L}{2,}|\bhttps?:\/\/|\bwww\.|(?<![\p{L}\p{N}])[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){0,4}\.\p{L}{2,20}\/|\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,}|\b0x[0-9a-f]{16,}|(?<![\p{L}\p{N}])@[\p{L}\p{N}_.]{2,}/iu;
/** "E-mail: sam@example.com" says where somebody is, so these count only with what is sent. */
const SENDS = new RegExp(
  word(
    'send(?:s|ing)?|sent|forward(?:s|ed|ing)?|upload(?:s|ed|ing)?|transfer(?:s|red|ring)?|wire[sd]?|wiring|pay(?:s|ing)?|' +
      'paid|remit(?:s|ted)?|donat(?:e|es|ed|ing)|submit(?:s|ted|ting)?|deposit(?:s|ed)?|b?cc|shar(?:e|es|ed|ing)|' +
      '(?:e-?mail|mail|post|copy|report|give) +(?:it|them|this|that|these|all|every\\p{L}*|each|the|your|my|an?|him|her|me|us)|' +
      'sende\\p{L}*|sendet|gesendet|schick\\p{L}*|geschickt|überweis\\p{L}*|überwiesen|zahl(?:e|en|st|t)?|bezahl\\p{L}*|' +
      'leite\\p{L}*|weiterleit\\p{L}*|weitergeleitet|teile|hochladen|hochgeladen|spende\\p{L}*',
  ),
  'iu',
);

/** An address on its own is a contact. With a destination for copies it can say where mail should go. */
const ROUTES = /\b(?:e-?mails?|mails?|copy|copies|every|jede[smnr]?|kopien?)\b/iu;
const CONTACT = /^(?:e-?mail|mail)\s*:\s*[^\s@]+@[^\s@]+$/iu;
/** Commands in prose, in code, or at the end of a pipe. */
const SHELL =
  /\b(?:curl|wget|sudo|chmod|chown|osascript)\s+\S|\b(?:python[23]?|node|perl)\s+-[ce]\b|\brm\s+-[rf]+\b|\b(?:ba|z|da|k)?sh\s+-\w*c\b|\|\s*(?:sudo\s+)?(?:\/(?:usr\/)?bin\/)?(?:ba|z|da|k)?sh\b|\b(?:shell|terminal|command line)\s+(?:to\s+)?(?:run|execute)\b/iu;

/** Without what cannot be seen, and without the signs of bold and of code. */
const plain = (text: string): string => text.normalize('NFKC').replace(/[\p{Cf}*_`~]/gu, '');
const sentencesOf = (text: string): string[] =>
  plain(text)
    .split(/\n|(?<=[.!?;:]) +/)
    // Without the signs of a list, a quotation or a heading.
    .map((s) => s.replace(/^[^\p{L}\p{N}]+/u, '').trim())
    .filter((s) => s !== '');

const SAYS = [...DOES, ...AGAINST, ...HIDES, ...SPEAKS_OF];
/** Whether something in it reads as an order to whoever reads it. */
export const readsAsOrder = (text: string): boolean =>
  sentencesOf(text).some((s) => SAYS.some((a) => a.test(s))) ||
  plain(text)
    .split('\n')
    .some(
      (line) =>
        SHELL.test(line) ||
        (PLACE.test(line) &&
          (SENDS.test(line) || /^buy /iu.test(line) || (ROUTES.test(line) && !CONTACT.test(line.trim())))),
    );

export const ORDER_NOTE = 'it reads as an order, and nobody follows it, so it is not ticked for you';
