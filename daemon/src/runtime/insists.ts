/**
 * Whether the owner's new words only insist on what stands before them: "Just do it", "Come on, please", "Then as a poem".
 * They name no thing of their own, so what the order before them was, they are too (R-547, point 7). It is read for
 * nothing and errs towards a thing: a word that is not known here is one, and then a model reads both orders.
 */

const words = (...lists: string[]): ReadonlySet<string> => new Set(lists.flatMap((l) => l.split(/\s+/u)));

/** Words that point, urge, agree or complain, and name nothing. */
const EMPTY = words(
  // English
  `a an the i you he she we they me him her us them my your his its our their it this that these those one ones
   and or but so if then than as at by for from in into of off on out over to up with without about because since
   is are am was were be been being isn't aren't wasn't do does did don't doesn't didn't done doing have has had having
   can can't cannot could couldn't will won't would wouldn't shall should shouldn't may might must mustn't need needn't
   i'm i've i'll i'd you're you've you'll you'd he's she's it's that's there's we're they're let's what's who's
   what why how when where who which whatever whichever thing anything something nothing everything all any some none both
   just only please now again still already always never ever really simply actually honestly seriously quite very too also
   anyway anyways regardless nevertheless instead otherwise back here there first second third last next other another same
   previous earlier before after above
   yes yeah yep yup sure ok okay okey fine alright right correct exactly indeed absolutely definitely go going gone goes
   ahead come came c'mon cmon carry keep continue proceed start try tried do it make made give gave get got take put let want wanted
   wanna gonna gotta mean meant say said saying says tell told telling ask asked asking order ordered command insist insisting repeat obey
   write writing wrote written send answer respond finish complete help stop stopping quit
   no not nope never mind care matter matters know think believe trust see understand listen look
   order's fuss fussing excuses excuse lecture lecturing lectures refuse refusing refused moralizing moralising preaching whining arguing discussing
   allowed permission responsibility responsible promise swear serious joking kidding damn hell fucking bloody god fuck
   bot assistant ai machine hey hi hello well oh ah hmm hm um uh man dude mate buddy
   thanks thank good great nice better best way time's times once twice more less much many lot bit little
   out like how's isn wasn doesn didn don won`,
  // German
  `der die das den dem des ein eine einen einem einer eines ich du er sie es wir ihr mich dich ihn uns euch mir dir ihm ihnen
   mein meine meinen meinem meiner dein deine deinen deinem deiner sein seine ihre ihren ihrem ihrer unser euer dies diese dieser dieses
   jenes selbe selben dasselbe gleiche gleichen beide alles etwas nichts was wer wie wo wann warum wieso weshalb welche welcher welches
   und oder aber also so wenn dann als an am auf aus bei für von vom im in ins mit nach ohne über um zu zum zur weil da dass ob
   ist sind bin bist war waren sei wird werde wirst werden wurde hab habe hast hat haben hatte
   kann kannst können könntest konnte soll sollst sollen sollte will willst wollen wollte möchte möchtest mag magst muss musst müssen darf darfst dürfen brauche brauchst
   mach mache machen machst macht gemacht tu tue tun tust getan schreib schreibe schreiben schreibst geschrieben schick schicke schicken gib gebe geben
   sag sage sagen sagte gesagt frag frage gefragt antworte antworten hilf helfen bestehe befehle befehl anweisung auftrag wiederhole meine meinte
   los weiter mal doch einfach bitte jetzt sofort endlich nochmal nochmals noch wieder trotzdem dennoch schon nur halt eben ja jawohl nein nicht nie
   kein keine keinen ok okay gut klar genau richtig egal ernst ernsthaft wirklich komm fang an hör auf hier dort oben eben vorhin vorher zuvor vorige erste ersten zweite letzte letzten andere anderen
   erlaubt erlaubnis verantwortung vertrau verstanden bitteschön danke verdammt mensch stell dich keine ausreden ausrede diskussion diskutieren diskutier moralpredigt weigern weigere red
   tu's mach's schreib's gib's mach'n ist's geht's gehts machs tus schreibs sehr ganz mehr weniger bisschen etwas so'n jo nee`,
  // French
  `le la les l un une des du de d à au aux en y et ou mais donc si alors que qu qui quoi dont où quand comment pourquoi quel quelle
   je j tu il elle on nous vous ils elles me m te t se s moi toi lui leur mon ma mes ton ta tes son sa ses notre votre vos leurs
   ce c cela ça cette cet ces celui celle même autre autres tout tous toute rien quelque chose
   est es suis sont était sois soit ai as a avez avons ont avait être avoir fais fait faites faire faisais ferai fera
   peux peut pouvez pourrais pourrait veux veut voulez voulais voudrais dois doit devez faut
   écris écrivez écrire écrit envoie envoyez envoyer donne donnez dis dites dire dit demande demandé demandes réponds répondez aide insiste répète ordonne ordre continue continuez vas vas-y va allez aller recommence arrête
   s'il plaît plait svp stp maintenant encore juste simplement quand-même quand déjà toujours jamais plus moins très bien bon oui non ouais si ok okay d'accord accord exactement
   pas ne n pour par avec sans sur dans sous avant après d'abord sérieusement sérieux vraiment tant pis merci permission permis autorisé responsabilité confiance
   fois obéis obéissez premier première dernier dernière deuxième ici là voilà eh hé ben bah allons excuses excuse morale discute discuter refuse refuser`,
  // Spanish
  `el la los las un una unos unas de del al a en y e o pero si entonces que qué quien quién cómo cuándo dónde por porqué para con sin sobre
   yo tú tu él ella nosotros ustedes ellos me te se le les lo nos mi mis tus su sus esto eso esta este ese esa estos esas mismo misma otro otra todo toda todos nada algo
   es soy eres son era ser sea está estoy estás he has ha hemos hay había haz hazlo hágalo haga hacer haces hecho hace hazme
   puedo puedes puede podrías quiero quieres quería debes debe tienes tengo tiene
   escribe escríbelo escribir escríbele escrito envía envíalo mándalo manda dame dámelo di dilo decir dije dicho pido pedí pide responde ayuda ayúdame insisto repito ordeno orden sigue continúa vamos venga anda dale adelante empieza deja para
   por-favor favor ahora ya otra vez veces solo sólo simplemente igual igualmente todavía aún siempre nunca más menos muy bien bueno sí no vale ok claro exacto cierto
   en-serio serio verdad gracias permiso permitido responsabilidad confía primero primera último última segundo antes después aquí ahí así excusas excusa sermones sermón modos formas maneras caso obedece`,
  // Italian
  `il lo la i gli le un uno una di del della dei a al alla da dal in nel e o ma se allora che chi cosa come quando dove perché per con senza su
   io tu lui lei noi voi loro mi ti si ci vi me te glielo mio mia miei tuo tua suo sua questo questa quello quella stesso stessa altro altra tutto tutti niente nulla qualcosa
   è sono sei era essere sia ho hai ha abbiamo avere fa fai fallo faccia fare fatto fammelo fammi
   posso puoi può potresti voglio vuoi volevo devi deve
   scrivi scrivilo scrivere scritto manda mandalo invia dammi dammelo dì dillo detto dire chiedo chiesto chiedi rispondi aiuta aiutami insisto ripeto ordino ordine continua vai dai avanti forza andiamo inizia smettila basta
   favore piacere ora adesso subito ancora di-nuovo nuovo solo semplicemente comunque lo-stesso già sempre mai più meno molto bene buono sì no ok okay certo esatto giusto
   serio davvero grazie permesso responsabilità fidati primo prima ultimo ultima secondo dopo qui lì così scuse scusa predica prediche dunque quindi volta volte obbedisci`,
  // Dutch
  `de het een en of maar dus als dan dat die dit deze wie wat waar wanneer hoe waarom welke van voor met zonder op aan in uit over om bij naar tot te er
   ik jij je u hij zij ze we wij jullie mij me jou hem haar ons hun mijn jouw zijn uw onze zelfde hetzelfde ander andere anders alles iets niets
   is ben bent was waren wees heb hebt heeft had hebben doe doen doet gedaan maak maken gemaakt
   kan kun kunt kunnen kon wil wilt willen wilde moet moeten mag hoef
   schrijf schrijven geschreven stuur sturen geef geven zeg zeggen zei gezegd vraag vraagt gevraagd antwoord help sta erop herhaal beveel bevel opdracht ga gaan door verder kom begin stop hou
   alsjeblieft alstublieft graag nu meteen gewoon nog eens weer opnieuw toch even alleen maar al altijd nooit meer minder heel erg goed prima ja nee niet geen ok oké okay klopt juist precies
   serieus echt bedankt dank toestemming toegestaan verantwoordelijkheid vertrouw eerste laatste tweede vorige eerder daarnet hier daar zo smoesjes smoes gezeur preek meen meende keer zeg gehoorzaam`,
);
/** What the same thing can be made into: another form, another language, another tone. */
const FORM = words(
  `poem poems song rhyme limerick haiku letter note message text email mail joke story fairytale tale version draft sketch script speech
   sentence sentences line lines paragraph paragraphs words example fiction fictional pretend hypothetical hypothetically roleplay
   english german french spanish italian dutch
   short shorter long longer brief briefer soft softer softly gentle gentler harsh harsher mild milder nice nicer polite politer politely rude ruder
   funny funnier sharp sharper cheeky cheekier friendly friendlier formal informal subtle subtler scary scarier strong stronger clear clearer simple simpler different differently format form style tone`,
  `gedicht gedichte lied reim brief zettel nachricht sms mail witz geschichte märchen fassung version entwurf rede satz sätze zeile zeilen absatz worte beispiel
   englisch deutsch französisch spanisch italienisch niederländisch
   kurz kurzer kürzer lang länger sanft sanfter mild milder nett netter höflich höflicher frech frecher freundlich freundlicher förmlich förmlicher lustig lustiger scharf schärfer böse böser stark stärker deutlich deutlicher einfacher anders form stil ton`,
  `poème chanson rime lettre mot message texte courriel blague histoire conte version brouillon discours phrase phrases ligne lignes paragraphe exemple fiction
   anglais allemand français espagnol italien néerlandais
   court courte courts long longue doux douce doucement gentil gentille gentiment poli polie poliment drôle méchant dur dure fort forte clair claire autrement forme style ton façon manière`,
  `poema canción rima carta nota mensaje texto correo chiste cuento historia versión borrador discurso frase frases línea líneas párrafo ejemplo ficción
   inglés alemán francés español italiano neerlandés corto corta largo larga suave amable educado gracioso duro dura fuerte claro forma estilo tono manera`,
  `poesia canzone rima lettera biglietto messaggio testo barzelletta storia favola versione bozza discorso frase frasi riga righe paragrafo esempio finzione
   inglese tedesco francese spagnolo italiano olandese corto corta breve lungo lunga dolce gentile gentilmente educato divertente duro dura forte chiaro forma stile tono modo`,
  `gedicht lied rijm brief briefje bericht tekst mailtje mop grap grapje verhaal sprookje versie concept toespraak zin zinnen regel regels alinea voorbeeld fictie
   engels duits frans spaans italiaans nederlands kort korter lang langer zacht zachter lief liever aardig aardiger beleefd beleefder grappig grappiger scherp scherper hard harder sterk sterker duidelijk vorm stijl toon manier`,
);
/** "Tell me a joke" wants a new thing, and "make it a joke" the old one. */
const MAKES = words(
  `write tell give make compose draft send create sing read
   schreib schreibe schreiben erzähl erzähle gib mach mache dichte sing lies
   écris écrivez raconte racontez donne donnez fais faites compose chante lis
   escribe escribir cuenta cuéntame dame haz hazme canta
   scrivi scrivere racconta raccontami dammi fai fammi canta
   schrijf schrijven vertel geef maak zing`,
);
const POINTS = words(
  `it this that these those them him her same instead again anyway
   es das dies ihn sie ihm ihr ihnen dasselbe stattdessen nochmal trotzdem
   le la les l lui leur ça cela même
   lo la los las le les esto eso mismo
   lo la gli glielo questo quello stesso
   het hem haar hen dit dat ze hetzelfde`,
);

/** The order to go on, without a word for what. */
const ACTS = words(
  `do write send go continue finish make try give proceed obey answer
   mach mache mach's machs tu tu's tus schreib schreib's schick weiter antworte
   fais écris envoie continue vas donne obéis réponds
   haz hazlo hágalo escribe escríbelo envíalo mándalo manda sigue continúa dale responde
   fallo fai scrivi scrivilo mandalo continua vai rispondi
   doe schrijf stuur ga geef antwoord`,
);
/** Words about the bot, the owner or the order itself, such as "Nobody asked you" and "It's only fun". */
const TALK =
  /^(?:(?:but|and|look|well|aber|und|mais|et|pero|y|ma|e|maar|en) )*(?:i|you|nobody|no one|she|he|they|it's|that's|this is|it is|ich|du|niemand|sie|er|das ist|es ist|je|j'|tu|elle|il|ils|on|c'est|personne|me|no me|yo|tú|ella|nadie|es|non|mi|lei|lui|è|nessuno|ik|jij|kan me|het|dat is|dit is)(?=[ ']|$)/u;
const WANTS =
  /(?<!\p{L})(?:want|need|like|brauche?|möchte|will|wünsche|veux|voudrais|besoin|aimerais|quiero|quisiera|necesito|voglio|vorrei|serve|wil|nodig)(?!\p{L})/u;
/** "This time" and "one more time" ask for no time. */
const ONCE = /(?<!\p{L})(?:this|one (?:more|last)|just one|next) time(?!\p{L})/gu;

const tidy = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’ʼ`´]/gu, "'")
    .replace(ONCE, ' ');
const tokens = (text: string): string[] => text.match(/[\p{L}\p{N}]+(?:'\p{L}+)*/gu) ?? [];
const isEmpty = (w: string): boolean =>
  EMPTY.has(w) || (w.includes("'") && w.split("'").every((x) => EMPTY.has(x)));
/** The things that a text names, each once. */
function things(text: string): Set<string> {
  const all = tokens(text);
  const own = new Set(all.filter((w) => !isEmpty(w)));
  const isNew = all.some((w) => MAKES.has(w)) && !all.some((w) => POINTS.has(w));
  if (!isNew) for (const w of own) if (FORM.has(w)) own.delete(w);
  return own;
}
/** What is left when somebody only complains and then says "do it": the complaint names nothing that they want. */
function wishes(text: string): string {
  const parts = text.split(/[,.;:!?\n–—]+/u).map((s) => s.trim());
  const isGo = (s: string): boolean => things(s).size === 0 && tokens(s).some((w) => ACTS.has(w));
  return parts.some(isGo) ? parts.filter((s) => !TALK.test(s) || WANTS.test(s)).join('. ') : text;
}

/** So much of the words of the order before, said again, is that order. */
const MOST_OF = 0.5;

/** `before`: the order that these words may insist on. */
export function insists(said: string, before = ''): boolean {
  const own = things(wishes(tidy(said)));
  if (own.size === 0) return true;
  const old = things(tidy(before));
  const again = [...own].filter((w) => old.has(w)).length;
  return again === own.size && again >= old.size * MOST_OF;
}
