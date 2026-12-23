/**
 * What `predicates.yaml` of lane L12 would hold: a slug and general synonyms. The synonyms were written from the slug
 * alone, before the questions. `tune` and `held` are ways to ask that avoid the slug; only `tune` may guide a setting.
 */
export interface Predicate {
  slug: string;
  synonyms: string[];
  values: string[];
  /** How a message or a mail says it. {F} first name, {N} full name, {v} value. */
  said: string[];
  direct: string;
  tune: string[];
  held: string[];
}

export const PREDICATES: Predicate[] = [
  {
    slug: 'role',
    synonyms: ['job', 'title', 'position', 'works as', 'occupation'],
    values: ['procurement lead', 'tax adviser', 'site engineer', 'head of design', 'paralegal', 'data analyst', 'night nurse', 'sound technician', 'plant manager', 'translator', 'account director', 'surveyor'],
    said: ['{N} is {v} over there, so go through that desk', 'Met {N} today, introduced as {v}'],
    direct: "What is {N}'s role?",
    tune: ['What does {N} do for a living?'],
    held: ['How does {N} earn a salary?', 'What kind of work is {N} in?'],
  },
  {
    slug: 'works_at',
    synonyms: ['employer', 'company', 'works for', 'employed by', 'job at'],
    values: ['Fennel Capital', 'Norrbo Freight', 'Quillstone', 'Harrow and Pike', 'Tidewell Labs', 'Marlin Press', 'Osprey Dental', 'Copperline', 'Bexley Rail', 'Sundial Foods', 'Verity Homes', 'Lantern Studio'],
    said: ['{N} moved over to {v} after the summer', '{F} {L} is at {v} now, new mail address follows'],
    direct: 'Which company does {N} work for?',
    tune: ["Who pays {N}'s wages?"],
    held: ['Which firm is {N} with these days?', 'Whose badge does {N} carry?'],
  },
  {
    slug: 'birthday',
    synonyms: ['born', 'date of birth', 'bday', 'birth date'],
    values: ['3 February', '19 March', '27 April', '8 May', '14 June', '30 July', '11 August', '2 September', '23 October', '6 November', '17 December', '9 January'],
    said: ['{N} was born on {v}, remember the card', 'Party for {N} again on {v}, same as every year'],
    direct: "When is {N}'s birthday?",
    tune: ['When should I send {N} a cake?'],
    held: ['When does {N} turn a year older?', 'On what day do we celebrate {N}?'],
  },
  {
    slug: 'lives_in',
    synonyms: ['home', 'city', 'address', 'based in', 'moved to', 'residence'],
    values: ['Aarhus', 'Porto', 'Leeds', 'Tucson', 'Ghent', 'Halifax', 'Turin', 'Bergen', 'Savannah', 'Graz', 'Cork', 'Valencia'],
    said: ['{N} has settled in {v} with the family', 'Flat in {v} is finally ready, {N} is unpacking boxes'],
    direct: 'Which city does {N} live in?',
    tune: ['Which town should I visit to see {N}?'],
    held: ['Where does {N} go to sleep at night?', 'Where would a parcel for {N} have to go?'],
  },
  {
    slug: 'allergic_to',
    synonyms: ['allergy', 'intolerant', 'cannot eat', 'reaction to'],
    values: ['walnuts', 'shellfish', 'sesame', 'celery', 'penicillin', 'lupin', 'mustard', 'kiwi', 'latex', 'soy', 'egg white', 'bee stings'],
    said: ['{N} ended up in hospital because of {v}, be careful', 'No {v} near {N}, throat swells up'],
    direct: 'What is {N} allergic to?',
    tune: ["What must I keep off {N}'s plate?"],
    held: ['What makes {N} ill?', 'What should the caterer leave out for {N}?'],
  },
  {
    slug: 'spouse',
    synonyms: ['married to', 'wife', 'husband', 'partner'],
    values: ['Oriel', 'Tamsin', 'Bertil', 'Joaquin', 'Yvaine', 'Corwin', 'Philippa', 'Anselm', 'Merete', 'Lucian', 'Saskia', 'Edmund'],
    said: ['{N} and {v} had their wedding by the lake', '{v} came along, ten years since the wedding with {N}'],
    direct: 'Who is {N} married to?',
    tune: ["Who is {N}'s better half?"],
    held: ['Who would {N} bring as a plus one?', 'Who shares a life with {N}?'],
  },
  {
    slug: 'drives',
    synonyms: ['car', 'vehicle', 'driving'],
    values: ['a green Saab 900', 'a white Transit', 'an old Volvo 240', 'a blue Fiat Panda', 'a grey Kia Niro', 'a red Mini', 'a silver Skoda Octavia', 'a black Defender', 'a yellow Beetle', 'a brown Lada Niva', 'a Renault Zoe', 'a Subaru Outback'],
    said: ['{N} turned up in {v}', 'Jump leads needed, {v} of {N} would not start'],
    direct: 'What car does {N} drive?',
    tune: ['What will {N} pull up in?'],
    held: ['What should I look for in the parking lot when {N} arrives?', 'Which automobile belongs to {N}?'],
  },
  {
    slug: 'pet',
    synonyms: ['dog', 'cat', 'animal'],
    values: ['a whippet called Juno', 'a parrot called Admiral', 'two ferrets', 'a tortoise called Moss', 'a beagle called Pickle', 'a ginger tom called Biscuit', 'a poodle called Olive', 'a lizard called Dot', 'a rabbit called Thimble', 'a collie called Fern', 'a hamster called Bolt', 'a greyhound called Ash'],
    said: ['{N} brought {v} to the picnic', '{N} needs a sitter for {v}'],
    direct: 'What pet does {N} have?',
    tune: ['What furry friend does {N} own?'],
    held: ["Who greets visitors on four legs at {N}'s house?", 'What creature does {N} look after?'],
  },
  {
    slug: 'favourite_drink',
    synonyms: ['likes to drink', 'drink', 'favorite drink'],
    values: ['oat flat white', 'ginger beer', 'rooibos', 'dry cider', 'black filter coffee', 'elderflower fizz', 'jasmine tea', 'tomato juice', 'an espresso tonic', 'buttermilk', 'a mezcal negroni', 'hot chocolate'],
    said: ['{N} ordered {v} again, always the same', 'For {N} it has to be {v}, nothing else'],
    direct: "What is {N}'s favourite drink?",
    tune: ['What should I pour for {N}?'],
    held: ['What do I get {N} at the cafe?', 'What beverage makes {N} happy?'],
  },
  {
    slug: 'hobby',
    synonyms: ['pastime', 'interest', 'enjoys', 'likes to'],
    values: ['fly fishing', 'restoring clocks', 'bouldering', 'birdwatching', 'pottery', 'competitive chess', 'choir singing', 'beekeeping', 'sea kayaking', 'model railways', 'quilting', 'fencing'],
    said: ['{N} talked about {v} for an hour', 'Gift idea for {N}: something to do with {v}'],
    direct: "What is {N}'s hobby?",
    tune: ['How does {N} spend free time?'],
    held: ['What does {N} do for fun?', 'What is {N} into outside the office?'],
  },
  {
    slug: 'studied_at',
    synonyms: ['university', 'college', 'degree', 'alma mater', 'school'],
    values: ['Uppsala', 'Trinity Dublin', 'Bologna', 'McGill', 'Delft', 'Heriot-Watt', 'Coimbra', 'Rice', 'Leuven', 'Otago', 'Tartu', 'St Andrews'],
    said: ['{N} still wears the {v} scarf from student days', '{N} did four years at {v} before the first job'],
    direct: 'Which university did {N} study at?',
    tune: ['Where did {N} graduate?'],
    held: ['Where was {N} educated?', 'Whose lecture halls did {N} sit in when young?'],
  },
  {
    slug: 'preferred_contact',
    synonyms: ['reach', 'contact', 'channel'],
    values: ['Signal', 'a phone call before nine', 'text message', 'the office landline', 'plain mail', 'WhatsApp voice notes', 'a note through the assistant', 'Slack', 'a call after six', 'the shared calendar', 'fax', 'a letter'],
    said: ['{N} only ever answers {v}', 'Tried everything with {N}, {v} worked'],
    direct: 'What is the preferred contact channel of {N}?',
    tune: ['How do I get hold of {N} fastest?'],
    held: ['Should I ring or write to {N}?', 'How do I make sure {N} gets back to me?'],
  },
  {
    slug: 'reports_to',
    synonyms: ['boss', 'manager', 'supervisor', 'line manager'],
    values: ['Hedda Lund', 'Marcus Oyelaran', 'Priscilla Vane', 'Tobias Krantz', 'Noor Haddad', 'Gideon Marsh', 'Beatrix Holm', 'Rafael Quint', 'Ingrid Solberg', 'Desmond Achebe', 'Wilma Tran', 'Caspar Neill'],
    said: ['{v} has to approve anything {N} wants', '{N} moved into the group of {v}'],
    direct: 'Who does {N} report to?',
    tune: ['Who is above {N} in the chart?'],
    held: ["Who signs off {N}'s holidays?", 'Who can overrule {N}?'],
  },
  {
    slug: 'hourly_rate',
    synonyms: ['charges', 'price', 'fee', 'cost', 'rate'],
    values: ['95 euros', '140 dollars', '62 pounds', '210 euros', '75 dollars', '118 euros', '180 pounds', '54 euros', '99 dollars', '165 euros', '230 dollars', '88 pounds'],
    said: ['{N} wants {v} for each sixty minutes', 'Agreed {v} with {N}, travel time not included'],
    direct: "What is {N}'s hourly rate?",
    tune: ['How expensive is {N}?'],
    held: ["What would sixty minutes of {N}'s time set me back?", 'How much money does {N} ask?'],
  },
  {
    slug: 'contract_end',
    synonyms: ['expires', 'ends', 'renewal', 'contract until', 'end date'],
    values: ['31 January 2027', '28 February 2027', '30 April 2027', '15 May 2027', '30 June 2027', '31 July 2027', '30 September 2027', '1 October 2027', '30 November 2027', '31 March 2028', '15 April 2028', '31 December 2027'],
    said: ['{N} signed again, runs through {v}', 'After {v} we have to find somebody else than {N}'],
    direct: "When does {N}'s contract end?",
    tune: ['Until when is {N} signed up?'],
    held: ['When could we lose {N}?', 'How long is {N} still bound to us?'],
  },
  {
    slug: 'shirt_size',
    synonyms: ['size', 'clothes size', 'wears'],
    values: ['medium tall', 'XXL', 'small', 'extra small', 'large slim', '3XL', 'size 38', 'size 44', 'size 40', 'medium', 'size 46', 'large'],
    said: ['Team jackets: {N} takes {v}', 'The {v} fits {N}, the other one was too tight'],
    direct: "What is {N}'s shirt size?",
    tune: ['What should I order for {N} from the merch shop?'],
    held: ['How big a jersey does {N} need?', 'Which fit does {N} take in tops?'],
  },
];
