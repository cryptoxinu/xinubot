import { zonesOf } from '../lookups/places/zones.ts';
import type { When } from './segments.ts';
import { folded, momentOf } from './values.ts';

// Which clock a place has, as far as its name says it. A model that reads a mail names the zone, and here code looks whether
// that place can have it: a flight that lands in Lisbon on the clock of Tokyo is nine hours off, and nobody would see why.

/**
 * Large towns with their names in the languages of the owner's mails, and the codes of their airports. The first name is the
 * one for all of them. A blank within a name is `_`.
 */
const TOWNS = `
Europe/Lisbon: lisbon lissabon lisboa lisbonne lisbona LIS, porto oporto OPO, faro FAO
Atlantic/Madeira: funchal FNC|Atlantic/Azores: ponta_delgada PDL|Atlantic/Canary: tenerife teneriffa TFS TFN, las_palmas LPA, lanzarote ACE
Europe/Madrid: madrid MAD, barcelona barcelone barcellona BCN, seville sevilla séville siviglia SVQ, malaga málaga AGP, valencia valence VLC, bilbao BIO, palma mallorca majorca PMI, ibiza IBZ, alicante ALC, santiago_de_compostela SCQ
Europe/Paris: paris parigi parijs parís CDG ORY, lyon lione LYS, nice nizza niza NCE, marseille marseilles marsella marsiglia MRS, toulouse TLS, bordeaux burdeos BOD, strasbourg straßburg SXB, lille LIL, nantes NTE
Europe/London: london londres londra londen LHR LGW STN LTN LCY, edinburgh édimbourg edimburgo EDI, manchester MAN, birmingham BHX, glasgow GLA, bristol BRS, heathrow, gatwick, stansted, luton
Europe/Dublin: dublin dublino dublín DUB, cork ORK, shannon SNN
Europe/Amsterdam: amsterdam ámsterdam AMS, rotterdam RTM, eindhoven EIN, schiphol, the_hague den_haag la_haye la_haya
Europe/Brussels: brussels brüssel bruxelles bruselas brussel bruxelas BRU CRL, antwerp antwerpen anvers amberes ANR
Europe/Luxembourg: luxembourg luxemburg LUX
Europe/Berlin: berlin berlín berlino berlim BER, munich münchen muenchen múnich monaco_di_baviera munique MUC, frankfurt francfort francoforte FRA HHN, hamburg hambourg hamburgo amburgo HAM, cologne köln koeln colonia CGN, dusseldorf düsseldorf duesseldorf DUS, stuttgart STR, hannover hanover HAJ, leipzig LEJ, dresden DRS, nuremberg nürnberg NUE, bremen BRE
Europe/Vienna: vienna wien vienne viena wenen VIE, salzburg SZG, innsbruck INN, graz GRZ
Europe/Zurich: zurich zürich zúrich zurigo zurique ZRH, geneva genf genève geneve ginebra ginevra genebra GVA, basel bâle basilea BSL, bern berne berna BRN, lugano LUG
Europe/Rome: rome rom roma FCO CIA, milan mailand milano milán milão milaan MXP LIN BGY, venice venedig venezia venise venecia veneza VCE, naples neapel napoli nápoles NAP, florence florenz firenze florencia florença FLR, turin torino turín TRN, bologna BLQ, pisa PSA, palermo PMO, catania CTA, bari BRI, verona VRN, genoa genua genova génova gênes GOA
Europe/Copenhagen: copenhagen kopenhagen københavn copenhague copenaghen CPH|Europe/Stockholm: stockholm estocolmo stoccolma ARN BMA, gothenburg göteborg GOT
Europe/Oslo: oslo OSL, bergen BGO|Europe/Helsinki: helsinki HEL|Atlantic/Reykjavik: reykjavik reykjavík KEF
Europe/Warsaw: warsaw warschau warszawa varsovie varsovia varsavia WAW, krakow krakau kraków cracow cracovie cracovia KRK, gdansk danzig gdańsk GDN
Europe/Prague: prague prag praha praga praag PRG|Europe/Budapest: budapest BUD|Europe/Bratislava: bratislava BTS
Europe/Bucharest: bucharest bukarest bucurești bucarest OTP|Europe/Sofia: sofia SOF|Europe/Belgrade: belgrade belgrad beograd BEG
Europe/Zagreb: zagreb ZAG, dubrovnik DBV, split SPU|Europe/Ljubljana: ljubljana LJU
Europe/Athens: athens athen athènes atenas atene athene ATH, thessaloniki SKG, heraklion HER, rhodes rhodos RHO
Europe/Istanbul: istanbul estambul IST SAW, ankara ESB, antalya AYT, izmir ADB|Europe/Kyiv: kyiv kiev kiew KBP
Europe/Vilnius: vilnius VNO|Europe/Riga: riga RIX|Europe/Tallinn: tallinn TLL|Europe/Malta: valletta MLA|Asia/Nicosia: larnaca LCA, paphos PFO
Europe/Moscow: moscow moskau moscou moscú mosca SVO DME VKO, saint_petersburg LED
Africa/Casablanca: casablanca CMN, marrakesh marrakesch marrakech RAK|Africa/Cairo: cairo kairo le_caire el_cairo CAI|Africa/Tunis: tunis TUN
Africa/Johannesburg: johannesburg JNB, cape_town kapstadt le_cap ciudad_del_cabo CPT|Africa/Nairobi: nairobi NBO|Africa/Lagos: lagos LOS|Africa/Accra: accra ACC
Asia/Dubai: dubai dubaï DXB DWC, abu_dhabi AUH|Asia/Qatar: doha DOH|Asia/Riyadh: riyadh RUH, jeddah JED|Asia/Jerusalem: tel_aviv TLV, jerusalem|Asia/Beirut: beirut BEY|Asia/Amman: amman AMM
Asia/Kolkata: delhi new_delhi DEL, mumbai bombay BOM, bangalore bengaluru BLR, chennai MAA, hyderabad HYD, kolkata CCU
Asia/Bangkok: bangkok BKK DMK, phuket HKT|Asia/Singapore: singapore singapur singapour singapura SIN|Asia/Kuala_Lumpur: kuala_lumpur KUL
Asia/Jakarta: jakarta CGK|Asia/Makassar: bali denpasar DPS|Asia/Manila: manila MNL|Asia/Ho_Chi_Minh: ho_chi_minh_city saigon SGN, hanoi HAN
Asia/Hong_Kong: hong_kong hongkong HKG|Asia/Shanghai: shanghai PVG SHA, beijing peking pékin pekín pechino pequim PEK PKX, shenzhen SZX, guangzhou CAN|Asia/Taipei: taipei TPE
Asia/Tokyo: tokyo tokio tóquio HND NRT, osaka KIX ITM, kyoto kioto, sapporo CTS, fukuoka FUK|Asia/Seoul: seoul séoul seúl ICN GMP, busan PUS
Australia/Sydney: sydney SYD, canberra CBR|Australia/Melbourne: melbourne MEL|Australia/Brisbane: brisbane BNE, cairns CNS|Australia/Perth: perth PER|Australia/Adelaide: adelaide ADL
Pacific/Auckland: auckland AKL, wellington WLG, christchurch CHC, queenstown ZQN
America/New_York: new_york new_york_city nueva_york nova_york nova_iorque JFK LGA EWR, newark, boston BOS, washington IAD DCA BWI, philadelphia PHL, atlanta ATL, miami MIA FLL, orlando MCO, tampa TPA, charlotte CLT, pittsburgh PIT, raleigh RDU, cleveland CLE
America/Detroit: detroit DTW|America/Chicago: chicago ORD MDW, dallas DFW DAL, houston IAH HOU, austin AUS, san_antonio SAT, new_orleans nouvelle_orléans nueva_orleans MSY, minneapolis MSP, nashville BNA, saint_louis st._louis STL, kansas_city MCI, memphis MEM, milwaukee MKE
America/Denver: denver DEN, salt_lake_city SLC, albuquerque ABQ|America/Phoenix: phoenix PHX, tucson TUS
America/Los_Angeles: los_angeles LAX, san_francisco SFO, san_jose SJC, oakland OAK, san_diego SAN, seattle SEA, portland PDX, las_vegas LAS, sacramento SMF
Pacific/Honolulu: honolulu HNL, maui OGG|America/Anchorage: anchorage ANC
America/Toronto: toronto YYZ YTZ, montreal montréal YUL, ottawa YOW, quebec québec YQB|America/Vancouver: vancouver YVR|America/Edmonton: calgary YYC, edmonton YEG|America/Winnipeg: winnipeg YWG|America/Halifax: halifax YHZ
America/Mexico_City: mexico_city ciudad_de_méxico mexiko-stadt MEX, guadalajara GDL, monterrey MTY|America/Cancun: cancun cancún CUN
America/Costa_Rica: san_josé SJO|America/Panama: panama_city PTY|America/Havana: havana havanna la_habana la_havane HAV|America/Puerto_Rico: san_juan SJU
America/Bogota: bogota bogotá BOG, medellin medellín MDE, cartagena CTG|America/Lima: lima LIM|America/Guayaquil: quito UIO, guayaquil GYE
America/Santiago: santiago SCL|America/Argentina/Buenos_Aires: buenos_aires EZE AEP|America/Montevideo: montevideo MVD
America/Sao_Paulo: sao_paulo são_paulo GRU CGH, rio_de_janeiro GIG SDU, brasilia brasília BSB`;

/** A town of the clocks that is more often another place: `New Jersey`, the airport Midway, Norfolk in Virginia. */
const NO_TOWN = new Set([
  'jersey',
  'midway',
  'wake',
  'easter',
  'casey',
  'davis',
  'center',
  'norfolk',
  'troll',
]);
/** Beyond this a name is none of a town. */
const MOST_WORDS = 4;

interface Named {
  /** By folded name. More than one: two towns of this name. */
  zones: ReadonlyMap<string, readonly string[]>;
  codes: ReadonlyMap<string, string>;
  /** The one name of a town, by each of its names and codes. Null: two towns have this name. */
  towns: ReadonlyMap<string, string | null>;
}
const CODE = /^[A-Z]{3}$/;
let named: Named | null = null;
function allNamed(): Named {
  if (named !== null) return named;
  const zones = new Map<string, readonly string[]>();
  const codes = new Map<string, string>();
  const towns = new Map<string, string | null>();
  const add = (name: string, zone: string): void => {
    zones.set(name, [...new Set([...(zones.get(name) ?? []), zone])]);
  };
  for (const entry of TOWNS.trim().split(/[|\n]/)) {
    const at = entry.indexOf(': ');
    const zone = entry.slice(0, at);
    for (const town of entry.slice(at + 2).split(', ')) {
      const words = town.split(' ');
      const own = wordsOf((words[0] ?? '').replaceAll('_', ' '));
      for (const word of words) {
        const isCode = CODE.test(word);
        const name = isCode ? word : wordsOf(word.replaceAll('_', ' '));
        towns.set(name, towns.has(name) && towns.get(name) !== own ? null : own);
        if (isCode) codes.set(word, zone);
        else add(name, zone);
      }
    }
  }
  for (const zone of Intl.supportedValuesOf('timeZone')) {
    const name = wordsOf((zone.split('/').at(-1) ?? '').replaceAll('_', ' '));
    if (NO_TOWN.has(name)) continue;
    add(name, zone);
    if (!towns.has(name)) towns.set(name, name);
  }
  named = { zones, codes, towns };
  return named;
}
const wordsOf = (text: string): string =>
  folded(text)
    .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

/** The first name of a town in the list, by any of its names in small letters. Null: nobody here knows it, or two have it. */
export const townOfName = (name: string): string | null => allNamed().towns.get(wordsOf(name)) ?? null;
/** The same by the code of its airport. */
export const townOfCode = (code: string): string | null =>
  CODE.test(code) ? (allNamed().towns.get(code) ?? null) : null;

let countries: ReadonlyMap<string, string> | null = null;
/** The code of a country by its name, as the languages of the owner's mails write it. */
export function countryOf(name: string): string | null {
  if (countries === null) {
    const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
    const names = ['en', 'de', 'es', 'fr', 'it', 'pt', 'nl'].map(
      (l) => new Intl.DisplayNames([l], { type: 'region', fallback: 'none' }),
    );
    const all = letters.flatMap((a) =>
      letters.flatMap((b) =>
        names.flatMap((n): [string, string][] => {
          const own = n.of(`${a}${b}`);
          return own === undefined ? [] : [[folded(own), `${a}${b}`]];
        }),
      ),
    );
    countries = new Map([...all, ['uk', 'GB'], ['usa', 'US'], ['us', 'US']]);
  }
  return countries.get(name) ?? null;
}

/** Every zone that a name in these words can mean: `near` by a town, an airport or a state, `all` by a country too. */
function zonesIn(text: string): { near: string[]; all: string[] } {
  const { zones, codes } = allNamed();
  const found = new Set<string>();
  for (const [, code = ''] of text.matchAll(/(?<![\p{L}\p{N}])([A-Z]{3})(?![\p{L}\p{N}])/gu)) {
    const zone = codes.get(code);
    if (zone !== undefined) found.add(zone);
  }
  const states = [...text.matchAll(/,\s*([A-Z]{2})(?![\p{L}\p{N}])/gu)].flatMap(([, s = '']) =>
    zonesOf('US', `US-${s}`).length < zonesOf('US').length ? zonesOf('US', `US-${s}`) : [],
  );
  for (const zone of states) found.add(zone);
  const lands = new Set<string>();
  const words = wordsOf(text).split(' ');
  for (let from = 0; from < words.length; from += 1)
    for (let most = 1; most <= MOST_WORDS && from + most <= words.length; most += 1) {
      const name = words.slice(from, from + most).join(' ');
      for (const zone of zones.get(name) ?? []) found.add(zone);
      const country = countryOf(name);
      // The country says little where the state is named, and nothing about a word such as "us".
      if (country !== null && name !== 'us' && (country !== 'US' || states.length === 0))
        for (const zone of zonesOf(country)) lands.add(zone);
    }
  return { near: [...found], all: [...new Set([...found, ...lands])] };
}

/**
 * Whether the place can have this clock: `yes`, or the time on the clock that it has (`no`; null when it can have several), or
 * nobody here knows the place.
 */
export function clockAt(
  place: string | null,
  w: When,
): { is: 'yes' | 'unknown' } | { is: 'no'; own: When | null } {
  const { near, all } = place === null ? { near: [], all: [] } : zonesIn(place);
  if (all.length === 0) return { is: 'unknown' };
  if (isOneOf(w, all)) return { is: 'yes' };
  const [zone, ...more] = near.length > 0 ? near : all;
  return { is: 'no', own: zone === undefined || more.length > 0 ? null : { ...w, timeZone: zone } };
}
/** Whether anything in this text speaks for the clock. */
export const speaksFor = (text: string, w: When): boolean => isOneOf(w, zonesIn(text).all);
/** Two zones with one hour at that moment are one clock. */
function isOneOf(w: When, zones: readonly string[]): boolean {
  if (zones.includes(w.timeZone)) return true;
  const at = momentOf(w);
  return zones.some((zone) => momentOf({ ...w, timeZone: zone }) === at);
}
