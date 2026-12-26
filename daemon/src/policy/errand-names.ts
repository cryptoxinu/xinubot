import { PUTS_OUT } from '../browser/said-of-sites.ts';
import { at, list, plainWords } from '../browser/write-words.ts';
import { addressIn } from './named-sites.ts';

/** How the owner calls a site by its name and not by its address: "look at Google Flights as well" (R-540). */

/**
 * After them the name of a place to look may stand. "In", "from" and "with" alone are none: what follows them is most
 * often a town (U-4).
 */
const CUES = list(`
  on, at, use, using, check, try, search, compare, open, look at, look on, look in, look up on, log in to, log into, sign in to, sign into, have a look at
  auf, bei, nutze, nimm, benutze, verwende, prufe, probiere, offne, durchsuche, vergleiche, schau bei, schau auf, schau dir, such bei, suche bei, suche auf, geh auf, gehe zu, melde dich bei
  sur, chez, utilise, essaie, regarde, verifie, ouvre, compare, cherche sur, va sur, connecte toi a
  usa, utiliza, prueba, mira, revisa, abre, compara, busca en, mira en, entra en, inicia sesion en
`);
/** The same as an order alone, for "we go to" is said of a town. */
const GO_TO = list(`go to, go through, ve a, va a, visit, see`);
/** Right before them an order begins, as it does at the beginning of a sentence. */
const BEFORE_ORDER = new Set('please then now just bitte dann jetzt svp puis ensuite luego ahora'.split(' '));
/** What follows them says where, when or for whom, and it ends a list of places to look. */
const WHERE = new Set(
  `in from with via through to for near within into around between by of about
  nach von fur mit uber durch im ins aus ab bis zwischen
  dans avec vers pour par depuis de entre
  en con por para desde hasta hacia`
    .split(/\s+/)
    .filter((w) => w !== ''),
);
/** What puts a site out, said with its name: "skip Kayak" (U-5). What it means is read in `said-of-sites.ts`. */
const REFUSALS = [
  ...PUTS_OUT.flatMap(list),
  ...list(`
    without, except, except for, but not, not, instead of, rather than, anything but, apart from, leave, never
    ohne, ausser, statt, anstatt, nicht, nie, lass, sans, sauf, au lieu de, pas, laisse
    sin, excepto, salvo, menos, en vez de, en lugar de, deja
  `),
];
/** They stand between a refusal and the name. */
const BRIDGES = new Set(
  'from of off on out about for using the site website von vom der die das bei auf aus zu de du des le la les sur el en a al'.split(
    ' ',
  ),
);
/** With them a refusal is taken back: "don't skip Lisbon" names nothing. */
const NEGATIONS = new Set('dont not never no nicht nie niemals ne n nunca jamas'.split(' '));
/** Large towns, countries and islands. A site that is called like one of them has to be named by its address. */
const PLACES = new Set(
  `amsterdam athens athen atenas bangkok barcelona barcelone basel beijing berlin bern bogota boston bruges brussels brussel bruxelles budapest cairo cancun capetown chicago cologne koln copenhagen dallas denver doha dubai dublin dubrovnik edinburgh florence florenz firenze frankfurt geneva genf geneve ginebra glasgow hamburg havana helsinki hongkong honolulu houston istanbul jakarta jerusalem kyoto lausanne lima lisbon lissabon lisbonne lisboa london londres losangeles lucerne luzern lyon madrid malaga manchester manila marrakech marseille melbourne mexico miami milan milano mailand montreal moscow mumbai munich munchen naples napoli neapel newyork nice nizza orlando osaka oslo paris perth philadelphia phoenix porto prague prag praha quebec reykjavik rio rome rom roma sanfrancisco santiago seattle seoul sevilla seville shanghai singapore singapur stockholm sydney taipei telaviv tokyo tokio toronto turin valencia vancouver venice venedig venezia venise vienna wien vienne warsaw warschau washington zurich zermatt
  argentina australia australien austria osterreich autriche belgium belgien belgique brazil brasil brasilien bulgaria canada kanada chile china colombia croatia kroatien croatie cuba cyprus denmark danemark egypt agypten england estonia finland france frankreich francia georgia germany deutschland allemagne alemania greece griechenland grece grecia hungary iceland island india indien indonesia ireland irland israel italy italien italie italia jamaica japan jordan kenya korea malaysia maldives malta mauritius morocco marokko maroc nepal netherlands niederlande newzealand norway norwegen norvege panama peru philippines poland polen pologne portugal romania russia scotland schottland serbia slovenia spain spanien espagne espana srilanka sweden schweden suede switzerland schweiz suisse suiza svizzera taiwan thailand turkey turkei turquie ukraine vietnam wales
  aruba bahamas bali barbados bermuda capri corfu corsica korsika crete kreta fiji hawaii ibiza madeira mallorca majorca maui menorca mykonos phuket rhodes rhodos santorini sardinia sardinien sicily sizilien tenerife teneriffa zanzibar california florida texas tuscany toskana provence`
    .split(/\s+/)
    .filter((w) => w !== ''),
);
/** Between two names of one list. */
const JOINS = new Set([
  'and',
  'or',
  'also',
  'plus',
  'und',
  'oder',
  'auch',
  'et',
  'ou',
  'aussi',
  'y',
  'e',
  'o',
  'tambien',
  'the',
  'die',
  'der',
  'das',
  'la',
  'le',
  'el',
]);
/** Words that name nothing of their own: a site that is called like one of them has to be named by its address. */
export const EVERYDAY = new Set(
  `flight flights fly flying airline airlines airfare airfares fare fares hotel hotels motel hostel hostels room rooms stay stays trip trips travel travels traveler travelers traveller travellers journey vacation vacations holiday holidays
  car cars rental rentals rent hire bus buses train trains rail taxi ferry ferries cruise cruises ticket tickets seat seats bag bags baggage luggage airport airports station city cities town country beach center centre downtown near nearby
  award awards point points mile miles reward rewards loyalty bonus status member members membership cash card cards credit
  price prices pricing cost costs deal deals offer offers discount discounts coupon coupons code codes sale sales cheap cheaper cheapest best better good top low lowest budget free money value rate rates total
  search searches find finder compare comparison check look looks see show view list lists result results option options site sites website websites web page pages online internet app apps maps map news weather mail email
  book booking bookings reservation reservations reserve order orders buy shop shopping store stores market markets product products item items brand brands review reviews rating ratings
  day days night nights week weeks weekend weekends month months year years today tomorrow tonight morning evening noon midnight date dates time times early late later soon now next last this that these those
  monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec
  one two three four five six seven eight nine ten first second third single double people person persons adult adults child children kid kids infant infants family couple group passenger passengers guest guests
  a an the and or of for to from in on at by with without between under over about around per via as is are be it its my our your their his her me us you we they i all any some each every both either more most less least only just also not no yes please thanks
  direct nonstop stop stops stopover layover round return oneway way class economy premium business first coach window aisle non refundable flexible quiet central large small big new old used second hand
  company corporate work home house apartment apartments flat office school doctor bank insurance phone number address name account accounts login log sign password points
  restaurant restaurants food dinner lunch breakfast table tables cafe bar movie movies film films music concert concerts event events show shows sport sports game games book books
  size sizes color colour colors colours black white red blue green yellow grey gray pink brown men women mens womens shoes shoe shirt shirts dress jacket jackets laptop laptops tv camera cameras headphones tent tents bike bikes furniture sofa chair desk
  flug fluge fliegen hotelzimmer zimmer reise reisen urlaub ferien mietwagen auto autos bahn zug zuge bahnhof flughafen stadt strand zentrum nahe punkte meilen pramie pramien preis preise preisvergleich kosten angebot angebote rabatt gutschein gunstig gunstige gunstigste billig billige billigste beste besten suche suchen finde finden vergleiche vergleichen vergleich seite seiten ergebnisse
  tag tage nacht nachte woche wochen wochenende monat monate jahr heute morgen abend montag dienstag mittwoch donnerstag freitag samstag sonntag januar februar marz mai juni juli oktober dezember ein eine einen einem zwei drei vier funf sechs erwachsene erwachsener kind kinder personen person gaste
  der die das den dem und oder von nach fur mit ohne ab bis im am um bei auf in zu zum zur uber unter mein meine meinen unser unsere ich wir du sie es ist sind nur auch bitte direktflug hin ruckflug einfach firma arbeit haus wohnung buro arzt telefon adresse konto
  vol vols hotel chambre chambres voyage voyages vacances location voiture voitures train trains gare aeroport ville plage centre pres points prix cout offre offres reduction pas cher moins meilleur meilleurs meilleure recherche chercher comparer comparaison resultat resultats
  jour jours nuit nuits semaine semaines mois annee aujourd hui demain matin soir lundi mardi mercredi jeudi vendredi samedi dimanche janvier fevrier mars avril juin juillet aout septembre octobre novembre decembre un une deux trois quatre cinq adulte adultes enfant enfants personnes
  le la les de du des et ou a au aux en sur pour par avec sans mon ma mes notre nos je nous vous il elle aller retour direct simple entreprise travail maison appartement bureau medecin adresse compte
  vuelo vuelos hotel habitacion habitaciones viaje viajes vacaciones alquiler coche coches carro tren trenes estacion aeropuerto ciudad playa centro cerca puntos millas precio precios coste oferta ofertas descuento barato baratos mejor mejores buscar busqueda comparar comparacion resultado resultados
  dia dias noche noches semana semanas mes ano hoy manana tarde lunes martes miercoles jueves viernes sabado domingo enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre uno una dos tres cuatro cinco adulto adultos nino ninos personas
  el la los las de del y o a al en por para con sin mi mis nuestro nuestra yo nosotros ida vuelta directo empresa trabajo casa piso oficina medico direccion cuenta`
    .split(/\s+/)
    .filter((w) => w !== ''),
);

/** Endings under which a well-known name is most often its owner's. Any other needs the address. */
const ENDINGS = new Set(
  'com org net gov edu ch de at fr es it nl be ie ca pt se no dk fi pl us eu'.split(' '),
);
const SECOND = new Set(
  'co.uk org.uk ac.uk com.au net.au org.au co.nz com.br com.mx co.jp co.in com.sg com.tr co.za'.split(' '),
);

/** Under these names everybody has pages of their own, so the name of the house says nothing of a page there. */
const SHARED = new Set(
  'blogspot wordpress weebly wixsite wix substack tumblr myshopify github gitlab medium notion netlify vercel herokuapp googleusercontent googleapis appspot amazonaws cloudfront azurewebsites webflow squarespace typepad livejournal'.split(
    ' ',
  ),
);
const OF_EVERYBODY = /^(?:sites|docs|drive|forms|script|groups|storage|translate)\.google\./;

/** The name of a site as people say it, and the shortest host that is it: `kayak` and `kayak.com`. */
export function mainOf(origin: string): { label: string; host: string } | null {
  const u = URL.parse(origin);
  if (u?.protocol !== 'https:' || u.port !== '') return null;
  const parts = u.hostname.split('.');
  const n = SECOND.has(parts.slice(-2).join('.')) ? 3 : ENDINGS.has(parts.at(-1) ?? '') ? 2 : 0;
  const label = parts.at(-n) ?? '';
  if (n === 0 || parts.length < n || !/^[a-z0-9-]{3,}$/.test(label)) return null;
  if (SHARED.has(label) || OF_EVERYBODY.test(u.hostname)) return null;
  return { label: label.replaceAll('-', ''), host: parts.slice(-n).join('.') };
}

const plainOf = (word: string): string => (plainWords(word) ?? []).join('');

const endsWith = (phrases: readonly (readonly string[])[], words: readonly string[], end: number): boolean =>
  phrases.some((p) => end >= p.length && at(p, words, end - p.length));
/** Whether a refusal stands right before a word, with at most two small words between them. */
function isRefused(plain: readonly string[], i: number): boolean {
  for (let end = i; end > 0 && i - end <= 2; end--) {
    const found = REFUSALS.filter((p) => endsWith([p], plain, end));
    if (found.length > 0)
      return found.every((p) => ![1, 2].some((k) => NEGATIONS.has(plain[end - p.length - k] ?? '')));
    if (!BRIDGES.has(plain[end - 1] ?? '')) return false;
  }
  return false;
}

/**
 * The text with the address of a site in the place of its name, wherever the owner calls it so as a place to look, or
 * says that nobody goes there. A name made of everyday words alone is none: "compare hotels" names no hotels.com. Nor is
 * the name of a town: "find a hotel in Lisbon" names no lisbon.com.
 */
export function withAddress(text: string, origin: string): string {
  const site = mainOf(origin);
  if (site === null) return text;
  // White space stays, so that what comes back differs only in the names.
  const parts = text.split(/(\s+)/);
  const words = parts.filter((_, i) => i % 2 === 0);
  const plain = words.map(plainOf);
  const out = words.map((w) => houseOf(w, site.host));
  let isPlace = false;
  const last = PLACES.has(site.label) ? 0 : words.length;
  for (let i = 0; i < last; i++) {
    const before = words[i - 1] ?? '';
    if (/[.!?:]$/.test(before)) isPlace = false;
    const cue = endsWith(CUES, plain, i) || isOrdered(words, plain, i) || isRefused(plain, i);
    if (!cue && WHERE.has(plain[i - 1] ?? '')) isPlace = false;
    // The next name of the same list: after a comma, or after "and".
    const isNext = isPlace && (/[,;/&]$/.test(before) || JOINS.has(plain[i - 1] ?? ''));
    if (cue) isPlace = true;
    if (!cue && !isNext) continue;
    const size = [1, 2, 3].find((k) => {
      const name = plain.slice(i, i + k);
      // Two words with a sign between them are two names.
      const isOne = words.slice(i, i + k - 1).every((w) => /[\p{L}\p{N}]$/u.test(w));
      return isOne && name.join('') === site.label && !name.every((w) => EVERYDAY.has(w));
    });
    if (size === undefined) {
      // "Compare hotels, Zermatt": what is compared is no site, so what follows is none either.
      if (EVERYDAY.has(plain[i] ?? '') && !JOINS.has(plain[i] ?? '')) isPlace = false;
      continue;
    }
    const end = /[.,;!?:)]*$/.exec(words[i + size - 1] ?? '')?.[0] ?? '';
    out.fill('', i + 1, i + size)[i] = `https://${site.host}${end}`;
  }
  return parts.map((p, i) => (i % 2 === 0 ? (out[i / 2] ?? '') : p)).join('');
}
/** "Go to Kayak", at the beginning of an order. */
function isOrdered(words: readonly string[], plain: readonly string[], i: number): boolean {
  return GO_TO.some((p) => {
    const from = i - p.length;
    if (from < 0 || !at(p, plain, from)) return false;
    return from === 0 || /[.!?:,;]$/.test(words[from - 1] ?? '') || BEFORE_ORDER.has(plain[from - 1] ?? '');
  });
}
/** An address of the same house, with `www.` or without, as that of the house alone. */
function houseOf(word: string, host: string): string {
  const [, open = '', plain = '', end = ''] = /^(["'(]*)(.*?)([)"',;.!?:]*)$/.exec(word) ?? [];
  const at = URL.parse(addressIn(plain) ?? '')?.hostname;
  return at === host || at === `www.${host}` ? `${open}https://${host}${end}` : word;
}
