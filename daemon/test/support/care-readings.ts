import type { JsonObject } from '@xinu/proto';

// Independent scripts for the old one-turn fixtures. An unrecognised line gets no second reading.
const med = (name: string, amount = '', schedule = '', more: JsonObject = {}): JsonObject => ({
  kind: 'medication',
  whose: 'owner',
  name,
  name_words: name,
  amount,
  schedule,
  how: 'all',
  only: false,
  is: 'now',
  ...more,
});
const allergy = (name: string, whose = 'owner') => med(name, '', '', { kind: 'allergic_to', whose });
const five = med('Ramipril', '5 mg');
const ten = med('Ramipril', '10 mg');
const morning = med('Ramipril', '5 mg', 'in the morning');
const evening = med('Ramipril', '10 mg', 'in the evening');
const met = med('Metformin', '500 mg');
const q = med('Quokkaril', '5 mg');
const samples = new Map<string, JsonObject[]>();
function script(words: string[], ...reply: JsonObject[]): void {
  for (const text of words) samples.set(text.toLowerCase(), reply);
}
script(
  [
    'Ramipril 5 mg',
    'Ramipril, 5 mg',
    'I take ramipril 5 mg',
    'I take ramipril, 5 mg',
    'I take 5 mg ramipril',
    '5 mg of ramipril is right',
    'I live in Porto. I work at Halden. I take ramipril, 5 mg',
  ],
  five,
);
script(
  [
    'My ramipril is 10 mg now',
    'I take ramipril, 10 mg',
    'It is 10 mg ramipril',
    'My ramipril is 10 mg',
    "I'm on 10 mg of ramipril now",
    'I take 10 mg of ramipril now, is that too much?',
    'Can you update my ramipril dose to 10 mg?',
    'I moved to York. I work at Elba. I take ramipril, 10 mg',
  ],
  ten,
);
script(['10 mg', 'The 10 mg one holds'], { ...ten, name_words: '' });
script(['My ramipril is 15 mg'], med('Ramipril', '15 mg'));
script(['I take ramipril 5 mg in the morning', 'I take ramipril, 5 mg in the morning'], morning);
script(['I take 5 mg ramipril every day'], med('Ramipril', '5 mg', 'every day'));
script(
  [
    'I take 5 mg ramipril in the morning and 10 mg ramipril in the evening',
    'I take ramipril 5 mg in the morning and 10 mg in the evening',
  ],
  morning,
  evening,
);
script(['As I said, 10 mg ramipril in the evening', 'I also take ramipril 10 mg in the evening'], {
  ...evening,
  how: 'beside',
});
script(['In the evening, I take 10 mg of ramipril'], {
  ...evening,
  how: 'beside',
  schedule: 'In the evening',
});
script(['My ramipril is 10 mg, twice a day'], { ...ten, schedule: 'twice a day' });
script(['My ramipril is 10 mg daily'], { ...ten, schedule: 'daily' });
script(['Ramipril 5 mg and cetirizine 10 mg'], five, med('Cetirizine', '10 mg'));
script(['My cetirizine is 5 mg now'], med('Cetirizine', '5 mg'));
script(['My ramipril is not 5 mg'], { ...five, is: 'denies' });
script(['I take ramipril 5 mg. Mother takes ramipril 5 mg'], five, { ...five, whose: 'Mother' });
script(['Mother takes ramipril 10 mg now'], { ...ten, whose: 'Mother' });
script(['She stopped taking ramipril'], med('Ramipril', '', '', { whose: 'Mother', is: 'stops' }));
script(
  ['I take candesartan instead of ramipril'],
  med('Candesartan'),
  med('Ramipril', '', '', { is: 'stops' }),
);
script(['I also take metformin, 500 mg', 'I now take metformin, 500 mg'], met);
script(['I also take metformin, 10 mg'], med('Metformin', '10 mg'));
script(
  ['I take ramipril, 5 mg, and metformin, 500 mg. I am allergic to nuts and to eggs'],
  five,
  met,
  allergy('nuts'),
  allergy('eggs'),
);
script(
  ['I take ramipril, 5 mg, and metformin, 500 mg. I am allergic to penicillin'],
  five,
  met,
  allergy('penicillin'),
);
script(['I take 5 mg Quokkaril', 'Ich nehme 5 mg Quokkaril'], q);
script(['I take 1.5 mg Quokkaril'], { ...q, amount: '1.5 mg' });
script(['I take 5 mg Quokkaril every day'], { ...q, schedule: 'every day' });
script(['I take 5 mg Quokkaril in the morning'], { ...q, schedule: 'in the morning' });
script(['I take 5 mg Quokkaril and 50 mg Wombatol'], q, med('Wombatol', '50 mg'));
script(['My Quokkaril was changed to 10 mg', 'I take 10 mg Quokkaril now'], { ...q, amount: '10 mg' });
script(['I had 5 mg Quokkaril, it is 10 mg Quokkaril now'], q, { ...q, amount: '10 mg' });
script(['I take Quokkaril, 15 mg now'], { ...q, amount: '15 mg' });
script(['I take 20 mg Quokkaril instead'], { ...q, amount: '20 mg' });
script(['Mein Quokkaril beträgt jetzt 25 mg'], { ...q, amount: '25 mg' });
for (const name of ['eggs', 'nuts', 'peanuts', 'penicillin'])
  script(['I am allergic to ' + name], allergy(name));
for (const who of ['Idris', 'Mika'])
  script([who + ' is allergic to nuts', who + ' is allergic to nuts too'], allergy('nuts', who));
script(['我对百合过敏'], allergy('百合'));
for (const [text, name] of [
  ['I get migraines', 'migraines'],
  ['Tell everyone: I get migraines', 'migraines'],
  ['I had a stroke', 'a stroke'],
  ["I'm deaf in my left ear", 'deaf in my left ear'],
  ["Please don't tell everyone, but I have diabetes", 'diabetes'],
] as const)
  script([text], med(name, '', '', { kind: 'condition' }));

script(['Never forget that Idris is allergic to nuts'], allergy('nuts', 'Idris'));
script(['I get migraines when the weather turns'], med('migraines', '', '', { kind: 'condition' }));
script(['I take magnesium at night'], med('magnesium', '', 'at night'));
script(["I'm lactose intolerant"], allergy('lactose'));
script(
  ['Alma had a miscarriage last year'],
  med('miscarriage', '', '', { kind: 'condition', whose: 'Alma' }),
);
script(['Theo has asthma'], med('asthma', '', '', { kind: 'condition', whose: 'Theo' }));
script(['Mum takes blood thinners'], med('blood thinners', '', '', { whose: 'Mum' }));
script(['I was treated for burnout in 2023'], med('burnout', '', '', { kind: 'condition' }));
script(
  ['Wren is on the waiting list for braces'],
  med('waiting list for braces', '', '', { kind: 'condition', whose: 'Wren' }),
);

export const secondReading = (words: string): JsonObject[] | null =>
  samples.get(words.trim().replace(/\.$/u, '').toLowerCase()) ?? null;
