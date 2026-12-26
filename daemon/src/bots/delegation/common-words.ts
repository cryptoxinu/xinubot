export { COMMON_MORE, FILLER_MORE } from './common-words-more.ts';

// Origin: the lists here and in `common-words-more.ts` were written for this project, not taken from a published list.
const words = (text: string): string[] => text.trim().split(/\s+/);

const ENGLISH = `
  ability above accept access accident account across act action active activity actual add address adult advice after
  again against age agency agree ahead air alarm all allow almost alone along already also always amount angle animal
  another answer any anybody anyone anything apart app appear apple apply area arm around arrive art article aside asleep
  attack attention available average avoid awake away baby back bad bag balance ball band bank bar base basic bath battery
  beach bean bear beautiful become bed bedroom beer begin behind believe below bend beside best better between beyond big
  bike bill bird birth bit bite black blank block blood blow blue board boat body bone book border born both bottle bottom
  box boy brain branch bread break breakfast breath bridge bright bring broken brother brown build building burn bus
  business busy butter button buy cake call camera camp capital car card care careful carry case cash cat catch cause
  cell center central centre certain chain chair chance change channel charge cheap check cheese chest chicken child
  children choice choose church circle city claim class clean clear clock close clothes cloud club coast coat code coffee
  cold collect color colour come comfort common community company compare complete computer condition connect consider
  contact contain contract control cook cool copy corn corner correct cost count country couple course court cover cream
  create credit cross crowd cup current customer cut cycle damage dance danger dark data date daughter dead deal death
  decide deep degree delay deliver dentist depend describe design desk detail device difference different difficult dinner
  direct direction disease distance divide doctor document dog door double doubt down draft draw dream dress drink drive
  driver drop dry due during dust each ear early earth easy eat edge effect egg either electric else email emergency empty
  end energy engine enjoy enough enter entire environment equal error especially event ever every evidence exact example
  exchange exercise expect expensive experience expert explain extra eye face fact fail fair fall false family far farm
  fast fat father favorite favourite feature feel feeling field fight figure file fill film final find fine finger finish
  fire first fish fit fix flat flight floor flow flower fly focus follow food foot force foreign forget form forward free
  fresh friend front fruit fuel full fun fund function further future game garden gas gate general gentle girl give glass goal
  gold good grass great green grey ground group grow growth guard guess guest guide hair half hall hand handle hang happen
  happy hard harm hat hate head health hear heart heat heavy height help here high hill history hit hold hole holiday home
  honey hope horse hospital hot hotel hour house huge human hundred hurry hurt husband ice idea image important impossible
  improve inch include increase indeed inform information inside instead insurance interest internal international invite
  iron island issue item job join journey joy juice jump just keep key kid kind kitchen know lack lake lamp land language
  large last late laugh law layer lead leader leaf learn least leather leave left leg legal length less lesson let letter
  level library licence license lie life lift light like limit line lip list listen little live load local lock long look
  lose loss lot loud love low luck lunch machine main major make man manage manager many map mark market marriage married
  match material matter maximum maybe meal mean measure meat media medicine meet meeting member memory men mental message
  metal method middle might mile milk mind mine minimum minor minute mirror miss mistake mix model modern moment money
  mood more most mother motor mountain mouse mouth move movement movie much multiple music must name narrow nature near
  nearly neck need negative neighbour neighbor nerve network never new news next nice nobody noise none normal nose note
  nothing notice number nut object occur ocean off offer office official often oil old older only open operation opinion
  option orange order ordinary organ original other others outside over own owner pack page pain paint pair pan paper
  parent park part partner party pass past path patient pattern pause pay payment peace pen people pepper perfect perform
  perhaps period person personal phone photo picture piece pilot pipe place plain plan plane plant plastic plate play
  please plenty pocket point police policy poor popular position positive possible post potato pound power practice
  prepare present president press pressure pretty prevent price print private problem process produce product professional
  program progress project proof proper protect provide public pull purpose push put quality quarter question quick quiet
  quite race radio rain raise range rate rather reach reaction read ready real reason receive recent record red reduce
  region regular relation release remain remember remove repair repeat replace reply report require rest result return rice
  rich ride right ring rise risk river road rock role roll roof room root rough round route row rule run sad safe safety
  salt same sample sand save scale schedule school science screen sea search season seat second secret section security
  see seed seem seen sell send sense sensitive separate series serious serve service set several severe shape share sharp
  she sheet shelf ship shirt shock shoe shop short shot shoulder shout show shower side sight sign signal silver similar
  simple single sister sit site situation size skill skin sky sleep slight slow small smell smile smoke smooth snow social
  society soft software solid somebody someone something sometimes son song soon sorry sort sound source south space speak
  special speed spend spirit split sport spot spread spring square staff stage stair stand standard star start state
  statement station stay steady steel step stick still stock stomach stone stop store storm story straight strange street
  strength stress strong structure student study stuff style subject success such sudden sugar suggest suit summer sun
  supply support sure surface surprise sweet swim switch system table take talk tall target task taste tax tea teach
  teacher team tear technology teeth telephone television tell temperature tend term test text thank thick thin thing think
  third thought thousand throat through throw ticket tie tight tired title toe together tomorrow tonight tooth top total
  touch tour toward tower town toy track trade traffic train travel treat treatment tree trial trip trouble truck true
  trust truth try turn twice type under understand union unit until upper use usual valley value various vegetable very
  view village visit voice wait walk wall want war warm warn wash waste watch water wave way weak wear weather wedding
  weight welcome well west wet wheel white whole wide wife wild win wind window wine wing winter wish within without woman
  women wonder wood word work worker world worry worse worst wrong yard yellow yesterday yet young zero zone
  ask write lost launch kilo kilos kilogram gram litre liter metre tonne arrange belong chase clap complain dig
  discuss explore feed fetch float forget freeze grab greet hide imagine joke kick knock lay lean melt mend pick
  practise prefer prepare pretend promise prove realise recognise relax request rub rush score scream sew shake shine
  shoot shut sing slip solve spill spoil succeed suppose swallow swing undress wake whisper able alive bitter bold
  brave calm clever cloudy crazy curious dirty exciting famous firm foggy friendly funny glad handsome honest lucky
  pink pleasant polite proud rude salty silly slim smart sour spicy stale strict sunny tasty tiny tough ugly unusual
  windy wise north department grade government magic master midnight prize university tale trick`;
/** Things of every day: one of them alone is about nobody. What people are often allergic to is not among them. */
const THINGS_OF_A_DAY = `
  accounting actor adapter advert advertisement adviser advisor agenda airplane airport aisle album align alley
  aluminium aluminum american anchor annex anniversary ant anthem appendix applicant applicants apprentice apricot
  apron architect archive assemble atlas attachment attic aubergine audit audition aunt author avenue awning axe
  backlog backpack backup bacon bake baker bakery balcony balloon banana banknote barbecue barber barn barometer
  basement basil basket basketball bay beam beetroot beige belt bench berry bibliography bicycle bin binder binoculars
  birch birthday biscuit blanket bleach blender blossom blouse blueberry bluetooth blunt boil boiler bond bookshop
  boot borrow boulevard bouquet bowl bracelet brake brand breeze brick british broccoli brochure broker bronze broom
  browser bucket bug builders bulb bullet burger bush butcher butterfly cabbage cabin cabinet cable cactus calculate
  calendar campaign camper campsite can canal cancel candidate candle candy canoe cape caravan cardboard carnival
  carpenter carpet carriage carrot carrots castle cauliflower cave celebrate celery cellar ceramic cereal certificate
  champion chapel chapter charger chart checkout chef chemist cheque cherry chess chimney chisel chocolate choir chop
  chord christmas cinema cinnamon citizen clamp classroom clause cleaner clerk click cliff climbing clip cloakroom
  cloth clutch coach coconut coin collar colleague comb compartment compass compliance compost concert concrete
  conditions conference confirm congratulate consultant contrast cookie copper corkscrew corridor costume cosy cottage
  cotton couch council counter courgette cousin cow cozy craft crayon cricket crisps crop crossing crowded crown
  cucumber cupboard currency curry curtain cushion customs cycling daisy dam dancer deadline deckchair decline
  decorate delete delivery desert designers dessert detergent detour developers diagram dial diary dice dictionary
  diesel diploma discount dishwasher dismantle dividend dock doll dollar download drag drawer drawing drill drivers
  drought drum dryer duet dull duster dutch dyke eagle earring earthquake easter editor election electrician elephant
  elevator encore encyclopedia engineer english entrance envelope eraser essay estimate euro european exit expense
  factory fancy fence ferry festival fig finance fireman fireplace firework fishing flood flour flowerpot flowers
  flute flyer fog fold folder font football footnote forecast forest fork fountain fox fragile frame franc freezer
  french fridge fries frog frost fry furnace gallery garage garbage gardener garland garlic gauge gear german ginger
  glacier glasses globe glossary glove gloves glue goat goggles golden golf goose graduate grandchild grandfather
  grandmother grandparent granite grape grapefruit graph grater gray greenhouse grill grocer grove guarantee guitar
  gum gym hail hairbrush hairdresser ham hammer hammock hanger harbor harbour hardware headline headphone headphones
  heating hedge helicopter helmet hen herb highlight highway hike hiking hire hockey homework hook horizon hose host
  hostel hourglass hunting hut inbox index inflation ingredient install installment instalment internship interpreter
  interview invoice ironing italian itinerary jacket jam jar jeans jewel jogging journalist jumper junction jungle
  kerb kettle keyboard kite knife label laboratory laces ladder landlord lane laptop lasagne lawn leaflet lecture leek
  legend lemon lemonade lend lettuce lever librarian lid lighthouse lightning linen lion lizard locker login logistics
  logo loose lorry luggage lunchbox lyrics mandatory mango maple marble margin marina marketing mask mattress mayor
  meadow mechanic medal melody melon messy meter metro microphone microscope microwave milestone minibus minister
  minutes mist mixer monitor monkey monument mop moped moss motorcycle motorhome motorway muffin mug museum mushroom
  nail necklace nephew newsletter niece noisy noodle notebook oak oar omelette onion opener opera optional orchard
  orchestra orchid ottoman outline oval oven overdue owl package paddle painter painting pancake panel parade
  paragraph parasol parcel parents parking parliament parrot parsley password pasta paste pavement peach peak pear
  peel peg pencil pending peninsula petal petrol pharmacy photographer piano picnic pie pig pigeon pillow pin pine
  pineapple pizza plank platform player playground playlist pliers plug plum plumber podcast poet polish poll pond
  pool popcorn porch porridge port portable portuguese poster postpone pot pottery pour premiere presentation printer
  procurement professor profit proofread publish publisher pudding pump pumpkin pupil puppet purple purse puzzle
  pyjamas questionnaire queue quiz quote rabbit radiator radish raft rail railcard railway raincoat rake rare
  raspberry rat razor receipt recipe recycling referee reference refund rehearsal reminder rent reporter reschedule
  residents resize resort retail revenue revision rewrite rhythm ribbon ridge rinse risotto roadmap roadworks roast
  rooster rope rose rotate roundabout router rubber rubbish rug rugby ruler running sailing sailor salad sales sandal
  sandpaper sandwich sauce saucepan sausage saw scan scanner scarf scissors scooter screw scroll sculpture seatbelt
  secretary selfie semester seminar sentence server shallow shampoo shares shed sheep shiny shipment shore shovel
  shuffle sidewalk silent silk singer sink skating sketch ski skiing skirt skis sledge sleeve slice slide slipper
  slippers slogan smartphone snack snowboard soak soap soccer sock socket sofa soldier solo soup spade spanish spanner
  speaker spell spice spinach sponge spoon spray spreadsheet sprinkler sprint squirrel stable stack stadium staircase
  stairs stamp staple statistic statue steak steep stew stir stool stopwatch stove strategy stream string stripe
  sturdy subscription subway suitcase summarise summarize summary summit sunglasses sunrise sunset supermarket
  supervisor supper supplier surfboard survey sushi swamp sweater sweep sweets swimming swimsuit swipe swiss tablet
  tailor tap tape tart taxi teenager telescope template temple tenant tennis tent terms terrace theater theatre
  thermometer thermos thermostat thesis thread thunder tidy tiger tile till timetable tin tire toast toaster toddler
  tomato tomatoes toolbox toothbrush toothpaste towel trailer trainee trainer trainers tram tramway translate
  translator trash tray trek triangle trolley trophy trousers trumpet trunk tub tulip tune tunnel turkey turnover
  turquoise turtle twin tyre umbrella uncle underground underline unfold uniform unpack unsubscribe unwrap upload
  urgent username vacuum valve van vanilla varnish vase velvet ventilation version viaduct video vinegar vineyard
  violet violin visa visitors volcano volleyball volunteers vote voucher waffle waiter wallet wardrobe warehouse
  warranty washing waterfall watering waterproof webinar webpage website weigh wheelbarrow whisk wholesale wifi wig
  willow windscreen winner wire wolf woods wool workbench workshop worm wrap wreath wrench writer yacht yoghurt zip
  zoo zoom
  boss coworker yoga vitamin artist beef bell brush cap captain ceiling century chalk climate coal college dish dozen
  duck duty exam farmer fashion feather flag furniture gift hobby ink instrument kitten lady loaf magazine mail moon
  needle nest net newspaper palace passenger pet planet poem powder prince queen rainbow restaurant robot shell snake
  soil steam stranger strawberry swan tail tool zebra`;
/**
 * Words that say nothing about anybody by themselves, though they can stand in something sensitive: "back" and "pain" do,
 * and "sertraline" does not. In a language without a list more words count as rare, so more is asked about.
 */
export const COMMON: readonly string[] = words(ENGLISH);
/** The same of things. Banks, streets and people are called after them. */
export const COMMON_THINGS: readonly string[] = words(THINGS_OF_A_DAY);

const ENGLISH_FILLER = `
  one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen
  nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand first second third fourth fifth half
  spring summer autumn winter want need like think know get make take say wish seem
  yes no true false now ago since until till while during every each per about around approx
  day week month year hour minute time daily weekly monthly yearly annual annually once twice often sometimes always never
  today morning noon evening night weekend monday tuesday wednesday thursday friday saturday sunday
  january february march april may june july august september october november december spring summer autumn winter
  owner has have had is was takes needs uses using mr mrs ms dr
  euro euros dollar dollars pound pounds franc francs cent cents eur usd gbp chf k thousand million
  mg mcg µg g ml iu unit units tablet tablets pill pills drop drops dose`;
/** Between the words of a value: they part it, and are no part of what it says. */
export const FILLER: readonly string[] = words(ENGLISH_FILLER);

/**
 * What a number or a name is kept as, for each kind: beside one of these words it means that thing and no other. The words
 * by which memory finds a fact count as well.
 */
export const KEPT_AS: Readonly<Record<'money' | 'bank' | 'doctor' | 'address', readonly string[]>> = {
  money: words(`
    salary salaries pay paid wage wages earn earns income tax taxes afford affordable owe owes debt loan mortgage borrow
    borrowed savings save saved invest investment deposit balance worth bonus raise pension
    gehalt lohn verdienst verdienen verdient einkommen steuer steuern leisten schulden kredit hypothek darlehen sparen
    gespart ersparnisse anlegen vermögen
    sueldo salario gana ganar ingresos impuesto impuestos deuda debe préstamo hipoteca ahorros ahorrar invertir
    salaire gagne gagner revenu revenus impôt impôts dette dettes doit prêt emprunt hypothèque épargne épargner investir
    stipendio guadagna guadagnare reddito tasse debito debiti prestito mutuo risparmi risparmiare investire
    salário ganha ganhar renda imposto impostos dívida empréstimo poupança poupar investir
    salaris loon verdient verdienen inkomen belasting schuld lening hypotheek spaargeld sparen beleggen`),
  bank: words(`
    bank banks account accounts branch transfer transfers deposit iban statement
    konto filiale überweisung cuenta sucursal transferencia compte agence virement conto bonifico conta agência rekening`),
  doctor: words(`
    dr doctor doctors dentist therapist therapy clinic practice appointment appointments slot session sessions treatment
    patient prescription checkup referral
    arzt ärztin zahnarzt therapeut therapie praxis klinik termin sitzung behandlung rezept
    médico doctora dentista terapeuta terapia clínica consulta receta médecin dentiste thérapeute thérapie clinique séance
    ordonnance rendez rdv medico dottore clinica seduta ricetta médica sessão tandarts therapeut kliniek afspraak recept`),
  address: words(`
    home house address live lives street road office deliver delivery
    zuhause wohnt wohnung adresse straße büro casa dirección vive oficina maison domicile habite rue bureau indirizzo
    abita ufficio endereço mora escritório thuis adres woont straat kantoor`),
};

/** Behind a number they say that it counts something, and so is no amount of money. */
export const COUNTED: readonly string[] = words(`
  people persons men women children students visitors guests users customers members employees inhabitants residents
  followers readers voters votes rows lines columns records entries files pages words characters letters tokens bytes copies
  pieces items units parts boxes seats places tickets orders steps clicks views likes visits times metres meters feet miles
  kilometres kilometers km m2 kg tonnes tons litres liters watts volts hours days nights lumens species trees cars bikes books photos
  menschen personen einwohner besucher gäste kunden mitglieder nutzer zeilen seiten wörter zeichen dateien stück plätze
  schritte meter kilometer
  personas habitantes visitantes clientes usuarios filas líneas páginas palabras archivos piezas pasos metros kilómetros
  personnes habitants visiteurs clients lignes pages mots fichiers pièces places pas mètres kilomètres
  persone abitanti visitatori clienti utenti righe pagine parole pezzi posti passi metri chilometri
  pessoas habitantes clientes usuários linhas páginas palavras arquivos peças passos quilômetros
  mensen inwoners bezoekers klanten leden regels bladzijden woorden bestanden stuks plaatsen stappen kilometer`);

/** Beside a word for what one cannot have they say that it is about just that. */
export const WITHOUT: readonly string[] = words(`
  without free avoid avoids allergic allergy allergies intolerant intolerance safe ohne frei allergisch allergie sin alergia
  alérgico sans allergie allergique senza allergico sem alergia zonder allergisch`);
