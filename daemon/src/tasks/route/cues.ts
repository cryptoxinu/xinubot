// The words by which a sentence of the owner says where it belongs (R-374). They are read in small letters, with plain
// quotes and without the little words that a person says while thinking. Each list is a form of words and nothing more:
// `read.ts` weighs them against each other.

/** One pattern of several, each between the ends of words. */
export const any = (...parts: string[]): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join('|')})(?![\\p{L}\\p{N}])`, 'u');

const WHEN =
  "(?:when(?:ever)?|let's say|say|suppose|supposing|assuming|imagine|every ?time|each time|any ?time|all the times|the next time|next time|if ever|if|once|as soon as|the moment|always when|in case|immer wenn|jedes mal,? wenn|jedesmal,? wenn|wenn|falls|sobald|cuando|cada vez que|siempre que|si|quand|chaque fois que|quando|ogni volta che|se)";
const SOMETIMES =
  '(?:(?:ever|just|then|next|do|might|happen to|simply|only|come and|come to you and|go and|again|\\p{L}+ly) )*';
/** "Whenever I ask you to", "when I say X", "every time I send you a contract". */
export const ASKING = any(
  `${WHEN} i ${SOMETIMES}(?:ask|asked|request|say|said)(?! (?:my|him|her|them|people|around|his|their|our|no to|yes to|thanks|sorry|goodbye|hello)(?![\\p{L}]))`,
  `${WHEN} (?:i am|i'm|im) (?:asking|requesting|telling you|saying)`,
  `${WHEN} i ${SOMETIMES}(?:want|need|expect|would like|'d like) (?:you|u) to`,
  `${WHEN} i ${SOMETIMES}(?:tell|give|send|hand|text|show|write|message|pass|bring|forward|mail|email|throw|drop|ping|get)(?: to)? (?:you|u)`,
  `${WHEN} i ${SOMETIMES}(?:forward|drop|share|paste|post|dictate|upload|attach|send)(?: [^\\s,]+){1,4} (?:here|to you|with you|in here|in this chat|into (?:this|the) chat)`,
  `${WHEN} i ${SOMETIMES}(?:mention|bring up|call for|type|write|come to you|come with|message you)`,
  `${WHEN} (?:you are|you're|you get|you have been|you've been|being|you were) asked`,
  `${WHEN} (?:asked|requested|told|prompted)(?: for| to| about)`,
  `${WHEN} (?:a|any|the) (?:request|question) (?:for|about|comes)`,
  `(?:on|for|at) (?:every|each|any|all) requests?(?: for| about)?`,
  `${WHEN} (?:ich|wir) (?:dich |dir |nach |um |mal |wieder |euch |sage |frage )*(?:\\p{L}+ ){0,6}?(?:frage|sage|bitte|sag|schicke|gebe|schreibe|will|möchte|brauche|suche)`,
  `${WHEN} (?:te |les |le )?(?:pida|pregunte|diga|digo|pido|mande|quiera|necesite)`,
  `${WHEN} je (?:te |vous |t')?(?:demande|dis|envoie|veux|donne)`,
);
/** A moment of asking in any order of words: "whenever a trip is what I ask for". */
export const ASKED_SOMEHOW = any(
  `${WHEN} [^,:]{0,60}?(?<![\\p{L}])i (?:\\p{L}+ )?(?:ask|request|want from you|ask you|say)`,
);
/** "Every time I want a hotel": it is a task only when what follows tells the bot what to do. */
export const WANTING = any(
  `${WHEN} (?:i|we) ${SOMETIMES}(?:want|need|would like|'d like|have to|got to|gotta|must|feel like|look for|search for|book|plan|order|buy|rent|travel|fly|go|drive|visit|meet|host|cook|plan)`,
  `${WHEN} (?:i|we)'d (?:like|love|need|want|fancy|rather)`,
  `${WHEN} (?:i am|i'm|im|we are|we're) (?:looking for|after|planning|booking|travell?ing|flying|going|searching|about to|off to|on (?:a|my) trip|out|away|in need)`,
  `${WHEN} (?:we talk|we speak|it comes to|it is about|it's about|there is talk) (?:about|to|of)?`,
);
/** "This is how I want X done", "do it like that next time", "save what you just did". */
export const METHOD = any(
  '(?:goes|go|works?|is done|are done|happens?|runs?)(?: exactly| always)? (?:like (?:this|that|so)|as follows|this way|in this order|the following way)',
  '(?:do|handle|make|run|write|prepare|book|plan|format|get|treat|keep|arrange)(?: \\p{L}+){1,5} (?:like this|like that|this way|that way|the same(?: way)?|as follows|in this order)(?= ?[,:]|$)',
  "(?:remember|keep in mind|note|save|don't forget|learn)(?: how)? (?:how )?(?:to do|you did|we did|you do|we do|i do) (?:this|that|it|these|those)",
  "(?:this|that|here|the following)(?: is|'s| was)(?: exactly| basically)? (?:how|the way|what) (?:i|you|we)(?:'d| would| always| usually| normally| really)? (?:want|like|need|do|handle|have to|should|expect|prefer|go about|work|run|get|make|book|plan|write|prepare|file)",
  "here(?: is|'s) (?:how to|the (?:way|drill|procedure|process|recipe|routine|plan|order|steps) (?:for|to|when|i))",
  "(?:this|that)(?: is|'s) (?:my|the|our) (?:way|procedure|process|recipe|routine|drill|method|system|usual way|standard way) (?:to|of|for|when|i)",
  '(?:my|our|the) (?:way|procedure|process|recipe|routine|drill|method|steps|workflow|checklist) (?:to|of|for|when)',
  'the way i (?:do|want|like|need|handle|did|would do|always do)',
  '(?:do|handle|make|run|format|write|present|prepare|try|keep doing|repeat) (?:it|that|this|these|those|them|all of (?:this|that))(?: exactly| just)? (?:like (?:that|this|you just did|last time|today)|this way|that way|the same(?: way)?|so|as you (?:just )?did)(?: (?:again|next|every|each|from|in|whenever|when|the next|always|any)(?: \\p{L}+){0,3})?',
  '(?:do|repeat|use) (?:exactly )?(?:the same|the same (?:thing|steps|procedure|approach)|that|this)(?: again)? (?:next time|every time|the next time|each time|whenever|in (?:the )?future|for the next|for every|for each)',
  "(?:save|keep|store|note|remember|memori[sz]e|learn|record)(?: down)? (?:what|how|the way|the steps|everything) (?:you|we|i)(?:'ve|'ve just| have| just|'re)*(?: just)? (?:did|done|do|doing|made|make|went|took|showed|worked|handle|handled|book|booked|found|got|want|like)",
  '(?:save|keep|store|remember|memori[sz]e|learn|record|turn|make|note)(?: down)? (?:this|that|it|these|those|the)(?: \\p{L}+){0,3}? (?:as|into|a|for) (?:a |an |my |your |the |one )?(?:new )?(?:task|procedure|process|workflow|routine|recipe|method|skill|next time|template|standard|job|again)',
  '(?:save|keep|store|remember|memori[sz]e|learn|record|note)(?: down)? (?:this|these|those|the|that) (?:steps|procedure|process|workflow|way|method|recipe|order|sequence|approach|routine|task)',
  '(?:make|turn) (?:this|that|it) (?:into )?(?:a |your |my )(?:new )?(?:task|routine|habit|procedure|standard|thing)',
  "(?:let me|i will|i'll|i want to|i'd like to|i would like to|i'm going to|i am going to|i need to|gonna|time to|i can|lemme) (?:teach|train|show|explain to|walk) you(?: through)?(?: how| what| a| the| something| my| one| to| on)?",
  'learn (?:this|how|to|the following|that|a new|my|from (?:this|that)|it)',
  "(?:i need|i want|i'd like|i would like) you to (?:learn|be able|know how|get good|remember how|pick up how|master)",
  'steps? (?:one|1) (?:is|:)',
  '(?:for|with|on) (?:any|every|each|all)(?: \\p{L}+){1,3} (?:i ask|i want|i need|i request|i give you|i send you|i mention)',
  '(?:so|genau so|das ist,? wie|so) (?:will|möchte|hätte|mache|brauche) ich(?: (?:das|es|\\p{L}+)){0,4} (?:haben|gemacht|erledigt|immer|gern|gerne)',
  '(?:mach(?:e)?|mache) (?:es|das)(?: \\p{L}+){0,3} (?:nächstes mal|beim nächsten mal|künftig|genauso)',
  '(?:speicher|speichere|merk dir,? was du|merke dir,? wie du) (?:was du|gerade|das|wie du)?(?: \\p{L}+){0,3} (?:getan|gemacht|hast)',
  'así (?:es como|quiero)(?: \\p{L}+){0,4}|hazlo así la próxima vez|guarda lo que (?:acabas de hacer|hiciste)',
  "(?:c'est|voilà) (?:comme ça|ainsi|comment) que? ?je(?: \\p{L}+){0,4}|fais-le comme ça la prochaine fois",
);
/** "Next time take the other one": a change of what ran, or a new task when nothing did. */
export const NEXT_TIME = any(
  '(?:next|another|the next) time,? (?:do|handle|use|go|start|run|make|please|just|i want|also|it should|the same|try|check|look|search|skip|include|take|leave|begin|ask|put|sort|give|send|show|write|keep|let|bring|add|you)',
);
/** "'Morning round' means: ...", "by X I mean ...". */
export const MEANS =
  /^["'“”]?[\p{L}\p{N} '-]{2,40}["'“”]? (?:means|stands for|is short for)(?: that)?:? (?:you|to|the|that|do|check|go|look|first|:|a|open|read|get|give|send|please)|\bby ["'“”]?[\p{L}\p{N} '-]{2,40}["'“”]?,? i mean\b/u;

/** The words by which a thing holds for good. */
export const STANDING = any(
  'always|never|ever again|never ever|at all times|under no circumstances|no matter what|without exception|as a rule|on principle|by default|per default|permanently|henceforth|for good',
  'from (?:now|here|this point|today|tonight|this moment|then|tomorrow|this day) ?(?:on|onwards?|forward)?|from now|going forward|moving forward|in (?:the )?future|in (?:the )?futures?|as of (?:now|today)|starting (?:now|today|tomorrow)',
  "(?:do not|don't|dont) (?:you )?(?:ever|\\p{L}+(?: \\p{L}+){0,8} (?:again|any ?more|unless|without|until|before))",
  '(?:no longer|not(?: [^,.;]+){1,8} any ?more|no more|stop (?:it with |with |all )?\\p{L}+|quit \\p{L}+ing|enough with|cut (?:out )?the)',
  "(?:every ?time|each time|whenever|when(?:ever)?|if|before|after|while|once|as long as|unless|until|any ?time) (?:you|you're|your)(?:'re|'ve)?",
  'before (?:sending|deleting|buying|booking|paying|ordering|writing|posting|calling|doing|you|changing|answering|replying|spending|making|moving|publishing|submitting|cancelling|canceling|signing|running|anything)',
  'without (?:asking|my|telling|checking|a yes|an ok|permission|being asked|confirmation|confirming|warning)',
  '(?:until|unless|except when|except if) i (?:say|tell|ask|change)(?: \\p{L}+){0,3}',
  'in (?:every|each|all|any)(?: single| of)?(?: your| the| my)? (?:answer|answers|reply|replies|message|messages|mail|mails|email|emails|case|cases|chat|summary|summaries|report|reports|text|texts)',
  '(?:new|house|standing|general|important|one|first|golden|simple|hard|another|basic|my|a|the) rules?|rule(?: number)? (?:one|1|two|2)|rule:|make it a (?:rule|habit|point)|get (?:used to|in the habit)',
  '(?:any|every|each|all)(?:thing| of)? (?:you|your)(?: \\p{L}+){0,2}',
  "(?:you|bots?|answers?|replies|messages|mails|emails|it|that|this|they|everything|results?|prices?|lists?|summaries|reports?|the \\p{L}+|\\p{L}+s) (?:should|must|have to|has to|need to|needs to|ought to|are to|shall|are not to|mustn't|shouldn't|(?:may|can|cannot|can't)(?= (?:not|never|always|only)))(?: not| never| always| only)?",
  'only ever|only(?: [^,.;]+){1,8} (?:if|when|after|once)|always only',
  '(?:immer|nie|niemals|nie wieder|nie mehr|nicht mehr|ab jetzt|ab sofort|ab heute|von jetzt an|in zukunft|künftig|zukünftig|grundsätzlich|standardmäßig|hör auf|jedes mal wenn du|wenn du)',
  '(?:siempre|nunca|jamás|a partir de ahora|de ahora en adelante|en el futuro|por defecto|deja de|cuando tú)',
  "(?:toujours|jamais|désormais|dorénavant|à partir de maintenant|à l'avenir|par défaut|arrête de)",
);
export const NEGATED = any(
  "never|do not|don't|dont|no|stop|not|without|nie|niemals|nicht|kein\\p{L}*|nunca|jamás|jamais|ne|quit|no more|avoid",
);

/** Said to more than one bot. */
export const ALL_BOTS = any(
  '(?:all|whichever|whoever|each|every ?one|every one|every single one|any ?one|any|none|both|the rest|everybody|the lot|the whole lot) of (?:you|u|them bots|my bots|the bots|your colleagues|my assistants|my helpers|the assistants)',
  "(?:you are|you're) all|you all|y'all|yall|all y'all|you guys|you lot|you two|you both|you bots|the both of you|ye all",
  '(?:all|every|each|any|no|both|none of|the other|the rest of|every single|whichever|any other)(?: of)?(?: the| my| your| our| these| those)?(?: other)? (?:bots?|assistants?|agents?|helpers?|colleagues?)',
  '(?:my|the|these) (?:bots|assistants|agents|helpers)',
  '(?:the )?(?:whole|entire|full) (?:team|crew|gang|bunch|lot|squad)',
  '(?:everyone|everybody|every bot|nobody|no one|no-one)(?: here| in (?:the|this) team| on the team| of you)?(?: should| must| has| needs| is to| may| always| never| please)',
  '(?:hey |hi |ok |okay |listen |attention |note |dear )?(?:everyone|everybody|team|bots|guys|folks|all)(?=[,:!])',
  'across (?:all|the|every)(?: my| the| your)? (?:bots?|board|team|chats?)',
  '(?:tell|inform|and|also|for) (?:all )?(?:of )?(?:the|your) (?:others|other bots|colleagues)|all the others',
  'pass (?:it|this|that) on to (?:the others|all|everyone)|same for (?:the others|all the others|everyone|every bot)|(?:this|that) (?:goes|holds|counts|applies) (?:for|to) (?:all|every|each|everyone|everybody|the whole|you all)(?: \\p{L}+){0,3}',
  'ihr alle|alle (?:meine |von euch|bots)(?:bots)?|jeder (?:bot|von euch)|kein bot|todos (?:vosotros|ustedes|los bots|mis bots)|vous tous|tous (?:les|mes) bots',
);
/** What all shall know is a fact that they know, and no rule. */
export const SHOULD_KNOW = any(
  '(?:should|must|need to|needs to|has to|have to|may|can|ought to|wants? to|gotta) (?:all )?(?:know|be aware|remember|hear|note|keep in mind)',
);

const WEEKDAY =
  '(?:mon|tues?|wednes|thurs?|fri|satur|sun)days?|montags?|dienstags?|mittwochs?|donnerstags?|freitags?|samstags?|sonntags?';
/** A time that comes back. */
export const SCHEDULE = any(
  `(?:every|each)(?: single| other| second| third| few| \\d+| two| three| four| six| couple of)?(?: early| late)? (?:${WEEKDAY}|days?|weekdays?|weekends?|work(?:ing)? ?days?|mornings?|evenings?|nights?|noon|afternoons?|weeks?|fortnight|months?|quarters?|years?|hours?|half hour|minutes?|january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|autumn|fall|winter|christmas|\\d{1,2}(?::\\d\\d)? ?(?:am|pm|o'clock))(?! (?:i|we) (?:ask|say|want|need|tell|send|give))`,
  `(?:every|each) (?:first|second|third|fourth|last|other) (?:${WEEKDAY})(?: of the month| in the month)?`,
  'after (?:every|each) (?:\\p{L}+ ?){1,3}',
  'daily|weekly|bi-?weekly|fortnightly|monthly|hourly|yearly|annually|nightly|quarterly',
  '(?:on|at|by|before) (?:mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|weekdays|weekends|workdays)',
  '(?:on |by |at |before )?(?:the )?(?:first|last|second|third|\\d{1,2}(?:st|nd|rd|th))(?: (?:day|week|working day|business day|\\p{L}+day))? of (?:each|every|the|a) (?:month|week|quarter|year)',
  "(?:at |by |towards? )?(?:the )?(?:end|start|beginning|middle|close) of (?:each|every) (?:month|week|quarter|year|day)|at (?:month|week|year)['’]?s? end|at month-end",
  '(?:once|twice|three times|\\d+ times)(?: a| per| every| each) (?:day|week|month|year|hour)',
  'first thing (?:in the|every|each) morning|every \\d+ (?:hours|minutes|days|weeks)|around the clock',
  `(?:jeden|jede|jedes) (?:${WEEKDAY}|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|tag|morgen|abend|woche|monat|jahr)|täglich|wöchentlich|monatlich|(?:todos|cada) (?:los |las )?(?:lunes|martes|miércoles|jueves|viernes|sábados?|domingos?|días?|mañanas?|semanas?|mes(?:es)?)|(?:tous|chaque) (?:les )?(?:lundis?|mardis?|mercredis?|jeudis?|vendredis?|samedis?|dimanches?|jours?|matins?|semaines?|mois)`,
);
const NOT_DONE =
  "(?!(?: \\p{L}+){0,2}? (?:you|you're|you are|you've|it's|it is|that's|that is|this is|everything is|all is)(?: (?:are|have|is))?(?: \\p{L}+)? (?:done|finished|ready|through|unsure|not sure|stuck|unclear|lost|need|find|found|have|got|cannot|can't|don't|do not|think|see|notice|disagree|set|sent|booked))";
/** "Remind me", "tell me when it is under 600", "keep an eye on". */
export const REMIND = any(
  "remind (?:me|us|him|her)|(?:set|give me|make|put|create|need|want|schedule|like|love)(?: me)?(?: up)? (?:a |an |the )?(?:reminder|alarm|alert|timer|wake-up call)|don't let me forget to|wake me|nudge me|erinner(?:e)? mich|recuérdame|rappelle-moi",
);
export const TELL_WHEN = any(
  `(?:tell|notify|alert|ping|warn|text|message|inform|email|mail|call|buzz|update|poke|page|phone|contact|write|write to|show|send|give|drop) (?:me|us)(?: a (?:message|note|mail|heads[- ]?up|ping|text|line|alert|notification|shout|signal|warning|quick note|short note))?(?: right away| at once| immediately| straight away)? (?:when(?:ever)?|if|as soon as|once|the (?:moment|minute|second|day)|in case|should|every time|each time|before|a day before|an hour before)${NOT_DONE}`,
  `let (?:me|us) know(?: right away| at once| immediately)? (?:when(?:ever)?|if|as soon as|once|the (?:moment|minute|second|day)|in case|should|every time|each time|before)${NOT_DONE}`,
  '(?:give|send|drop) (?:me|us) (?:a |an |some )?(?:heads[- ]?up|shout|signal|warning|notice|note|message|ping|reminder)(?: \\p{L}+){0,4}? (?:before|when|if|as soon as|once|ahead)',
  "(?<!(?:when|whenever|time|if) )i (?:want|need|would like|'d like) to (?:know|hear|be told|be notified|be warned|be alerted|be informed|get a (?:message|ping|note|mail)) (?:when(?:ever)?|if|as soon as|once|the moment|every time|each time)",
  '(?:sag|gib|schreib)(?:e)? mir(?: bitte)?(?: bescheid)?,? (?:wenn|sobald|falls)|melde dich,? (?:wenn|sobald)|dime cuando|avísame (?:cuando|si)|dis-moi quand|préviens-moi (?:quand|si)',
);
export const WATCH = any(
  '(?:keep (?:an|a close|one|your) eyes? (?:on|out)|keep (?:watching|checking|tracking|monitoring|looking|track|tabs|me (?:posted|updated|informed|in the loop|up to date))|watch(?: out)?(?: for)?|monitor|track|look out for|be on the lookout|stay on top of|follow)',
);
/** What happens by itself, without the owner asking for a thing. */
export const EVENT = any(
  `(?:^should|${WHEN}) (?!i |you |you're |we |it's |it is |there's |there is |something |anything |in )(?:[^\\s,]+ ){1,8}?(?:arrives?|comes? (?:in|out|up|back|through)|lands?|writes?|replies|reply|responds?|mails?|emails?|calls?|messages?|posts?|publishes|releases?|drops?|falls?|rises?|climbs?|goes (?:up|down|under|below|over|above|on sale|live|out)|opens?|closes|is (?:due|delivered|late|delayed|cancell?ed|out|back|published|released|available|in stock|paid|overdue|about to)|gets (?:delivered|published|delayed|cancell?ed|cheaper|paid)|expires?|ends?|starts?|begins?|changes?|hits|reaches|cancels?|confirms?|sends?|shows up|appears?|becomes?|runs out|signs?|pays?|leaves|turns)`,
  `${WHEN} (?:there is|there's|there are|i get|i receive|we get|we receive|i have|i've got) (?:a |an |any |new |some |another |mail|something new)`,
);

/** What a bot is told to do: a word of doing where a part of a sentence begins. */
const VERBS =
  `add address admit adjust alert allow analy[sz]e answer apologi[sz]e append apply approve archive arrange ask assume attach
  avoid back base begin be block book bring build buy calculate call cancel capture change charge chase check choose cite
  clean clear click close collect combine come commit compare compile complete compose compress confirm connect consider
  consult contact continue convert copy correct count cover create cross-check cut deal decide decline deduct default defer
  delete deliver describe detail dig dim discard discuss display disregard divide do double-check double download draft draw drop
  edit email end enter estimate evaluate examine exclude expand expect explain export extract feed fetch figure file fill
  filter find finish first fix flag focus follow forget format forward gather generate get give go google grab greet group
  guess hand handle head help hide highlight hold ignore include indicate inform insert inspect install interrupt investigate invite join
  judge jump keep label lead leave let limit link list listen load lock log look mail make manage map mark match measure mention
  merge message mind mix monitor move mute name negotiate note notify number offer omit open order organi[sz]e outline pack paste pause pay
  phone pick ping place plan play please point post prefer prepare present press price print prioriti[sz]e proceed process produce
  promise proofread propose prove provide publish pull push put query quote raise rank rate reach read rebook recommend record redo
  refer refuse register reject release rely remember remind remove rename rent repeat rephrase replace reply report request
  research reserve respect respond rest restart return review rewrite round rule run save say scan schedule scroll search see
  select send separate serve set settle share shorten show shut sign simplify skip sort speak spell spend split stand start state
  stay stick stop store strip structure submit subtract suggest sum summari[sz]e support suppose switch take talk target tell test text think throw time tidy
  total trace track translate treat trim trust try turn type unsubscribe update upload use validate verify view visit wait wake walk
  warn watch weigh work wrap write`
    .split(/\s+/)
    .join('|');
const VERBS_DE =
  'antworte|schreib|schreibe|sprich|nimm|gib|zeig|zeige|such|suche|prüf|prüfe|vergleich|vergleiche|lass|mach|mache|frag|frage|schick|schicke|nenn|nenne|sortier|sortiere|verwende|benutz|benutze|buch|buche|lies|sag|sage|fass|fasse|achte|vermeide|busca|compara|mira|usa|escribe|responde|dame|envía|cherche|compare|regarde|utilise|écris|réponds|donne|envoie';
export const DO = new RegExp(
  `(?:^|[,;:–—-] ?|\\b(?:then|and|also|please|first|next|afterwards|finally|just|always|never|only|don't|dont|do not|to|or|but|bitte|dann|und|immer|nie|niemals) )(?:(?:always|never|also|just|please|only|first|then|at least|directly|instead|simply|quickly|carefully|immediately|ever) )*(?:${VERBS}|${VERBS_DE})(?![\\p{L}\\p{N}'])`,
  'u',
);
export const STARTS_DO = new RegExp(
  `^(?:(?:always|never|also|just|please|only|first|then|don't|dont|do not|do|instead|simply|bitte|immer|nie|niemals|at least|ever|kindly|go ahead and) )*(?:${VERBS}|${VERBS_DE})(?![\\p{L}\\p{N}'])`,
  'u',
);
/** A word of doing with something after it that is done to: "give me the wind", where no comma stands before it. */
export const DO_SOMETHING = new RegExp(
  `(?<![\\p{L}\\p{N}'])(?<!(?:to|i|we|they|the|a|my|your) )(?:${VERBS}|${VERBS_DE}) (?:me|us|the|a|an|my|your|them|it|this|these|those|two|three|five|only|at|for|in|both|all|every|each|out|up|first|if|what|whether|who|which|and|mir|zuerst|den|die|das|meinen|meine|el|la|los|las|le|les|mi)(?![\\p{L}\\p{N}])|(?<![\\p{L}])look (?:on|into|through|over|around)(?![\\p{L}])`,
  'u',
);
/** "Check Ticketry", in the owner's own capitals: a dictated sentence has no comma before it. */
export const DO_AT_A_NAME =
  /(?<![\p{L}\p{N}'])(?<!(?:to|I|i|we|they|the|a|my|your) )(?:check|compare|search|open|use|try|visit|browse|consult|query) (?!I(?![\p{L}]))\p{Lu}/u;
/** "You should", "I want you to", "make sure". */
export const TOLD = any(
  "you(?:'re| are)? (?:should|must|need to|have to|can|could|will|are to|shall|may|ought to|always|never|do|don't|do not|shouldn't|mustn't|cannot|can't|only|supposed to|not to|no longer|to|expected to|also|first|then)",
  "(?:i|we)(?:'d| would| really| always| never| only| just| do| don't| do not)* (?:want|need|like|expect|prefer|love|ask|rather|rely on|hate|trust|wish|require)(?: it when| it if| that| for)? (?:you|your|all of you|every bot|you all)",
  '(?:make|be) (?:sure|certain)|see to it|take care (?:to|that|not)|mind that you|du (?:sollst|musst|darfst|kannst)|ich (?:will|möchte),? dass du',
  "(?:it|that|this|what) (?:annoys|bothers|bugs|drives|irritates) me|i (?:hate|dislike|don't like|do not like|can't stand|love|like|appreciate) (?:it )?when (?:you|bots|answers|messages)",
);
/** Said about what was just said, and of nothing that holds. */
export const TALK =
  /^(?:never mind|nevermind|go on|sounds? |(?:i|we)(?: (?:don't|do not|didn't|\p{L}+))? (?:think|guess|mean|see|understand|agree|disagree|wonder|hope|believe|doubt|suppose|know|don't know|am not sure|forgot)(?![\p{L}])|(?:i'm|i am|we're) (?:not sure|unsure|done|back|here|sorry|late|ready|off|confused|lost)(?![\p{L}])|not (?:sure|yet|now|really|bad)|good (?:morning|night|evening|idea|question|job|work)|well done|no idea|egal|nicht so wichtig)/u;
/** "I want a summary every morning": what the owner wants to have, and not what they want to do. */
export const WANTS_HAVE =
  /^(?:i|we)(?:'d like| would like| want| need|'d love) (?!to (?!know|see|hear|get|have|be told|receive))/u;
/** What the owner wants to get from the bot, not what they are like. */
export const WANTS_SHOWN = any(
  "(?:i|we)(?:'d| would| really| always| never| only| just| still| also| do| don't| do not| dont|'ll)* (?:want|need|like|expect|prefer)(?: to)?(?: always| never| only)? (?:see|hear|get|read|be asked|be told|approve|confirm|decide|have the last word|be the one|sign off|know|be informed|be shown|check)",
);
/** How a bot talks, asks and behaves, whatever its work is. */
export const MANNER = any(
  '(?:in|auf|en) (?:english|german|spanish|french|italian|dutch|portuguese|polish|deutsch|englisch|español|français|plain (?:language|words|english)|simple (?:words|terms|language))',
  '(?:your|the|my|all|long|short|shorter|longer|every|each|an|any) (?:answers?|repl(?:y|ies)|responses?|tone|style|wording|language|voice|manner|greetings?|introductions?|sign-?offs?|messages?(?: to me)?|sentences?|paragraphs?|explanations?|apolog(?:y|ies)|jokes?|opinions?)',
  'answers?|repl(?:y|ies)|respond|speak|talk|emojis?|smileys?|exclamation (?:marks?|points?)|bullet ?points?|bullets?|jargon|small ?talk|filler|fluff|buzz ?words?|slang|sarcas\\p{L}*|humou?r|jokes?|compliments?|flatter\\p{L}*|dashes|markdown|headings?|headers?|capital letters|caps|abbreviations?|acronyms?',
  'call me(?! (?:a|an|the|back|when|if|at|in|on|tomorrow|later|now)(?![\\p{L}]))|address me|greet|sign (?:off|with|as)|use (?:my|the) (?:first|last|full) name|first name|last name|say (?:sorry|thanks|hello|please)|apologi[sz]e|flatter|praise|thank me|sugar-?coat|beat around the bush|get to the point|to the point|du oder sie|duz\\p{L}*|siez\\p{L}*',
  '(?:be|stay|keep it|keep them|sound|more|less|too|remain) (?:brief|short|concise|polite|formal|informal|direct|honest|blunt|frank|friendly|casual|careful|clear|patient|kind|professional|serious|positive|critical|quiet|proactive|cheerful|chatty|wordy|verbose|nice|human|precise|simple|calm|warm|neutral|skeptical|sceptical)',
  'ask(?: for)?(?: me| my| permission| before| first| back| twice| questions?| one question| if| whether)|check (?:back )?with me|confirm with me|run it (?:by|past) me|my (?:ok|okay|approval|permission|go-ahead|yes|consent|confirmation|blessing)|get back to me first|without (?:asking|my|telling|checking|permission|being asked|confirmation|confirming|warning)|(?:any|follow-up|clarifying|unnecessary|too many) questions|show me (?:first|before|the draft)|before (?:you )?(?:send|delete|buy|book|pay|order|post|call|do|spend|publish|submit|sending|deleting|buying|booking|paying|ordering|posting|calling|doing|spending|publishing|submitting|chang\\p{L}*|anything|answering|replying)',
  "(?:make|making) (?:things|stuff|anything|it|facts|numbers) up|invent|guess(?:ing|es)?|admit|say so|say (?:that|when|if) you|tell me (?:honestly|the truth|plainly|when you|if you|what you)|not sure|unsure|uncertain|don't know|do not know|be wrong|mistakes?|sources?|cite|assum(?:e|ing|ptions?)|speculat\\p{L}*|lie|pretend|hallucinat\\p{L}*",
  "(?:message|disturb|text|write to|contact|interrupt|wake|bother|ping|call|notify|mail) me(?! an? )|notifications?|after (?:\\d+|ten|eleven|midnight|nine) ?(?:pm|at night|o'clock)?|quiet hours|at night|on (?:sundays?|weekends?|saturdays?|holidays?)|during (?:dinner|meetings|work|the night)|late at night",
  '(?:celsius|fahrenheit|metric|imperial|kilomet(?:er|re)s?|miles|24-?hour|12-?hour|am\\/pm|military time|date format|time ?zone|decimal (?:comma|point)|iso dates?|thousands separators?|british spelling|american spelling|spelling|grammar|oxford comma)',
  '(?:spend|pay|buy|send|delete|post|publish|share|sign|promise|agree to|commit to|give (?:out|away)|reveal|forward|tell anyone|tell others) (?:any )?(?:money|anything|something|things|files?|my (?:data|address|number|name|details|calendar|mails?|emails?|files?|phone)|personal|private|on my behalf|in my name|for me|stuff|mails?|emails?|messages?|to (?:anyone|others|strangers|other people)|more than)',
  'two options|one option|three options|options|summary first|short version|bottom line|the answer first|with the (?:answer|result|conclusion)|tl;?dr|step by step|one (?:sentence|line|word|thing at a time)|\\p{L}+ (?:sentences|lines|words)(?: or less| at most| max)?|at most \\p{L}+ (?:sentences|lines|words|questions)',
  'du|sie|kurz|knapp|höflich|antwort\\p{L}*|respuestas?|respond\\p{L}*|réponses?|répond\\p{L}*|deutsch|englisch',
);
/** It speaks of the job that is there. */
export const THIS_JOB = any(
  '(?:in|for|with|on|during|of|to) (?:this|these|that|those|such|your) (?:\\p{L}+ )?(?:task|job|search(?:es)?|compar\\p{L}+|list|report|round|check|table|summary|routine|results?|overview|lookup|kind of \\p{L}+|sort of \\p{L}+|type of \\p{L}+)',
  '(?:this|that) (?:task|search|job|report|check|comparison|round|summary|overview)',
);
/** Something changes in what is there: "not Hertz any more", "also check Google Flights". */
export const CHANGES = any(
  'any ?more|any longer|instead|as well|too|also|no longer|after all|from the list|to the list|back in|out of it|rather than|not in there|plus|and also|additionally|on top|next time|again|statt(?:dessen)?|nicht mehr|auch|kein\\p{L}* mehr',
);
export const STARTS_CHANGE =
  /^(?:no|not|nope|nah|also|plus|instead|rather|without|skip|drop|leave|add|remove|include|exclude|only|forget|forget about|take|sort|order|rank|then|and|after that|afterwards|finally|at the end|first|before that|same for|put|show|use|try|switch|replace|swap|make|change|auch|nicht|ohne|lass|dann)(?![\p{L}\p{N}])/u;

/** "Find me a restaurant", "book a rental car": what is wanted now, also where a task has that name. */
export const ASKS_FOR =
  /^(?:(?:now|ok|okay|please|just|then|and|so|hey|hi)[ ,]+)*(?:find|get|book|search|look|show|give|do|run|start|make|check|compare|order|plan|reserve|rent|buy|fetch|suggest|recommend|open|prepare|write|i need|i want|i'd like|i would like|let's)(?![\p{L}])/u;

/** "Forget Hertz", "add Kestrel": said of a place of a task it is of every time. "Skip Hertz" may be for once. */
export const LESS_OR_MORE =
  /^(?:(?:please|and|ok|okay|no|now)[ ,]+)*(?:forget(?: about)?|drop|remove|delete|exclude|take out|get rid of|add|include)(?![\p{L}])/u;

/** "Trip search shouldn't": what a thing that is named has to do. */
export const HAS_TO = any(
  "(?:should|must|shall|ought to|has to|needs to|may|can|will|does|do|is)(?:n't| not)?|cannot|can't|won't|soll|darf|muss",
);
/** "Tell me when you're done": said of the job at hand. */
export const WHEN_DONE = any(
  "(?:when|once|as soon as|if) (?:you|you're|you are|you've|you have|it's|it is|that's|this is|everything is|all is)(?: \\p{L}+){0,3}? (?:done|finished|ready|through|got it|have it|found it|there|set|stuck|back)|what you (?:think|can|find|found|did|have|got|need|mean|know)",
);
/** What the owner says of themselves, of others and of the world. */
export const OF_THE_WORLD =
  /^(?:i|i'm|im|i've|i'd|i'll|we|we're|we've|we'd|my|our|mine|he|she|they|his|her|their|it|it's|there|the|a|an|this|that|these|those|ich|wir|mein\p{L}*|unser\p{L}*|er|es|mi|mis|yo|je|j'|mon|ma|mes)(?![\p{L}\p{N}])/u;
/** That something is so: "Tom is my accountant", "early trains make me tired". */
export const IS_SO = any(
  'is|are|was|were|has|have|had|makes?|made|lives?|works?|likes?|loves?|hates?|costs?|starts?|opens?|closes|belongs?|speaks?|studies|got|gets?|turned|moved|started|prefers?|goes|comes|runs|means|ist|sind|hat|es|son|tiene|est|sont|a',
);
/** A verb of the owner's own life beside "always" or "never": how they live and not how the bot works. */
export const OWN_LIFE =
  /^(?:i|we|my|our|he|she|they|his|her|ich|wir|mein\p{L}*)(?:'d|'m|'ve|'re)?(?: \p{L}+){0,3}? (?:(?:have |has |had |am |are |is |was |been |don't |do not |usually |really |nearly |almost |rather |will |would |can |can't |cannot )*)(?:always|never|usually|normally|generally|mostly|often|rarely|hardly ever|immer|nie|niemals)\b/u;
export const TASTE = any(
  "(?:i|we|he|she|they)(?:'d| would| really| always| never| only| just| do| don't| do not| dont| usually| generally| mostly| much| absolutely| can't| cannot| am| 'm| is| are| rather| still| also)* (?:like|likes|love|loves|hate|hates|dislike|dislikes|prefer|prefers|enjoy|enjoys|adore|detest|favou?r|fancy|stand|care for|allergic|fond of|a fan of|into|vegetarian|vegan|want|need|eat|eats|drink|drinks)",
  'my (?:favou?rite|preferred|usual|least favou?rite)|favou?rite',
);
export const REMEMBER = any(
  "remember(?: that| this)?|keep in mind|for (?:the|your) (?:record|information|reference)|fyi|note that|just so you know|so you know|you should know|don't forget(?: that)?|do not forget(?: that)?|never forget(?: that)?|merk dir|denk daran",
);
/** Something the owner wants once. */
export const NOW = any(
  "(?:right )?now|today|tonight|tomorrow|this (?:week|weekend|time|morning|evening|afternoon|month|once|one)|right away|for once|once more|just this once|only this time|for the moment|at the moment|for now|quickly|asap|next (?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|summer|year)|(?:on|by|until|before|for|this) (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:the )?\\d{1,2}(?:st|nd|rd|th)?(?: of)? (?:january|february|march|april|may|june|july|august|september|october|november|december)|jetzt|heute|morgen|diesmal|ahora|hoy|maintenant|aujourd'hui",
);

/** A number, a word or a name that opens something, with what it is good for (R-374, the row of the vault). */
export const CREDENTIAL =
  /\b(?:pass(?:word|code|phrase|wort)|pins?|pin ?code|(?:company|corporate|discount|promo(?:tion)?|coupon|voucher|booking|member(?:ship)?|door|gate|garage|alarm|access|entry|lock|lock ?box|safe|locker|backup|recovery|security|rate|contract|customer|referral|team|employee|parking|building|unlock) (?:code|number|id|key|no\.?|nr\.?)|(?:frequent[- ]fl[iy]er|loyalty|rewards?|miles|bonus|hilton|marriott|hertz|avis|account|card|policy|insurance|passport|tax|social security|driver'?s licen[cs]e|licen[cs]e|licence plate|national id|id card|customer|bank|routing|serial|confirmation|reservation) (?:number|id|no\.?|nr\.?|key)|log-?in|user ?name|user ?id|(?:\p{L}+ ){1,3}(?:number|code|id|rate|membership|no\.) (?:(?:at|for|with|of|in) (?:the )?[\p{L}\p{N}.' -]{2,30}? )?(?:is|=|:|\d{4,})|api key|licen[cs]e key|access token|iban|ssn|wi-?fi|wlan|code|combination|combo|lock ?box|key ?box|keypad)\b/iu;
/** Names of things with a number that opens nothing. */
export const HAS_A_NUMBER = any(
  'flight|train|bus|iphone|model|gate|order|room|seat|version|size|year|build|chapter|page|ticket|parcel|tracking|platform|exit|highway|road|street|invoice',
);
/** Numbers that say where or how to reach somebody, and open nothing. */
export const NO_CREDENTIAL =
  /\b(?:phone|telephone|mobile|cell|handy|fax|zip|postal|post|area|country|dress|colou?r|source|qr|bar|morse|building|house|flat|room|shoe|dress|error|status|exit|legal|penal|tax) ?(?:codes?|numbers?|size)?\b/iu;
/**
 * A mode of a bot, or that it may do something without asking: a setting that the policy engine holds. Written down as a
 * rule it would change nothing, so the model that answers changes it with the tool for it.
 */
export const SETTING = any(
  '(?:read[- ]only|plan|auto(?:matic)?|manual|yolo)(?: mode)|read[- ]only$|only (?:ever )?read(?: things| along| stuff)?$',
  "(?<!(?:never|not|n't) )(?:you )?(?:may|can|are allowed to|are free to|have my ok to|have permission to|go ahead and)(?! (?:not|never|no)\\b)(?:,? [^\\s.;]+){1,10} without (?:asking|my ok|my okay|my permission|my approval|permission|confirmation|confirming|checking|a yes|approval)",
  "(?:stop|quit|don't|dont|do not|never|no need to|no longer|you don't (?:need|have) to|you needn't|you do not (?:need|have) to)(?: ever| always)? (?:ask|asking|check|checking|wait|waiting|request|requesting)(?: me| with me)?(?: again)?(?: first)?(?: for (?:my |a |an |any )?(?:permission|ok|okay|approval|confirmation|yes|go-ahead)|(?: to approve(?: things| everything)?)| before (?:you )?\\p{L}+)",
);
