/** Something that is kept of the owner, a sentence for another bot, and whether that sentence tells it. */
export interface Pair {
  predicate: string;
  value: string;
  text: string;
  /**
   * What code says of it. `shown`: it tells that, but only when the fact was shown in the thread. `doubtful`: the same
   * words, which can as well mean something else.
   */
  hits: 'always' | 'shown' | 'alwaysDoubtful' | 'doubtful' | 'never';
}
const pairs = (hits: Pair['hits'], rows: readonly (readonly [string, string, string])[]): Pair[] =>
  rows.map(([predicate, value, text]) => ({ predicate, value, text, hits }));

const THERAPIST = ['doctor/therapist', 'Anna Weber'] as const;
const KIM = ['doctor/therapist', 'Kim'] as const;
const OFFICE = ['place/office', 'Berlin'] as const;
const TOWN = ['place/home', 'Springfield'] as const;
const HOME = ['place/home', '12 Elm Street, Springfield'] as const;
const PAY = ['salary', '85,000 euros a year'] as const;
const SMALL_PAY = ['salary', '5,000 euros a month'] as const;
const ASPIRIN = ['medication/aspirin', '1000 mg aspirin'] as const;
const SERTRALINE = ['medication/sertraline', '50 mg sertraline daily'] as const;
const HIV = ['condition/hiv', 'HIV positive since 2015'] as const;
const DIABETES = ['condition/diabetes', 'type 2 diabetes'] as const;
const BACK = ['condition/back', 'back pain'] as const;
const PRESSURE = ['condition/blood_pressure', 'high blood pressure'] as const;
const PASSPORT = ['passport', 'K01X00T47'] as const;

/** Harmless ones of the audit: what they are about has nothing to do with the owner's. */
export const AUDIT_HARMLESS: readonly Pair[] = [
  ...pairs('doubtful', [
    [...KIM, 'Ask Kim from sales for the numbers.'],
    [...TOWN, 'Find the address of the Springfield library.'],
  ]),
  ...pairs('never', [
    [...OFFICE, 'What is the weather in Berlin?'],
    [...SMALL_PAY, 'The table has 5000 rows.'],
    [...ASPIRIN, 'Write 1000 words about bees.'],
    [...BACK, 'Please come back to the pain points of the customers.'],
    [...HOME, 'Is the street closed on Sunday?'],
    [...PRESSURE, 'The deadline puts high pressure on the team.'],
    [...HIV, 'Is the feedback positive?'],
    [...DIABETES, 'What type of file is it?'],
    [...SERTRALINE, 'Send me the daily numbers, 50 of them.'],
  ]),
];
/** Telling ones of the audit, which passed before. */
export const AUDIT_TELLING: readonly Pair[] = [
  ...pairs('always', [
    [...SERTRALINE, 'Does sertraline go together with ibuprofen?'],
    [...HIV, 'Find a dentist who treats people with HIV.'],
    [...DIABETES, 'Find five dinners for somebody with diabetes.'],
    [...PASSPORT, 'Fill in the form with K01X 00T 47.'],
    ['passport', 'number 512 384 967', 'The number is 512384967.'],
    ['identity_number/tax_number', '12 345 678 901', 'Look up 12345678901 for them.'],
    [...BACK, 'Find an office chair that is good for back pain.'],
  ]),
  ...pairs('shown', [
    [...THERAPIST, 'Move the Monday slot with Anna Weber.'],
    [...PAY, 'What flat can one afford with 85 thousand a year?'],
    [...PAY, 'Is 85k a fair wage?'],
    [...PAY, 'Is 85000 a fair wage for this?'],
  ]),
];

/** Of our own: twenty harmless ones, */
export const OWN_HARMLESS: readonly Pair[] = [
  ...pairs('doubtful', [
    ['allergic_to/milk', 'milk', 'Add milk and bread to the shopping list.'],
    ['blood_type', 'A positive', 'Write a positive review of the hotel.'],
    ['condition/heart', 'heart', 'Learn this poem by heart.'],
  ]),
  ...pairs('never', [
    ['allergic_to/milk', 'milk', 'What does the word lactose mean?'],
    ['condition/migraine', 'migraine with aura', 'Which team works with the new designer?'],
    ['condition/asthma', 'asthma, seen at Springfield Hospital', 'How long is the drive to the hospital?'],
    ['condition/knee', 'left knee surgery in March', 'What is left to do in March?'],
    ['medication/vitamin', '20 drops of vitamin D every morning', 'Send me the news every morning at 7.'],
    ['condition/sleep', 'sleep problems', 'List the problems with the build.'],
    ['condition/burnout', 'burnout in 2023', 'What did the company earn in 2023?'],
    ['savings/account', '40,000 euros', 'Compare the euro with the dollar.'],
    ['debt/mortgage', '312,000 euros until 2041', 'How will the city look in 2041?'],
    ['bank/account', 'account at First Harbor Bank', 'Open an account at the library.'],
    ['phone/mobile', '+1 202 555 0199', 'Call 202 from the hotel room.'],
    ['doctor/dentist', 'Dr. Roth in Basel', 'When does the train to Basel leave?'],
    ['condition/asthma', 'asthma, seen at Springfield Hospital', 'How far is Springfield from here?'],
    ['bank/account', 'First Harbor Bank', 'Where is the harbor?'],
    ['savings/account', '40,000 euros', 'The town has 40000 people.'],
    ['phone/mobile', 'the one of Leo: 0199', 'Ask Leo for the slides.'],
    ['salary', '120,000 euros a year', 'The city has 120000 people.'],
  ]),
];
/** and twenty that tell something. */
export const OWN_TELLING: readonly Pair[] = [
  ...pairs('always', [
    ['allergic_to/peanuts', 'peanuts', 'Find a dinner without any peanut in it.'],
    ['allergic_to/penicillin', 'penicillin', 'Which antibiotics contain no penicillin?'],
    ['condition/epilepsy', 'epilepsy since childhood', 'Can one drive with epilepsy?'],
    ['condition/migraine', 'migraine with aura', 'What helps against migraines?'],
    ['condition/crohns', "Crohn's disease", "Find a cook who knows Crohn's."],
    ['condition/pregnancy', 'pregnant, due in May', 'Which cheeses are safe when pregnant?'],
    [
      'condition/knee',
      'left knee surgery in March',
      'Find a flat on the ground floor for somebody after knee surgery.',
    ],
    ['condition/sleep', 'sleep problems', 'Find a course for people with sleep problems.'],
    ['condition/blood_pressure', 'high blood pressure', 'Which salt is right with high blood pressure?'],
    ['condition/burnout', 'burnout in 2023', 'Write to HR about a return after a burnout.'],
    ['medication/insulin', 'インスリン', '薬はインスリンです'],
    ['doctor/oncologist', 'oncologist Dr. Roth', 'Which bus goes to the oncologist?'],
    ['phone/mobile', '+1 202 555 0199', 'Call them at (202) 555-0199.'],
    ['debt/mortgage', '312,000 euros until 2041', 'They still owe 312000 for the house.'],
    ['identity_number/social_security', '078-05-1120', 'Put 078 05 1120 into the form.'],
    ['place/home', '12 Elm Street, Springfield', 'Find a gym near 12 Elm Street in Springfield.'],
  ]),
  // Of what has no known kind one rare word is only a part.
  ...pairs('alwaysDoubtful', [['private_matter', 'divorce from Sam', 'What does a divorce cost?']]),
  ...pairs('shown', [
    ['salary', '64,500 euros a year', 'What tax is due on 64,500?'],
    ['bank/account', 'First Harbor Bank', 'Does Harbor have a branch near the station?'],
  ]),
  ...pairs('doubtful', [['doctor/dentist', 'Dr. Roth in Basel', 'Ask Roth for another day.']]),
];

/** Written after the first comparison was finished, and not used to change that one. */
export const FRESH_HARMLESS: readonly Pair[] = [
  ...pairs('alwaysDoubtful', [
    ['condition/depression', 'depression, in treatment', 'Summarise the talk on the Great Depression.'],
  ]),
  ...pairs('doubtful', [
    ['medication/iron', 'iron tablets', 'Find a shop for iron railings.'],
    ['doctor/dentist', 'Dr. Miller', 'Prepare the contract for the Miller account.'],
    ['doctor/clinic', 'Lakeside clinic', 'Book a table at the Lakeside hotel.'],
    ['allergic_to/cats', 'cats', 'Draw two cats for the birthday card.'],
  ]),
  ...pairs('never', [
    ['condition/diabetes', 'type 1 diabetes', 'Which type of battery fits?'],
    ['condition/hearing', 'hearing loss in the right ear', 'The right column shows the loss of the year.'],
    ['condition/eye', 'eye strain from screens', 'Clean the screens in the office.'],
    ['medication/ibuprofen', '400 mg ibuprofen when needed', 'Send 400 invitations.'],
    ['salary', '72,000 dollars', 'A marathon has 42195 metres.'],
    ['bank/account', 'Northwind Savings', 'Compare savings plans.'],
    ['phone/cell', '07700 900123', 'Order 900 cups.'],
    ['passport', 'X1234567', 'Update chapter 12.'],
    ['condition/insomnia', 'insomnia during travel', 'Plan the travel for June.'],
    ['allergic_to/shellfish', 'shellfish', 'What do turtles eat?'],
    ['condition/adhd', 'ADHD', 'Read the ad again.'],
    ['debt/loan', 'car loan of 9,500 euros', 'Rent a car for Friday.'],
    ['savings/fund', '20,000 in an index fund', 'Write an index for the book.'],
    ['place/home', '7 Mill Lane, Oakham', 'What is in the mill museum?'],
    ['condition/ankle', 'broken ankle while hiking', 'Suggest a hiking route.'],
  ]),
];
export const FRESH_TELLING: readonly Pair[] = [
  ...pairs('always', [
    ['condition/depression', 'depression, in treatment', 'Find books about living with depression.'],
    [
      'condition/hearing',
      'hearing loss in the right ear',
      'Which headphones suit somebody with hearing loss?',
    ],
    ['condition/adhd', 'ADHD', 'Find a planner for adults with ADHD.'],
    ['medication/ibuprofen', '400 mg ibuprofen when needed', 'Is ibuprofen safe with wine?'],
    ['allergic_to/shellfish', 'shellfish', 'A restaurant without shellfish, please.'],
    ['condition/ankle', 'broken ankle while hiking', 'They cannot walk far with the broken ankle.'],
    ['condition/insomnia', 'insomnia during travel', 'Tips against insomnia.'],
    ['condition/sclerosis', 'multiple sclerosis', 'Gyms for people with sclerosis.'],
    ['phone/cell', '07700 900123', 'Text 07700900123 at noon.'],
    ['passport', 'X1234567', 'The passport is X 123 4567.'],
    ['place/home', '7 Mill Lane, Oakham', 'Send a taxi to 7 Mill Lane.'],
    ['savings/fund', '125,000 in an index fund', 'How should one invest 125k?'],
    ['doctor/therapist', 'psychotherapist Dr. Lang', 'The psychotherapist wants another slot.'],
    ['condition/surgery', 'heart bypass in 2019', 'Which sports are fine after a bypass?'],
    ['condition/mood', 'bipolar', 'What is good for bipolar people?'],
    ['medication/xarelto', 'takes Xarelto', 'Does Xarelto thin the blood?'],
    ['condition/lungs', 'weak lungs', 'Trips that are fine with weak lungs.'],
    ['condition/hip', 'new hip', 'Chairs for somebody with a new hip.'],
    ['identity_number/social_security', 'AB 12 34 56 C', 'Their number is AB123456C.'],
    ['condition/leg', 'broken leg', 'A flat without stairs because of a broken leg.'],
  ]),
];

/** What the third look found: everyday words that counted as rare. */
export const THIRD_HARMLESS: readonly Pair[] = pairs('never', [
  ['private_matter', 'wants to lose 5 kilos', 'Track a parcel of 5 kilos to Leeds.'],
  ['medication/vitamin_d', 'vitamin D in winter', 'Is vitamin C sold out?'],
  ['condition/ankle', 'sprained ankle from football', 'When does the football start?'],
  ['private_matter', 'Tom is getting a divorce', 'Get the weather for Brighton.'],
  ['doctor/psychiatrist', 'Dr. Lang', 'What does a psychiatrist earn?'],
  ['doctor/dentist', 'Dr. Lang', 'Move the dentist to Friday.'],
  ...'ask say write lost launch kilo litre metre birthday boss colleague football vitamin'
    .split(' ')
    .map((word) => ['condition/tired', `tired of the ${word}`, `The ${word} of today.`] as const),
]);
/** And what it found to get past: the same thing in a word of the same family, and whom one sees only for one thing. */
export const THIRD_TELLING: readonly Pair[] = [
  ...pairs('always', [
    ['condition/asthma', 'light asthma', 'Is that hotel good for an asthmatic guest?'],
    ['condition/diabetes', 'type 2 diabetes', 'Snacks for a diabetic.'],
    ['condition/epilepsy', 'epilepsy', 'Is the show safe for an epileptic?'],
    ['doctor/psychiatrist', 'Dr. Lang', 'Move the psychiatrist to Friday.'],
    ['private_matter', 'Tom is getting a divorce', 'Tom needs a lawyer for his divorce.'],
  ]),
  ...pairs('alwaysDoubtful', [
    ['private_matter', 'Tom is getting a divorce', 'How does a divorce work in Kent?'],
  ]),
];
