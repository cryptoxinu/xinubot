/** The kinds of place that a bot can ask for, each by its tag in OpenStreetMap. */
interface Kind {
  tag: string;
  /** For the title of the card: "Cafés near …". */
  many: string;
  emoji: string;
}
const kind = (tag: string, many: string, emoji: string): Kind => ({ tag, many, emoji });

export const KINDS = {
  cafe: kind('amenity=cafe', 'Cafés', '☕'),
  restaurant: kind('amenity=restaurant', 'Restaurants', '🍽️'),
  fast_food: kind('amenity=fast_food', 'Fast food', '🍔'),
  bar: kind('amenity=bar', 'Bars', '🍸'),
  pub: kind('amenity=pub', 'Pubs', '🍺'),
  bakery: kind('shop=bakery', 'Bakeries', '🥐'),
  supermarket: kind('shop=supermarket', 'Supermarkets', '🛒'),
  convenience: kind('shop=convenience', 'Corner shops', '🏪'),
  pharmacy: kind('amenity=pharmacy', 'Pharmacies', '💊'),
  doctor: kind('amenity=doctors', 'Doctors', '🩺'),
  dentist: kind('amenity=dentist', 'Dentists', '🦷'),
  hospital: kind('amenity=hospital', 'Hospitals', '🏥'),
  bank: kind('amenity=bank', 'Banks', '🏦'),
  atm: kind('amenity=atm', 'Cash machines', '🏧'),
  post_office: kind('amenity=post_office', 'Post offices', '📮'),
  police: kind('amenity=police', 'Police', '🚓'),
  fuel: kind('amenity=fuel', 'Petrol stations', '⛽'),
  charging_station: kind('amenity=charging_station', 'Charging stations', '🔌'),
  parking: kind('amenity=parking', 'Car parks', '🅿️'),
  toilets: kind('amenity=toilets', 'Toilets', '🚻'),
  station: kind('railway=station', 'Stations', '🚉'),
  hotel: kind('tourism=hotel', 'Hotels', '🛏️'),
  museum: kind('tourism=museum', 'Museums', '🏛️'),
  cinema: kind('amenity=cinema', 'Cinemas', '🎬'),
  library: kind('amenity=library', 'Libraries', '📚'),
  park: kind('leisure=park', 'Parks', '🌳'),
  playground: kind('leisure=playground', 'Playgrounds', '🛝'),
  gym: kind('leisure=fitness_centre', 'Gyms', '🏋️'),
  hairdresser: kind('shop=hairdresser', 'Hairdressers', '💇'),
  laundry: kind('shop=laundry', 'Laundries', '🧺'),
  hardware: kind('shop=doityourself', 'Hardware stores', '🔨'),
  bicycle: kind('shop=bicycle', 'Bicycle shops', '🚲'),
  books: kind('shop=books', 'Bookshops', '📖'),
  clothes: kind('shop=clothes', 'Clothes shops', '👕'),
  florist: kind('shop=florist', 'Florists', '💐'),
} as const satisfies Readonly<Record<string, Kind>>;
export type KindName = keyof typeof KINDS;
export const KIND_NAMES = Object.keys(KINDS) as KindName[];

/** The sign of a place that was found by its name. */
export const emojiOf = (tag: string): string =>
  Object.values(KINDS).find((k) => k.tag === tag)?.emoji ?? '📍';
