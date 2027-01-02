/** The codes of large airports, by the name that people use for the city. A code that is not here is no airport. */
const CITIES =
  `amsterdam AMS|athens ATH|atlanta ATL|austin AUS|bangkok BKK|barcelona BCN|beijing PEK|belgrade BEG|berlin BER|
bogota BOG|boston BOS|brussels BRU|bucharest OTP|budapest BUD|buenos aires EZE|cairo CAI|calgary YYC|cancun CUN|
cape town CPT|casablanca CMN|charlotte CLT|chicago ORD|cologne CGN|copenhagen CPH|dallas DFW|delhi DEL|denver DEN|
detroit DTW|doha DOH|dubai DXB|dublin DUB|dusseldorf DUS|düsseldorf DUS|edinburgh EDI|faro FAO|frankfurt FRA|geneva GVA|
hamburg HAM|hanoi HAN|havana HAV|helsinki HEL|hong kong HKG|honolulu HNL|houston IAH|istanbul IST|jakarta CGK|
johannesburg JNB|kuala lumpur KUL|las vegas LAS|lima LIM|lisbon LIS|london LHR|los angeles LAX|lyon LYS|madrid MAD|
malaga AGP|manchester MAN|manila MNL|marseille MRS|melbourne MEL|mexico city MEX|miami MIA|milan MXP|minneapolis MSP|
montreal YUL|mumbai BOM|munich MUC|nairobi NBO|naples NAP|nashville BNA|new orleans MSY|new york JFK|nice NCE|orlando MCO|
osaka KIX|oslo OSL|palma PMI|paris CDG|philadelphia PHL|phoenix PHX|portland PDX|porto OPO|prague PRG|reykjavik KEF|
rio de janeiro GIG|rome FCO|salt lake city SLC|san diego SAN|san francisco SFO|santiago SCL|sao paulo GRU|seattle SEA|
seoul ICN|seville SVQ|shanghai PVG|singapore SIN|stockholm ARN|stuttgart STR|sydney SYD|taipei TPE|tel aviv TLV|
tokyo HND|toronto YYZ|valencia VLC|vancouver YVR|venice VCE|vienna VIE|warsaw WAW|washington IAD|zurich ZRH|zürich ZRH`
    .split('|')
    .map((x) => /^\s*(.+) ([A-Z]{3})\s*$/u.exec(x))
    .flatMap((m) => (m === null ? [] : [[m[1] ?? '', m[2] ?? ''] as const]));
const MORE =
  'BWI DCA EWR FLL GLA GTW HNL HOU IBZ LCY LGA LGW LIN LTN MDW NRT OAK ORY RSW SJC STN TPA BGY CIA BHX BRS TFS LPA RAK HAJ LEJ NUE BSL SZG KRK GDN VNO RIG TLL SOF SKG HER RHO DBV SPU ZAG LJU KTW';
const CODES = new Set([...CITIES.map(([, code]) => code), ...MORE.split(' ')]);

/** The airport that some words name: by its code in capitals, or by its city. */
export function airportIn(words: string): string | null {
  const code = [...words.matchAll(/(?<![\p{L}\p{N}])([A-Z]{3})(?![\p{L}\p{N}])/gu)].find(([, c]) =>
    CODES.has(c ?? ''),
  )?.[1];
  if (code !== undefined) return code;
  const low = words.toLowerCase();
  return CITIES.find(([city]) => new RegExp(`(?<!\\p{L})${city}(?!\\p{L})`, 'u').test(low))?.[1] ?? null;
}
