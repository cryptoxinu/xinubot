import { UNIT } from './cues.ts';
import { isClockOrSize } from './locks.ts';
import { hasPhoneForm } from './phone.ts';
import { CHAT, REMARK, STATE, isSite } from './phrases.ts';
import { bare, hasDigit, isAddress, trim, wordSet } from './text.ts';

/*
 * What people write in a chat all day. The second of two messages has no word that says what it is, so such a one goes
 * to the bot: a request that disappears is worse than a value that the reader finds later.
 */

const WHEN = wordSet(
  'monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun weekday weekend',
  'january february march april may june july august september october november december jan feb mar apr jun jul aug sep',
  'sept oct nov dec spring summer autumn fall winter noon midnight midday morning afternoon evening night tonight tomorrow',
  'yesterday today week month year hour minute second christmas easter thanksgiving halloween minutes hours days weeks months',
  'years early late later earlier soon now then once twice always never daily weekly monthly before after',
  'montag dienstag mittwoch donnerstag freitag samstag sonnabend sonntag januar februar märz mai juni juli oktober dezember',
  'morgen abend mittag nacht gestern übermorgen woche stunde minute weihnachten ostern',
  'lunes martes miércoles miercoles jueves viernes sábado sabado domingo enero febrero marzo abril mayo junio julio agosto',
  'septiembre octubre noviembre diciembre mañana ayer noche tarde semana hora mes navidad mediodía',
  'lundi mardi mercredi jeudi vendredi samedi dimanche janvier février mars avril mai juin juillet août septembre octobre',
  'novembre décembre demain hier matin soir midi semaine heure noël',
  'lunedì martedì mercoledì giovedì venerdì sabato domenica gennaio febbraio aprile maggio giugno luglio settembre ottobre',
  'dicembre domani ieri mattina sera pomeriggio settimana natale',
);
/** What a message to an assistant is made of: what to do, and what with. */
const DOING = wordSet(
  'cancel book call buy remind add move send order find show play turn open close check tell ask set start stop delete make',
  'get take bring pick pay schedule reschedule email mail text message print read write search translate help look give go',
  'come see try use keep leave put let want need know think say talk speak wake sleep eat drink cook clean wash walk run',
  'drive fly travel visit meet invite reply answer forward archive save share post update edit change rename remove undo',
  'redo repeat continue pause resume finish end begin plan compare explain summarize summarise describe list count convert',
  'calculate google watch listen record scan snooze skip mute unmute lower raise dim brighten lock unlock',
  'lunch dinner breakfast brunch supper snack coffee tea water beer wine pizza pasta sushi burger burgers chicken fish meat',
  'salad soup sandwich milk bread butter cheese eggs egg rice fruit apples bananas tomatoes potatoes onions sugar salt food',
  'groceries grocery shopping shop store supermarket pharmacy bakery market restaurant bar cafe cinema theatre theater museum',
  'library school kindergarten nursery university college office work job home house flat apartment garden kitchen bathroom',
  'bedroom garage car bike bus train taxi cab uber plane flight airport station hotel ticket tickets passport visa luggage',
  'meeting call appointment interview date party birthday wedding holiday vacation trip concert match game games film movie',
  'music song songs playlist podcast book books news weather rain snow sun wind temperature traffic calendar reminder reminders',
  'alarm timer event events task tasks todo note notes photo photos picture pictures video videos file files document documents',
  'report invoice bill bills rent tax taxes money price prices budget salary bank refund receipt package parcel delivery mail',
  'emails email messages contacts contact number address phone laptop computer tablet printer charger battery headphones tv',
  'doctor dentist vet hospital medicine pills vaccine gym yoga football tennis swimming running dog cat kids children baby',
  'mum mom mother dad father parents wife husband partner son daughter brother sister grandma grandpa uncle aunt cousin friend',
  'friends neighbour neighbor boss colleague team client customer teacher plumber electrician cleaner babysitter',
  'one two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty hundred thousand half',
  'red blue green yellow black white grey gray pink purple orange brown big small large medium long short new old hot cold warm',
  'cheap expensive easy hard happy sad tired hungry sick ill busy ready empty wrong true false left right next last first',
  'other another same different both everything nothing something anything someone everyone nobody everybody thing things stuff',
  'chat window tab page site website link app apps version draft title subject question idea ideas problem issue joke story',
  'poem recipe recipes quote quotes summary translation english german spanish french italian portuguese dutch',
  'termin einkaufen einkaufsliste mittagessen abendessen frühstück essen kaffee milch brot arzt zahnarzt schule arbeit büro',
  'zuhause bahnhof flughafen zug wetter kinder mama papa freund freundin absagen erinnere kaufen anrufen buchen spielen',
  'comida cena desayuno café leche pan médico dentista colegio trabajo oficina casa tren vuelo tiempo niños mamá papá amigo',
  'amiga cancelar cancela compra comprar llama reservar reserva lista cita reunión',
  'déjeuner dîner lait pain médecin dentiste école travail bureau maison train vol météo enfants maman ami amie annule annuler',
  'achète acheter appelle réserve liste réunion rendez-vous',
  'pranzo colazione latte pane medico scuola lavoro ufficio treno volo bambini mamma amico amica annulla compra comprare chiama',
  'prenota riunione appuntamento spesa',
);
/** Names that people say to put something right: "I meant Anna", "no sorry, Lisbon". */
const NAMES = wordSet(
  'anna anne ann emma emily olivia sophia sofia mia lena laura lisa sarah sara maria marie julia jules kate katie katherine',
  'catherine karen susan linda nancy betty helen alice amy amelia ava isla ella grace lily lucy chloe charlotte hannah holly',
  'jane janet jennifer jenny jessica joanna josephine kim lauren leah megan michelle molly natalie nicole nina nora paula',
  'rachel rebecca rose ruth samantha sandra sonia stella tina vera victoria zoe elena carmen lucia lucía isabel isabella pilar',
  'marta eva claudia chiara giulia francesca camille claire elise louise manon petra sabine heike monika katja anja greta',
  'james john robert michael mike william will david dave richard joseph joe thomas tom charles charlie daniel dan matthew',
  'matt anthony tony mark paul steven steve andrew andy kenneth kevin brian george edward ed ronald timothy tim jason jeff',
  'jeffrey ryan jacob jake gary nicholas nick eric jonathan jon stephen larry justin scott ben benjamin sam samuel frank greg',
  'alexander alex patrick jack dennis jerry peter pete henry harry adam nathan noah oliver ollie leo liam lucas luke max oscar',
  'theo simon martin phil philip rob bob bill jim chris christian felix jonas lukas moritz paulo pedro pablo juan jose josé',
  'carlos luis jorge miguel diego marco luca matteo giovanni francesco antonio pierre jean luc antoine hugo louis hans karl',
  'klaus stefan jürgen uwe ahmed ali omar mohammed fatima aisha yuki chen wei priya raj arjun ivan olga dmitri',
  'london paris berlin rome roma madrid barcelona lisbon lisboa porto vienna wien prague budapest warsaw dublin edinburgh',
  'glasgow manchester liverpool bristol leeds oxford cambridge brighton amsterdam rotterdam brussels antwerp munich münchen',
  'hamburg cologne köln frankfurt stuttgart leipzig dresden zurich zürich geneva basel milan milano venice florence naples',
  'turin bologna sevilla seville valencia malaga bilbao lyon marseille nice bordeaux toulouse athens istanbul oslo stockholm',
  'copenhagen helsinki reykjavik moscow kyiv dubai cairo casablanca nairobi johannesburg delhi mumbai bangkok singapore tokyo',
  'kyoto osaka seoul beijing shanghai sydney melbourne auckland toronto montreal vancouver york boston chicago seattle denver',
  'austin dallas houston miami atlanta phoenix portland philadelphia washington orlando detroit mexico lima bogota santiago',
  'france germany spain italy portugal england scotland wales ireland britain uk usa america canada australia austria',
  'switzerland belgium netherlands holland denmark norway sweden finland poland greece turkey croatia hungary japan china india',
  'thailand vietnam brazil argentina chile egypt morocco kenya europe asia africa',
);
/** "No it was beautiful": what somebody finds of a thing. */
const FINDS = /(?:ful|ous|able|ible|ive|less|ish|est|ing|ed|ly|ical|ment|tion|sion)$/;

const isIn = (w: string, sets: readonly ReadonlySet<string>[]): boolean =>
  sets.some((set) => set.has(w) || set.has(w.replace(/['’]s$|s$/, '')));
/** A word of plain talk, and nobody's name: "Hello", "Monday". */
export const isTalk = (raw: string): boolean => isIn(bare(raw), [CHAT, REMARK, STATE, WHEN, DOING]);
/** A plain word that says something of itself, so that it is no value on its own. */
export function isOrdinary(raw: string): boolean {
  const w = bare(raw);
  return isIn(w, [CHAT, REMARK, STATE, WHEN, DOING, NAMES]) || FINDS.test(w) || UNIT.test(w);
}

const NAMED_SO =
  /^(?:iphone|ipad|ipod|ps|xbox|windows|galaxy|pixel|macbook|gta|fifa|covid|mp|usb|area|route|terminal|gate|room|top|formula|level|season|episode|chapter|class|grade|vitamin)-?\d/i;
/**
 * Made up by somebody: letters and digits in one word, at least six signs. "30min", "24-hour", "covid-19" and "iPhone16"
 * are none, and a word with a capital or a dash alone is a name.
 */
export function isMadeUp(raw: string): boolean {
  const s = trim(raw).replace(/[!?]+$/, '');
  return (
    s.length >= 6 &&
    hasDigit(s) &&
    /\p{L}/u.test(s) &&
    !/^\d{1,4}[-.:]?\p{L}+$/u.test(s) &&
    !/^\p{L}+-\d{1,2}$/u.test(s) &&
    !NAMED_SO.test(s) &&
    !isClockOrSize(s)
  );
}

const FILE_NAME =
  /[^/]\.(?:pdf|docx?|xlsx?|pptx?|pages|numbers|csv|tsv|txt|rtf|md|json|ya?ml|xml|html?|epub|ics|eml|jpe?g|png|gif|heic|webp|svg|tiff?|mp[34]|m4[av]|mov|wav|zip|gz|dmg|pkg|apk|exe|py|js|ts|swift|sh|log|db)$/i;
const HOST =
  /^(?:[\p{L}\d-]+\.)+(?:com|org|net|edu|gov|info|app|dev|shop|store|online|example|test|[a-z]{2})(?:[/?#:]|$)/iu;
/**
 * A link, an address, a file or its path: it says where something is. A link with a value in it, as one to sign in, is
 * found by what it holds, and never by the message before it.
 */
export function isPointer(raw: string): boolean {
  const s = trim(raw).replace(/[!?]+$/, '');
  return (
    /^(?:[a-z][a-z\d+.-]*:\/\/|www\.|~?\/[^/]+\/)/i.test(s) ||
    HOST.test(s) ||
    isAddress(s) ||
    FILE_NAME.test(s)
  );
}
/** "@kim_1990", "BA2490", "RTX4090", a number of a parcel: names of things that have figures in them. */
export const isNumbered = (raw: string): boolean =>
  /^(?:[@#][\w.]+|[A-Z]{2,4}-?\d{1,4}[A-Z]?|1Z[A-Z\d]{16}|[A-Z]{2}\d{9}[A-Z]{2})$/.test(
    trim(raw).replace(/[!?]+$/, ''),
  );

/** A year of our time, or whole hundreds. */
export const isRound = (said: string): boolean => /^(?:19|20)\d\d$|^\d{1,2}00$/.test(said);

/** Figures that are written as a date, a span or a telephone number. */
export function isOtherFigure(said: string): boolean {
  const parts = said.split('-').map(Number);
  const [a = 0, b = 0, c = 0] = parts;
  const isDay = (d: number, m: number): boolean => d >= 1 && d <= 31 && m >= 1 && m <= 12;
  return (
    hasPhoneForm(said) ||
    (parts.length === 2 && a < 100 && b < 100) ||
    (parts.length === 3 && a >= 1900 && isDay(c, b)) ||
    (parts.length === 3 && (isDay(a, b) || isDay(b, a)) && (c >= 1900 || (c >= 20 && c <= 40)))
  );
}

/** "7:30", "50%", "24-hour", "check-in": a thing of every day, though it is no plain word. */
export const isPlainThing = (raw: string): boolean => {
  const s = trim(raw).replace(/[!?]+$/, '');
  return (
    isClockOrSize(s) ||
    !/\p{L}/u.test(s) ||
    NAMED_SO.test(s) ||
    isSite(bare(s)) ||
    /^\d{1,4}[-.:]?\p{L}+$/u.test(s) ||
    s.split('-').some((part) => part !== '' && isOrdinary(part))
  );
};
