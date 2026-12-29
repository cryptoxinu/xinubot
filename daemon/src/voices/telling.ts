/*
 * Which words of a text are telling: those that say something of somebody's life, whoever reads them. One of them that a sample
 * has and the request does not is taken for the sample's (rule 31, SEC-145). A name, a figure and an address are found by their
 * form, in `from-samples.ts`; what is here has no form of its own. A word that is on a list for nothing costs the owner one
 * look at a card.
 */

type Subject =
  'health' | 'family' | 'love' | 'loss' | 'law' | 'money' | 'work' | 'belief' | 'home' | 'place' | 'day';

/** `*`: the beginning of a word, so that "pregnant" and "pregnancy" are one. Without it the word, or more than one of it. */
const LISTS: Readonly<Record<string, Readonly<Record<Subject, string>>>> = {
  en: {
    health: `cancer* tumor* tumour* chemo* radiotherap* leukemi* leukaemi* diabet* dement* alzheim* parkinson* stroke epilep*
      asthma* covid* flu infect* virus* disease* illness* ill sick* unwell symptom* diagnos* prognos* biops* surger* surgeon*
      surgical* operation hospital* clinic* doctor physician* gp nurse nursing therap* psychi* psycholog* counsel* depress*
      anxiety* panic* burnout insomni* autis* adhd bipolar* suicid* addict* alcohol* drunk* rehab* sober* drug medic*
      prescri* pill dose vaccin* allerg* injur* fractur* wound* bleed* pain* migrain* fever* pregnan* miscarr* abort* ivf
      fertil* infertil* contracep* menopaus* birth hiv aids disab* wheelchair* deaf* sclerosis* lupus arthrit* heart cardiac*
      kidney liver lung blood* cholesterol* obes* dialys* transplant* ambulance* emergency*`,
    family: `mother* father* mum mom mam mama papa dad daddy mummy mommy parent* sister* brother* sibling* twin* son daughter*
      child children* childhood kid baby babies toddler* newborn* grand* gran granny grann* uncle* aunt* cousin* nephew* niece*
      stepson stepmother stepfather stepdaughter stepbrother stepsister in-law godmother* godfather* family families`,
    love: `wife* wives husband* spous* fianc* partner boyfriend* girlfriend* divorc* separat* custody affair cheat* marri* marry*
      wedding* engaged engagement dating romant* sex* gay lesbian* bisexual* queer transgender* breakup* pregnan*`,
    loss: `die dies died dying dead death* deceas* funeral* burial* buried cremat* grave grief* griev* mourn* condolenc* widow*
      orphan* inherit* testament* obituar*`,
    law: `lawyer* attorney* solicitor* barrister* court* lawsuit* sue sued suing judge* trial verdict* guilty convict* crim*
      prison* jail* bail arrest* police* offence* offense* fraud* theft* thief stole* steal* assault* abus* harass* violen*
      rape* probation* parole* immigra* visa asylum* deport* undocument* settlement* nda confidential* secret*`,
    money: `money* cash* debt* loan* mortgag* overdraft* bankrupt* insolv* owe owed owing afford* broke poor* rich* wealth*
      salar* wage payroll* payslip* bonus* pension* benefit rent rents rented landlord* evict* invest* share stock dividend*
      equity valuation* funding* runway* budget* price* pricing discount* fee invoic* refund* tax* irs audit* account iban
      savings credit* bet betting gambl* lottery* donat* offer offered profit* loss losses revenue* turnover*`,
    work: `fired firing hiring resign* quit quitting layoff* laid redundan* sack sacked dismiss* terminat* promot* demot*
      unemploy* jobless* interview* recruit* warning disciplin* complain* grievanc* strike union merger* acqui* takeover* leak
      leaked patent*`,
    belief: `church* mosque* synagogue* temple pray* god religio* christian* catholic* protestant* muslim* islam* jew jewish*
      hindu* buddhis* atheis* faith* politic* vote voted voting elect* republican* democrat* conservative* labour liberal*
      socialis*`,
    home: 'password* passcode* pin alarm* burgl* key address* passport* holiday* vacation* abroad away moving moved',
    place:
      'embassy station airport hotel shelter school university office apartment flat street avenue village town city',
    day: `monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september
      october november december christmas easter eid ramadan passover hanukkah diwali thanksgiving birthday* anniversar*`,
  },
  de: {
    health: `krebs* tumor* chemo* krank* erkrank* arzt* ärzt* klinik* operation* operier* op schwanger* fehlgeburt* depress*
      therap* psychi* psycholog* schmerz* tablett* medikament* diagnos* verletz* fieber* grippe* diabet* demen* sucht* süchtig*
      alkohol* herz* blut* behinder* notaufnahme* geburt*`,
    family: `mutter* mama mutti vater* papa vati eltern* schwester* bruder* brüder* geschwister* sohn* söhne* tochter* töchter*
      kind kinder* baby* oma opa großmutter* großvater* großeltern* enkel* onkel* tante* neffe* nichte* cousin* familie*
      schwieger*`,
    love: `ehefrau* ehemann* frau mann scheid* getrennt* trennung* heirat* verheiratet* hochzeit* verlob* freundin* partnerin*
      affäre* schwul* lesbisch*`,
    loss: `tot tod* tode* gestorben* verstorben* starb* sterben* beerdig* trauer* witwe* erbe erben erbschaft* testament*`,
    law: `anwalt* anwält* gericht* klage* verklag* polizei* verhaft* gefängnis* betrug* straf* diebstahl* gewalt* geheim*
      vertraulich* asyl* visum*`,
    money: `geld* schulden* kredit* hypothek* pleite* insolv* gehalt* gehält* lohn* miete* steuer* rechnung* preis* rabatt* rente*
      konto* investi* umsatz* gewinn* verlust*`,
    work: `gekündigt* kündig* entlass* gefeuert* bewerb* bewirb* arbeitslos* beförder* abmahn* streik* übernahme*`,
    belief: 'kirche* moschee* synagoge* gebet* gott* relig* christ* musli* jüdisch* wähl* partei* politi*',
    home: 'passwort* pin schlüssel* alarm* adresse* urlaub* verreist* umzug* umziehen*',
    place: 'botschaft bahnhof flughafen hotel schule universität büro wohnung straße dorf stadt',
    day: `montag* dienstag* mittwoch* donnerstag* freitag* samstag* sonntag* januar februar märz april mai juni juli august
      september oktober november dezember weihnacht* ostern geburtstag* jahrestag*`,
  },
  es: {
    health: `cáncer* tumor* quimio* enferm* médic* hospital* clínic* operación* operar* cirug* embaraz* aborto* depres* terap*
      psicól* psiqui* dolor* pastill* medic* diagnós* diagnos* fiebre* gripe* diabet* demenc* adicc* alcohol* corazón* sangre*
      discapac* urgencias parto`,
    family: `madre* mamá padre* papá hermana* hermano* hijo* hija* hijas niño* niña* bebé* abuel* tío tía tíos tías primo prima
      primos primas sobrin* famili* sueg* nuera yerno`,
    love: `espos* marido* mujer novio* novia* divorci* separad* separación* boda* casad* casar* amante* gay lesbiana*`,
    loss: `muert* murió* morir* falleci* funeral* entierro* viud* herenci* luto testament*`,
    law: `abogad* juez* jueces juicio* tribunal* denunci* policía* cárcel* deten* fraude* robo* secreto* confidencial* asilo*
      visado*`,
    money: `dinero* deud* préstam* hipotec* sueldo* salari* alquiler* impuest* factur* precio* pensión* pensiones descuento* cuenta*
      invert* inversi* quiebra* ingresos pérdid* ganancia*`,
    work: 'despid* renunci* paro desemple* ascens* entrevista* huelga* fusión* adquisici*',
    belief:
      'iglesia* mezquita* sinagoga* dios* rezar* reza religi* católic* musulm* judí* voto* votar* partido* polític*',
    home: 'contraseña* pin llave* alarma* dirección* vacaciones mudanza*',
    place: 'embajada estación aeropuerto hotel escuela universidad oficina apartamento calle pueblo ciudad',
    day: `lunes martes miércoles jueves viernes sábado* domingo* enero febrero marzo abril mayo junio julio agosto septiembre
      octubre noviembre diciembre navidad* cumpleaños aniversario*`,
  },
};
const formOf = (word: string): string => (word.endsWith('*') ? word.slice(0, -1) : `${word}(?:s|es)?$`);
const SUBJECTS = new Map(
  Object.entries(LISTS).map(([language, lists]) => [
    language,
    (Object.entries(lists) as [Subject, string][]).map(([subject, list]) => ({
      subject,
      form: new RegExp(`^(?:${list.trim().split(/\s+/).map(formOf).join('|')})`, 'u'),
    })),
  ]),
);
/** Of these any word of the list says as much as the one of the sample: "mum" for "mother", "tumour" for "cancer". */
const SAID_BY_ANY: ReadonlySet<Subject> = new Set(['health', 'family', 'love', 'loss']);

/**
 * What these words tell of, in small letters. Two texts that have one of these in common tell of the same thing. Null: nobody
 * has written the lists for this language, so nobody can say here which of its words are telling.
 */
export function toldIn(words: readonly string[], language: string): Set<string> | null {
  const forms = SUBJECTS.get(language);
  if (forms === undefined) return null;
  return new Set(
    words.flatMap((w) =>
      forms.flatMap(({ subject, form }) =>
        form.test(w) ? [SAID_BY_ANY.has(subject) ? subject : `${subject}:${w.replace(/s$/, '')}`] : [],
      ),
    ),
  );
}
