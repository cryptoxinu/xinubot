// The words by which an order is known (R-023). Each language has its own: what says nothing in one can be a refusal in
// another, as "no" is "in the" in Portuguese. All lists are closed, and a word that is missing is one question to the
// owner.

export type WordSet = ReadonlySet<string>;
export const words = (all: string): WordSet => new Set(all.trim().split(/\s+/));
/** Phrases, with a comma between two of them. The longest first, so that none is cut by a shorter one. */
const phrases = (all: string): readonly string[] =>
  all
    .split(',')
    .map((p) => p.trim().replaceAll(/\s+/g, ' '))
    .filter((p) => p !== '')
    .toSorted((a, b) => b.length - a.length);

export interface Language {
  /** What adds something, as an order says it. */
  adds: WordSet;
  /** What sends something to somebody. Only these send a message, and they add something as well. */
  sends: WordSet;
  /** The same acts where they stand behind what they are about: "Kannst du Rot eintragen?" */
  infinitives: WordSet;
  /** Of these the ones that send. */
  sendings: WordSet;
  /** Such a wish has the form of a question, and `wishing` has not. "Did you" and "Hast du" are none. */
  asking: readonly string[];
  wishing: readonly string[];
  /** Right before the name of whoever gets it or of a detail, and nowhere else: "Red a Tickets, no" is a refusal. */
  to: WordSet;
  /** Only this can introduce a field after dictated text. Other prepositions can end the text itself. */
  withDetail: string;
  /** Articles, and whose it is. Before one of these a word is a thing and no act: "the note", "my post". */
  its: WordSet;
  /** What says nothing for or against, wherever it stands. */
  empty: WordSet;
  /** The same in more words. */
  says: readonly string[];
  /** What a thing that is added is called. Of several, "notes", none is meant. */
  things: WordSet;
  /** Right before what is to be written down: "a ticket called Red", "saying I am late". */
  called: readonly string[];
  /** The order is for this day, and so for now. */
  today: string;
  /** So a message begins, before it says what to do. Behind that some of these say "later": "luego", "poi". */
  first: WordSet;
  /** Before the last thing of several. */
  joins: WordSet;

  // What the owner could mean for the bot, where it stands without marks beside the thing itself.

  /** When, and whether at all. */
  when: WordSet;
  no: WordSet;
  /** How, and how often. */
  how: WordSet;
  /** So one talks to the bot about the order itself. */
  stops: WordSet;
  /** So something begins on which the order depends, or which takes something out. */
  depends: WordSet;
  /** So a detail begins that says how it is done: "by post", "in German", "from my list". */
  detail: WordSet;
  /** The owner or the bot. A thing on a list is about neither. */
  who: WordSet;
}

export const EN: Language = {
  adds: words(`
    add put create make write note log enter insert append jot save record file drop pop stick post
    submit open new
  `),
  sends: words('send post forward share email e-mail mail message text write submit reply answer'),
  infinitives: words('-'),
  sendings: words('-'),
  asking: phrases('can you, could you, would you, will you, can u, could u, would u, can ya'),
  wishing: phrases(`
    i want you to, i need you to, i'd like you to, i want to, i'd like to, i would like to, i need
    to, i have to, we need to, we have to, i wanna, i gotta
  `),
  to: words('to into in onto on at with'),
  withDetail: 'with',
  its: words('a an the my our your his her their its this that these those of another'),
  empty: words(`
    please kindly hey hi hello ok okay thanks thank you now also and that a an the my our as down
    just yes yeah yep sure then again asap new quick quickly short another
  `),
  says: phrases(`
    right now, right away, straight away, as soon as possible, for me, for us, a note of, note of,
    go ahead and, go ahead, let's, thanks so much, thank you so much, thanks a lot, many thanks,
    thanks in advance, real quick, one more
  `),
  things: words(`
    task todo note ticket item entry card issue row line message mail email e-mail text comment post reminder
    record
  `),
  called: phrases(`
    called, named, titled, saying, that says, with the title, with the name, with the text, with the
    words
  `),
  today: 'today',
  first: words(`
    next sorry oh ah so well great perfect cool nice good right first morning
  `),
  joins: words('and &'),
  when: words(`
    tomorrow tonight today now later soon eventually afterwards yesterday morning noon afternoon
    evening night midnight weekend daily weekly monthly monday tuesday wednesday thursday friday
    saturday sunday next whenever sometime someday second seconds minute minutes hour hours day days
    week weeks month months year moment maybe perhaps possibly probably hopefully
  `),
  no: words(`
    not never no none nothing nobody neither nor without except cannot dont don't doesn't didn't
    won't can't shouldn't mustn't
  `),
  how: words(`
    only just instead once twice together separately alone anonymous private confidential secret
    encrypted hidden redacted shortened translated blind
  `),
  stops: words(`
    wait stop hold cancel skip forget ignore ask check confirm approve verify review undo
  `),
  depends: words(`
    if when once unless until till after before but while provided assuming suppose as or
  `),
  detail: words('by in from via per under since during than using'),
  who: words('i me you we us it'),
};
const DE: Language = {
  adds: words(`
    schreib schreibe poste post trag trage füg füge leg lege erstell erstelle notier notiere setz
    setze speicher speichere pack packe ergänz ergänze mach mache
  `),
  sends: words('schick schicke sende send schreib schreibe poste post teil teile antworte mail maile'),
  infinitives: words(`
    schicken senden schreiben posten eintragen hinzufügen einfügen anlegen erstellen notieren setzen
    speichern packen ergänzen aufschreiben antworten mailen
  `),
  sendings: words('schicken senden schreiben posten antworten mailen'),
  asking: phrases('kannst du, könntest du, würdest du, können sie, könnten sie, würden sie, magst du'),
  wishing: phrases('ich möchte, ich will, ich muss, wir müssen'),
  to: words('in im ins an am ans auf aufs zu zum zur bei beim mit'),
  withDetail: 'mit',
  its: words(`
    ein eine einen einem einer der die das den dem mein meine meinen meiner meinem unser unsere
    unseren unserer unserem dein deine sein seine ihr ihre dieser diese dieses
  `),
  empty: words(`
    bitte danke mal jetzt auch und dass ein eine einen der die das den dem mein meine meinen meiner
    meinem unser unsere unseren unserer unserem als an auf rein dazu hinzu hallo hey hi ja noch
    nochmal neu neue neuen neues kurz kurze schnell mir uns gleich dankeschön
  `),
  says: phrases(`
    für mich, für uns, so bald wie möglich, eine notiz von, vielen dank, danke dir, noch ein, noch
    eine, noch einen
  `),
  things: words('aufgabe notiz eintrag karte nachricht zeile kommentar ticket task mail erinnerung punkt'),
  called: phrases('namens, genannt, mit dem titel, mit dem namen, mit dem text'),
  today: 'heute',
  first: words('also ach oh so super gut prima perfekt nun dann sorry'),
  joins: words('und &'),
  when: words(`
    morgen heute jetzt später bald demnächst irgendwann übermorgen gestern mittag nachmittag abend
    abends morgens nacht montag dienstag mittwoch donnerstag freitag samstag sonntag täglich
    wöchentlich sekunden minute minuten stunde stunden tag tagen woche wochen monat nächste nächsten
    vielleicht eventuell möglichst
  `),
  no: words('nicht nie niemals kein keine keinen nichts niemand ohne außer'),
  how: words(`
    nur bloß erst stattdessen einmal zweimal anonym heimlich leise vertraulich privat geheim
    verschlüsselt versteckt übersetzt gekürzt geschwärzt
  `),
  stops: words('warte stopp stop halt frag frage prüfe vergiss'),
  depends: words(`
    wenn falls sobald bis nach nachdem vor bevor aber sofern sondern oder als
  `),
  detail: words('im in aus per seit unter mittels von'),
  who: words('ich mir mich du dich dir wir uns es'),
};
const FR: Language = {
  adds: words(`
    ajoute ajoutez mets mettez écris écrivez crée créez note notez poste postez enregistre
    enregistrez insère insérez inscris inscrivez
  `),
  sends: words(`
    envoie envoyez écris écrivez poste postez partage partagez réponds répondez transfère transférez
  `),
  infinitives: words(`
    ajouter envoyer mettre écrire créer noter poster enregistrer insérer inscrire partager répondre
    transférer
  `),
  sendings: words('envoyer écrire poster partager répondre transférer'),
  asking: phrases(`
    peux-tu, pourrais-tu, tu peux, tu pourrais, est-ce que tu peux, est-ce que tu pourrais,
    pouvez-vous, pourriez-vous, vous pouvez
  `),
  wishing: phrases('je veux, je voudrais, je dois, il faut, on doit'),
  to: words('à au aux dans sur en avec'),
  withDetail: 'avec',
  its: words('un une le la les mon ma mes notre nos votre ce cet cette de du'),
  empty: words(`
    merci stp svp et un une le la les mon ma mes notre nos oui puis bonjour salut maintenant aussi
    vite encore nouveau nouvelle comme moi
  `),
  says: phrases(`
    pour moi, pour nous, s'il te plaît, s'il vous plaît, tout de suite, dès que possible, merci
    beaucoup, une note de
  `),
  things: words('tâche note entrée ticket carte ligne message mail commentaire rappel élément'),
  called: phrases(`
    appelé, appelée, nommé, nommée, intitulé, intitulée, avec le titre, avec le texte, disant
  `),
  today: "aujourd'hui",
  first: words('alors bon parfait super désolé désolée pardon puis ensuite'),
  joins: words('et &'),
  when: words(`
    demain aujourd'hui maintenant tard bientôt hier soir midi matin nuit lundi mardi mercredi jeudi
    vendredi samedi dimanche minutes heure heures jour jours semaine semaines mois prochain
    prochaine peut-être
  `),
  no: words('ne pas jamais rien sans aucun aucune'),
  how: words(`
    seulement plutôt discrètement anonymement anonyme confidentiel privé secret chiffré caché
    traduit
  `),
  stops: words('attends arrête demande vérifie oublie'),
  depends: words('si quand dès après avant mais sauf ou'),
  detail: words('en dans par depuis via'),
  who: words('je moi me tu toi te nous vous'),
};
const ES: Language = {
  adds: words(`
    agrega agregue añade añada pon ponga escribe escriba crea cree anota anote apunta apunte guarda
    guarde registra registre inserta inserte incluye incluya mete
  `),
  sends: words('envía envíe manda mande escribe escriba comparte comparta responde responda reenvía reenvíe'),
  infinitives: words(`
    agregar añadir enviar mandar poner escribir crear anotar apuntar guardar registrar insertar
    incluir compartir responder reenviar
  `),
  sendings: words('enviar mandar escribir compartir responder reenviar'),
  asking: phrases('puedes, podrías, me puedes, me podrías, puede, podría'),
  wishing: phrases('quiero, quisiera, necesito, tengo que, hay que'),
  to: words('a al en con'),
  withDetail: 'con',
  its: words('un una el los las la mi mis nuestro nuestra su este esta de del'),
  empty: words(`
    gracias y un una el los las la mi mis nuestro nuestra sí hola ahora también ya nuevo nueva otra
    otro como me
  `),
  says: phrases(`
    por favor, para mí, para nosotros, ahora mismo, muchas gracias, lo antes posible, una nota de
  `),
  things: words(`
    tarea nota entrada ticket tarjeta fila línea mensaje correo comentario recordatorio elemento
  `),
  called: phrases(`
    llamado, llamada, titulado, titulada, con el título, con el texto, con el nombre, que diga,
    diciendo
  `),
  today: 'hoy',
  first: words('bueno vale perfecto perdón luego entonces'),
  joins: words('y e &'),
  when: words(`
    mañana hoy ahora luego después pronto ayer mediodía tarde noche lunes martes miércoles jueves
    viernes sábado domingo minutos hora horas día días semana semanas mes próximo próxima quizá
    quizás
  `),
  no: words('no nunca jamás nada nadie sin ninguno ninguna'),
  how: words('solo sólo solamente anónimo privado secreto cifrado oculto traducido'),
  stops: words('espera pregunta confirma olvida'),
  depends: words('si cuando hasta después antes pero salvo o u'),
  detail: words('en desde por según'),
  who: words('yo me mí tú te ti nosotros nos'),
};
const IT: Language = {
  adds: words(`
    aggiungi aggiunga metti metta crea crei scrivi scriva annota annoti inserisci inserisca salva
    salvi segna segni registra registri
  `),
  sends: words('invia invii manda mandi scrivi scriva condividi condivida rispondi risponda inoltra inoltri'),
  infinitives: words(`
    aggiungere mettere creare scrivere annotare inserire salvare segnare registrare inviare mandare
    condividere rispondere inoltrare
  `),
  sendings: words('scrivere inviare mandare condividere rispondere inoltrare'),
  asking: phrases('puoi, potresti, mi puoi, mi potresti, può, potrebbe'),
  wishing: phrases('voglio, vorrei, devo, dobbiamo, bisogna'),
  to: words("a ad al alla allo ai alle in nel nella nello nei nelle nell' su sul sulla sullo sui sulle con"),
  withDetail: 'con',
  its: words('un una uno il lo la i gli le mio mia miei mie nostro nostra questo questa di del della'),
  empty: words(`
    grazie e un una uno il lo la i gli le mio mia miei mie nostro nostra sì ciao ora adesso subito
    anche nuovo nuova come mi
  `),
  says: phrases('per favore, per me, per noi, per piacere, grazie mille, appena possibile, una nota di'),
  things: words('attività compito nota voce ticket scheda riga messaggio mail commento promemoria elemento'),
  called: phrases(`
    chiamato, chiamata, intitolato, intitolata, con il titolo, con il testo, con il nome, che dice,
    dicendo
  `),
  today: 'oggi',
  first: words('allora bene perfetto scusa poi'),
  joins: words('e ed &'),
  when: words(`
    domani oggi adesso ora dopo poi presto ieri mezzogiorno pomeriggio stasera sera notte lunedì
    martedì mercoledì giovedì venerdì sabato domenica minuti ore giorno giorni settimana settimane
    mese prossimo prossima forse magari
  `),
  no: words('no non mai niente senza nessuno nessuna'),
  how: words(`
    solo soltanto solamente anonimo privato segreto cifrato nascosto tradotto
  `),
  stops: words('aspetta ferma chiedi conferma dimentica'),
  depends: words('se quando appena finché dopo prima ma tranne o'),
  detail: words('in da dal dalla nel nella'),
  who: words('io me mi tu te ti noi ci'),
};
const PT: Language = {
  adds: words(`
    adiciona adicione acrescenta acrescente coloca coloque põe ponha cria crie escreve escreva anota
    anote regista registe registra registre insere insira salva salve guarda guarde inclui inclua
  `),
  sends: words(`
    envia envie manda mande escreve escreva partilha partilhe compartilha compartilhe responde
    responda encaminha encaminhe
  `),
  infinitives: words(`
    adicionar acrescentar colocar pôr criar escrever anotar registar registrar inserir salvar
    guardar incluir enviar mandar partilhar compartilhar responder encaminhar
  `),
  sendings: words('escrever enviar mandar partilhar compartilhar responder encaminhar'),
  asking: phrases('podes, pode, poderias, poderia, você pode, você poderia, consegues, consegue, me pode'),
  wishing: phrases('quero, queria, gostaria de, preciso, preciso de, tenho que, tenho de'),
  to: words('a ao à aos às em no na nos nas para com'),
  withDetail: 'com',
  its: words('um uma o os as a meu minha meus minhas nosso nossa este esta esse essa de do da'),
  empty: words(`
    obrigado obrigada e um uma o os as a meu minha meus minhas nosso nossa sim olá oi agora também
    já novo nova outro outra como me
  `),
  says: phrases(`
    por favor, para mim, para nós, se faz favor, muito obrigado, muito obrigada, o mais rápido
    possível, uma nota de
  `),
  things: words('tarefa nota entrada ticket cartão linha mensagem mail comentário lembrete item'),
  called: phrases(`
    chamado, chamada, intitulado, intitulada, com o título, com o texto, com o nome, dizendo, que
    diz
  `),
  today: 'hoje',
  first: words('então bom perfeito desculpa depois'),
  joins: words('e &'),
  when: words(`
    amanhã hoje agora depois logo ontem noite tarde segunda-feira terça-feira quarta-feira
    quinta-feira sexta-feira sábado domingo minutos hora horas dia dias semana semanas mês próximo
    próxima talvez
  `),
  no: words('não nem nunca nada sem ninguém nenhum nenhuma'),
  how: words(`
    só somente apenas anônimo anónimo privado secreto cifrado oculto traduzido
  `),
  stops: words('espera pergunta confirma esquece'),
  depends: words('se quando assim até após antes depois mas exceto ou'),
  detail: words('em no na desde pelo pela por'),
  who: words('eu me mim tu te você nós nos'),
};
const NL: Language = {
  adds: words('voeg zet maak schrijf noteer plaats bewaar registreer post'),
  sends: words('stuur verstuur schrijf mail deel antwoord post app'),
  infinitives: words(`
    toevoegen zetten maken aanmaken schrijven opschrijven noteren plaatsen bewaren registreren
    sturen versturen mailen delen antwoorden
  `),
  sendings: words('schrijven sturen versturen mailen delen antwoorden'),
  asking: phrases('kun je, kan je, kunt u, zou je, wil je, kun jij, wilt u'),
  wishing: phrases('ik wil, ik moet, ik wil graag, ik zou graag, we moeten'),
  to: words('aan in op bij naar met'),
  withDetail: 'met',
  its: words('een de het mijn onze ons je jouw uw zijn haar hun dit dat deze die van'),
  empty: words(`
    alsjeblieft alstublieft aub graag bedankt dank je nu ook en een de het mijn onze ons ja hallo
    hoi hey nog nieuw nieuwe even snel toe op aan als meteen
  `),
  says: phrases(`
    voor mij, voor ons, zo snel mogelijk, dank je wel, heel erg bedankt, een notitie van, nog een
  `),
  things: words('taak notitie item ticket kaart regel rij bericht mail opmerking herinnering'),
  called: phrases('genaamd, met de titel, met de naam, met de tekst'),
  today: 'vandaag',
  first: words('dus nou goed prima dan sorry'),
  joins: words('en &'),
  when: words(`
    morgen vandaag nu straks later gisteren vanavond middag avond nacht maandag dinsdag woensdag
    donderdag vrijdag zaterdag zondag minuten uur dag dagen week weken maand volgende misschien
  `),
  no: words('niet nooit niets niemand geen zonder'),
  how: words(`
    alleen slechts anoniem privé vertrouwelijk geheim versleuteld verborgen vertaald
  `),
  stops: words('wacht stop vraag bevestig vergeet'),
  depends: words('als zodra totdat tot na nadat voor voordat maar tenzij of'),
  detail: words('in uit via sinds onder per'),
  who: words('ik mij me jij jou je wij we ons'),
};
export const LANGUAGES = [EN, DE, FR, ES, IT, PT, NL] as const;

/** Said in any language. */
export const EVERYWHERE = words('please pls plz thx thanks ty tysm ok okay hey hi asap merci danke bitte');
/** These act only on a thing that is named with them: "Open a ticket", and not "Open Red". */
export const WITH_THING = words('new open make mach mache maak');
/** "Add this to Tickets: Red". */
export const WHAT_FOLLOWS = words(`
  this these following dies diese folgendes folgende ceci ces ça suivant suivante esto estos siguiente
  questo questi seguente isto estes seguinte dit deze volgende
`);
/** "both Red and Blue", for two things. */
export const BOTH = words('both beide beides ambos ambas entrambi entrambe');
/** Beside the name of whoever gets it these are a part of the name. */
export const PLACES = `(?:${[
  ...['list', 'board', 'channel', 'project', 'tracker', 'liste', 'kanal', 'projekt', 'projet', 'canal'],
  ...['tableau', 'lista', 'proyecto', 'tablero', 'progetto', 'projeto', 'quadro', 'lijst', 'bord', 'kanaal'],
].join('|')})`;

/** "quietly", "anonymised", "anonymisiert", "anonimizado". The others that end so are things. */
const HOW_ENDS = /(?:ly|i[sz]ed|isiert|isée?|iz?zad[oa]|izzat[oa]|iseerd)$/u;
const NO_HOW = words(`
  jelly family july fly lily holly belly butterfly assembly supply reply italy ally bully trolley lolly
  dolly ply lovely friendly prized sized capsized
`);
export const isHow = (w: string, { how }: Language): boolean =>
  how.has(w) || (HOW_ENDS.test(w) && !NO_HOW.has(w));
