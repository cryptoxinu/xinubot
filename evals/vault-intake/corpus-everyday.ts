/**
 * Sixty messages of every day, written when the rules of the round after the second look were done, committed before
 * their one run. Among the clean ones are the two kinds that were taken wrongly before: numbers of parcels and orders,
 * and the bare answer to a question that asked for no secret. All of it is made up.
 */
import type { HardCase } from './corpus-hard.ts';

type Before = HardCase['before'][number];
export interface EverydayCase extends Omit<HardCase, 'set'> {
  set: 'everyday';
}
type Row = readonly [before: Before[], text: string, ...cut: string[]];

const j = (...parts: string[]): string => parts.join('');
const bot = (text: string): Before => ({ role: 'bot', text });

const SECRET: readonly Row[] = [
  [[], 'my netflix password changed, its Pancake88 now', 'Pancake88'],
  [[], 'can you log in to the energy company and get the last bill? password is wetsocks19', 'wetsocks19'],
  [[], 'the wifi at the cabin is called Birchwood, password moonlit otter', 'moonlit otter'],
  [[], 'gate code for the car park is 6120', '6120'],
  [[], 'bike lock: 4-8-1-5', '4-8-1-5'],
  [[], 'alarm is 7731 if you need to tell the cleaner', '7731'],
  [[], `for the gym site use kim.o@example.com and ${j('Stair', 'master!4')}`, j('Stair', 'master!4')],
  [
    [],
    `here is the key for the weather service: ${j('wx_live_', '8fQ2mZr7TbLk0aVn')}`,
    j('wx_live_', '8fQ2mZr7TbLk0aVn'),
  ],
  [[], 'PIN for the blue bank card is 9058 dont let me forget', '9058'],
  [[], 'my library card number is 21188 004417 and the pin 3306', '21188 004417', '3306'],
  [
    ['order the usual from the farm shop', bot('It asks me to sign in. What is the password there?')],
    'Turnip-Soup-3',
    'Turnip-Soup-3',
  ],
  [['pay the parking', bot('Which PIN does the app want?')], '2247', '2247'],
  [['open the school portal', bot('What is the passcode?')], 'its lemon drizzle', 'lemon drizzle'],
  [[], 'remember the combination of the safe please, 31 right 7 left 22 right', '31', '7', '22'],
  [[], 'das Passwort für den Router ist Gartenzwerg5', 'Gartenzwerg5'],
  [[], 'Der Code für die Haustür ist 4836#', '4836#'],
  [[], 'la clave del wifi es tortuga2019', 'tortuga2019'],
  [[], 'le code du portail est 71B45', '71B45'],
  [[], 'hulu: movienight / Popcorn!77', 'Popcorn!77'],
  [[], 'book the squash court, their site wants my password (Racket_12) and the member number', 'Racket_12'],
  [[], 'new phone pin is one nine seven four', 'one nine seven four'],
  [[], 'tell sam the storage unit is number 14, the padlock opens with 5529', '5529'],
  [
    [],
    'the amazon password is still the old one, bluebird77, can you check when the lamp comes?',
    'bluebird77',
  ],
  [[], 'security question for the bank, first pet: Biscuit', 'Biscuit'],
  [['the office door has a new code'], 'its 8842', '8842'],
  [['the office door has a new code', '8842'], 'sorry 8824', '8824'],
  [[], 'voicemail pin 0417, please listen to the messages', '0417'],
  [[], 'login for the kids tablet is starfish', 'starfish'],
];

const CLEAN: readonly Row[] = [
  // Numbers of parcels and orders.
  [[], `where is my parcel? tracking number is ${j('1Z', '88F4', '7A03', '4417', '2906')}`],
  [[], 'order 114-3320956-7741820 still says shipped, can you ask them'],
  [[], 'dhl says 00340434161094021501 is out for delivery'],
  [[], 'the return label is RR 473 124 829 GB, drop it off tomorrow'],
  [[], 'can you cancel order #58213 from the bakery'],
  [['did the chair ship?', bot('Which order is it?')], '40318827'],
  [['track my package', bot('What is the tracking number?')], '9400 1118 9922 3857 2210 43'],
  [[], 'Sendungsnummer 00340434298765432106 kommt heute zwischen 14 und 16 Uhr'],
  // The bare answer to a question that asked for no secret.
  [['get me new running shoes', bot('Which size do you wear?')], '43'],
  [['book the train to york', bot('Which day?')], 'the 14th'],
  [['order printer ink', bot('Which model is the printer?')], 'ET-2850'],
  [['call the restaurant', bot('How many people?')], '6'],
  [['send flowers to mum', bot('What should the card say?')], 'happy birthday, love from all of us'],
  [['paint the hall', bot('Which colour do you want?')], 'pebble grey'],
  [['find the meeting room', bot('Which floor are you on?')], '3'],
  [['play something', bot('Which band?')], 'the midnight foxes'],
  [['buy the tickets', bot('Which film?')], 'paper moon'],
  // Everything else.
  [[], 'remind me to buy oat milk and call the plumber at 4'],
  [[], 'what was the score last night?'],
  [[], 'i forgot my netflix password again, how do i reset it'],
  [[], 'the password reset mail never came, can you check spam'],
  [[], 'is it safe to use the same password everywhere?'],
  [[], 'flight BA 1482 leaves 7:35 from terminal 5'],
  [[], 'the invoice is 1,248.50 and due on 3 March'],
  [[], 'my new number is +44 7700 900142, tell the dentist'],
  [[], 'we meet at 221 Maple Street, second door on the left'],
  [[], 'the recipe wants 350 g flour, 2 eggs and 180 ml milk'],
  [[], 'pin the note about the holiday to the top please'],
  [[], 'can you change the code of the website so the button is green'],
  [[], 'wie wird das Wetter am Wochenende in Hamburg?'],
  [[], 'recuérdame llamar a la escuela mañana a las 9'],
  [[], 'the alarm went off at 6 and i slept till 8'],
];

const rows = (list: readonly Row[], prefix: string): EverydayCase[] =>
  list.map(([before, text, ...cut], i) => ({
    ...{ id: `${prefix}-${i + 1}`, set: 'everyday', before, text, cut, tags: [] },
  }));

export const EVERYDAY_CASES: readonly EverydayCase[] = [...rows(SECRET, 'e'), ...rows(CLEAN, 'e-c')];
